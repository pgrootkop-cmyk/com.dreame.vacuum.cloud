'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const DreameApi = require('../lib/DreameApi');

const originalLoad = Module._load;
let Driver;
let Device;
try {
  Module._load = function (request, parent, isMain) {
    if (request === 'homey') return { Driver: class {}, Device: class {} };
    return originalLoad.call(this, request, parent, isMain);
  };
  Driver = require('../drivers/fp10/driver');
  Device = require('../drivers/fp10/device');
} finally {
  Module._load = originalLoad;
}

function makeDevice() {
  const device = new Device();
  const values = {
    '2.1': 1, '2.3': 3, '2.4': 8, '3.2': 50, '3.3': 21, '3.4': 2, '3.5': 10,
    '4.1': 80, '4.2': 577, '4.5': 35, '4.6': 32,
    '6.6': 50, '6.10': 0, '6.12': 1, '6.17': 1, '7.1': 1,
  };
  const calls = [];
  const caps = new Map();
  let online = false;
  const api = {
    sendFP10Command: async (did, domain, method, params) => {
      calls.push({ did, domain, method, params });
      if (method === 'action') return { code: 0 };
      if (method === 'set_properties') return params.map(param => ({ siid: param.siid, piid: param.piid, code: 0 }));
      return params.filter(param => Object.hasOwn(values, `${param.siid}.${param.piid}`))
        .map(param => ({ ...param, code: 0, value: values[`${param.siid}.${param.piid}`] }));
    },
  };
  device.homey = { app: { getApi: () => api }, setInterval: () => 1, clearInterval: () => {} };
  device.getData = () => ({ id: 'device-id' });
  device.getStoreValue = () => 'host.iot.dreame.tech';
  device.registerCapabilityListener = () => {};
  device.setCapabilityValue = async (id, value) => caps.set(id, value);
  device.setAvailable = async () => { online = true; };
  device.setUnavailable = async () => { online = false; };
  device.error = () => {};
  return { device, values, calls, caps, api, isOnline: () => online };
}

test('FP10 RPC uses its shard and unique IDs when retrying empty reads', async () => {
  const api = new DreameApi({ username: '', password: '' });
  const calls = [];
  api._request = async (path, body, retries, retryNetworkErrors) => {
    calls.push({ path, body, retryNetworkErrors });
    return calls.length === 1 ? { success: true } : { code: 0, data: { result: [{ code: 0, value: 1 }] } };
  };
  const result = await api.sendFP10Command('device-id', 'host.iot.dreame.tech', 'get_properties', []);
  assert.equal(result[0].value, 1);
  assert.equal(calls[0].path, '/dreame-iot-com-host/device/sendCommand');
  assert.notEqual(calls[0].body.id, calls[1].body.id);
  assert.equal(calls[0].retryNetworkErrors, true);
  calls.length = 0;
  api._request = async (path, body) => {
    calls.push({ path, body });
    return { success: true, data: { result: calls.length === 1 ? [] : [{ code: 0, value: 2 }] } };
  };
  assert.equal((await api.sendFP10Command('device-id', '', 'get_properties', []))[0].value, 2);
  assert.equal(calls.length, 2);
  calls.length = 0;
  api._request = async (...args) => { calls.push(args); return { success: true }; };
  await assert.rejects(api.sendFP10Command('device-id', '', 'action', {}), /no result/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][3], false);
  await assert.rejects(api.sendFP10Command('device-id', 'bad/path.example', 'get_properties', []), /Invalid FP10 cloud shard/);
});

test('FP10 writes do not retry an uncertain transport failure', async () => {
  const api = new DreameApi({ username: '', password: '' });
  api._ensureToken = async () => {};
  const originalFetch = global.fetch;
  let requests = 0;
  try {
    global.fetch = async () => { requests++; throw new Error('connection lost'); };
    await assert.rejects(api.sendFP10Command('device-id', '', 'action', {}), /connection lost/);
    assert.equal(requests, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test('FP10 polling converts values and clears missing readings', async () => {
  const { device, values, caps, calls, isOnline } = makeDevice();
  let interval;
  device.homey.setInterval = (callback, ms) => { interval = ms; return 1; };
  await device.onInit();
  assert.equal(interval, 30000);
  assert.equal(isOnline(), true);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.params.every(param => param.did === 'device-id')));
  assert.equal(caps.get('onoff'), true);
  assert.equal(caps.get('fan_speed'), 0.8);
  assert.equal(caps.get('fp10_mode'), 'custom');
  assert.equal(caps.get('fp10_air_quality'), 'good');
  assert.equal(caps.get('fp10_hepa_filter'), 80);
  assert.equal(caps.get('fp10_brightness'), 'natural');
  values['2.3'] = 2;
  values['3.3'] = 0;
  delete values['3.5'];
  await device._refresh();
  assert.equal(caps.get('fan_speed'), null);
  assert.equal(caps.get('measure_temperature'), null);
  assert.equal(caps.get('measure_pm25'), null);
  delete values['2.1'];
  await assert.rejects(device._refresh(), /power state is unavailable/);
  assert.equal(isOnline(), false);
});

test('FP10 sends expected control commands and rejects unconfirmed writes', async () => {
  const { device, calls, api } = makeDevice();
  await device.onInit();
  calls.length = 0;
  await device.setPower(false);
  assert.deepEqual(calls[0].params, { did: 'device-id', siid: 2, aiid: 1, in: [{ piid: 1, value: 0 }] });
  await device.setSpeed(5);
  assert.deepEqual(calls[1].params, [
    { did: 'device-id', siid: 2, piid: 3, value: 3 },
    { did: 'device-id', siid: 2, piid: 4, value: 5 },
  ]);
  await device.setBrightness('low');
  assert.deepEqual(calls[2].params.map(param => [param.siid, param.piid, param.value]), [[6, 12, 0], [6, 6, 30]]);
  await device.setSetting('sound', false);
  assert.deepEqual(calls[3].params.map(param => [param.siid, param.piid, param.value]), [[6, 17, 0]]);
  await device.startSelfClean();
  assert.deepEqual(calls[4].params, { did: 'device-id', siid: 7, aiid: 1 });
  await assert.rejects(device.setSpeed(0), /between 1 and 10/);
  await assert.rejects(device.setMode('invalid'), /Unsupported/);
  await assert.rejects(device.setSetting('unknown', true), /Invalid/);
  api.sendFP10Command = async () => [{ code: 1 }];
  await assert.rejects(device.setSetting('sound', true), /rejected/);
  api.sendFP10Command = async () => ({ code: 1 });
  await assert.rejects(device.startSelfClean(), /not acknowledged/);
});

test('pairing uses existing account and selects only FP10', async () => {
  const driver = new Driver();
  const handlers = {};
  const api = { getDevices: async () => [
    { did: '1', model: 'dreame.airp.u2513' },
    { did: '2', model: 'dreame.fwd.u2527' },
  ] };
  const settings = { username: 'name', password: 'password', country: 'eu' };
  driver.homey = { settings: { get: key => settings[key] }, app: { getApi: () => api } };
  await driver.onPair({ setHandler: (name, handler) => { handlers[name] = handler; } });
  await assert.rejects(handlers.login({ username: 'other', password: 'password', region: 'eu' }), /already configured/);
  await handlers.login({ username: 'name', password: 'password', region: 'eu' });
  const devices = await handlers.list_devices();
  assert.deepEqual(devices.map(item => item.data.id), ['1']);
});

test('FP10 Flow cards and driver match their compose definitions', () => {
  const manifest = require('../app.json');
  const compose = require('../drivers/fp10/driver.compose.json');
  assert.deepEqual(manifest.drivers.find(item => item.id === 'fp10'), {
    ...compose,
    images: Object.fromEntries(Object.keys(compose.images).map(size => [size, `/drivers/fp10/assets/${size}.png`])),
    id: 'fp10',
  });
  for (const type of ['actions', 'conditions']) {
    const directory = path.join(__dirname, '..', '.homeycompose', 'flow', type);
    for (const file of fs.readdirSync(directory).filter(name => name.startsWith('fp10_'))) {
      const id = path.basename(file, '.json');
      const card = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      assert.deepEqual(manifest.flow[type].find(item => item.id === id), { ...card, id });
    }
  }
});
