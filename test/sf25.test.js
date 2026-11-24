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
  Driver = require('../drivers/sf25/driver');
  Device = require('../drivers/sf25/device');
} finally {
  Module._load = originalLoad;
}

const values = {
  '2.1': 1, '2.2': 0, '2.3': 1, '2.10': 1, '2.11': 42,
  '3.2': 80, '3.3': 65, '3.14': 1234, '4.3': 82, '4.4': 147,
  '6.10': 0, '6.17': 1, '6.26': 2,
};

function makeDevice() {
  const device = new Device();
  const caps = new Map();
  const calls = [];
  const triggers = [];
  let online = false;
  const api = {
    sendSF25Command: async (did, domain, method, params) => {
      calls.push({ did, domain, method, params });
      if (method === 'set_properties') {
        return params.map(param => ({ ...param, code: 0 }));
      }
      return params.filter(param => Object.hasOwn(values, param.did))
        .map(param => ({ ...param, code: 0, value: values[param.did] }));
    },
  };
  device.homey = {
    app: { getApi: () => api },
    flow: { getDeviceTriggerCard: () => ({ trigger: async (...args) => triggers.push(args) }) },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  device.getData = () => ({ id: 'device-id' });
  device.getStoreValue = () => '12.iot.dreame.tech';
  device.registerCapabilityListener = () => {};
  device.setCapabilityValue = async (id, value) => caps.set(id, value);
  device.getCapabilityValue = id => caps.has(id) ? caps.get(id) : null;
  device.setAvailable = async () => { online = true; };
  device.setUnavailable = async () => { online = false; };
  device.error = () => {};
  device.log = () => {};
  return { device, caps, calls, triggers, api, isOnline: () => online };
}

test('an unreachable SF25 is tolerated briefly, then marked unavailable until it responds again', async () => {
  const api = new DreameApi({ username: '', password: '' });
  let requests = 0;
  api._request = async () => { requests++; return { success: false, code: 80001, data: null }; };
  await assert.rejects(api.sendSF25Command('device-id', '', 'get_properties', []),
    error => error.code === 'DEVICE_UNREACHABLE' && /unreachable/.test(error.message));
  assert.equal(requests, 1);

  const { device, api: deviceApi, caps, isOnline } = makeDevice();
  await device.onInit();
  const working = deviceApi.sendSF25Command;
  deviceApi.sendSF25Command = async () => {
    throw Object.assign(new Error('SF25 is unreachable via the Dreame cloud (code=80001)'), { code: 'DEVICE_UNREACHABLE' });
  };
  for (let i = 0; i < 3; i++) await device._refresh();
  assert.equal(isOnline(), true);
  assert.equal(caps.get('sf25_status'), 'working');
  await device._refresh();
  assert.equal(isOnline(), false);
  await device._refresh();
  deviceApi.sendSF25Command = working;
  await device._refresh();
  assert.equal(isOnline(), true);
  deviceApi.sendSF25Command = async () => { throw new Error('other failure'); };
  await assert.rejects(device._refresh(), /other failure/);
  assert.equal(isOnline(), false);
});

test('SF25 RPC uses its shard and property identifiers without changing vacuum RPC', async () => {
  const api = new DreameApi({ username: '', password: '' });
  const requests = [];
  api._request = async (path, body) => {
    requests.push({ path, body });
    return { data: { result: [{ siid: 2, piid: 1, code: 0, value: 1 }] } };
  };
  const params = [{ did: '2.1', siid: 2, piid: 1 }];
  assert.equal((await api.sendSF25Command('device-id', '12.iot.dreame.tech', 'get_properties', params))[0].value, 1);
  assert.equal(requests[0].path, '/dreame-iot-com-12/device/sendCommand');
  assert.equal(requests[0].body.data.params[0].did, '2.1');
  await api.sendSF25Command('device-id', '', 'get_properties', params);
  assert.equal(requests[1].path, '/dreame-iot-com/device/sendCommand');
  await api.sendCommand('device-id', '', 'get_properties', params);
  assert.equal(requests[2].path, '/dreame-iot-com-/device/sendCommand');
  await assert.rejects(api.sendSF25Command('device-id', 'invalid.iot.dreame.tech', 'get_properties', params), /Invalid SF25 cloud shard/);
  api._request = async () => ({ success: true });
  await assert.rejects(api.sendSF25Command('device-id', '', 'get_properties', params), /invalid response/);
});

test('SF25 retries an acknowledged read without a result once', async () => {
  const api = new DreameApi({ username: '', password: '' });
  const requests = [];
  api._request = async (path, body) => {
    requests.push({ path, body });
    if (requests.length === 1) return { success: true };
    return { success: true, data: { result: [{ siid: 2, piid: 1, code: 0, value: 2 }] } };
  };
  const result = await api.sendSF25Command('device-id', '', 'get_properties', [{ did: '2.1', siid: 2, piid: 1 }]);
  assert.equal(result[0].value, 2);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('SF25 reports sanitized response details and does not retry rejected or unconfirmed writes', async () => {
  const api = new DreameApi({ username: '', password: '' });
  let requests = 0;
  api._request = async () => {
    requests++;
    return { success: false, code: 10007, data: { code: 99, result: { code: 7 }, token: 'private-token' }, did: 'private-device' };
  };
  await assert.rejects(api.sendSF25Command('device-id', '', 'get_properties', []), error => {
    assert.match(error.message, /code=10007, success=false, data=object, result=object, dataCode=99, resultCode=7/);
    assert.doesNotMatch(error.message, /private-token|private-device/);
    return true;
  });
  assert.equal(requests, 1);
  requests = 0;
  api._request = async () => { requests++; return { success: true, data: {} }; };
  await assert.rejects(api.sendSF25Command('device-id', '', 'set_properties', []), /invalid response/);
  assert.equal(requests, 1);
  requests = 0;
  await assert.rejects(api.sendSF25Command('device-id', '', 'get_properties', []), /success=true, data=object, result=undefined/);
  assert.equal(requests, 2);
  api._request = async () => null;
  await assert.rejects(api.sendSF25Command('device-id', '', 'get_properties', []), /invalid response/);
});

test('polls every 15 seconds and stops polling when deleted', async () => {
  const { device, calls } = makeDevice();
  let tick;
  let interval;
  let cleared;
  device.homey.setInterval = (callback, milliseconds) => {
    tick = callback;
    interval = milliseconds;
    return 17;
  };
  device.homey.clearInterval = timer => { cleared = timer; };
  await device.onInit();
  assert.equal(interval, 15000);
  assert.equal(calls.length, 1);
  tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  await device.onDeleted();
  assert.equal(cleared, 17);
});

test('polling maps properties, reports missing values and only triggers on later status changes', async () => {
  const { device, caps, calls, triggers, api, isOnline } = makeDevice();
  await device.onInit();
  assert.equal(isOnline(), true);
  assert.equal(caps.get('sf25_program'), 'extra');
  assert.equal(caps.get('sf25_energy'), 1.234);
  assert.equal(caps.get('alarm_contact'), true);
  assert.equal(caps.get('sf25_silent'), true);
  assert.equal(triggers.length, 0);
  assert.equal(calls[0].params.find(p => p.siid === 3 && p.piid === 14).did, '3.14');
  const original = api.sendSF25Command;
  api.sendSF25Command = async (...args) => {
    const result = await original(...args);
    return result.filter(entry => entry.did !== '2.10').map(entry => entry.did === '2.1' ? { ...entry, value: 2 } : entry);
  };
  await device._refresh();
  assert.equal(caps.get('sf25_running'), null);
  assert.equal(caps.get('sf25_status'), 'standby');
  assert.equal(triggers.length, 1);
  assert.deepEqual(triggers[0][1], { status: 'standby' });
  api.sendSF25Command = async () => [];
  await assert.rejects(device._refresh(), /no readable properties/);
  assert.equal(isOnline(), false);
});

test('commands use verified writes, reject failures and never start automatic extra drying', async () => {
  const { device, calls, api } = makeDevice();
  await device.onInit();
  await device.setProgram('cycle');
  assert.deepEqual(calls.find(call => call.method === 'set_properties').params, [{ did: '2.3', siid: 2, piid: 3, value: 0 }]);
  await assert.rejects(device.setProgram('extra'), /Unsupported/);
  await assert.rejects(device.setRunning(true), /not paused/);
  await device.setRunning(false);
  assert.ok(calls.some(call => call.method === 'set_properties' && call.params[0].did === '2.10' && call.params[0].value === 0));
  api.sendSF25Command = async (did, domain, method) => method === 'get_properties'
    ? [{ siid: 2, piid: 1, code: 0, value: 2 }]
    : [{ siid: 6, piid: 10, code: 1 }];
  await assert.rejects(device.setChildLock(true), /failed: 1/);
  api.sendSF25Command = async () => [];
  await assert.rejects(device.setSilent(true), /missing result/);
});

test('a rejected write wakes a suspended SF25 and retries only after it wakes', async () => {
  const { device, api } = makeDevice();
  await device.onInit();
  let writes = 0;
  let wakeCalls = 0;
  let statusReads = 0;
  const original = api.sendSF25Command;
  api.sendSF25Command = async (did, domain, method, params) => {
    if (method === 'set_properties') {
      writes++;
      return [{ siid: 6, piid: 17, code: writes === 1 ? 1 : 0 }];
    }
    if (method === 'action') {
      wakeCalls++;
      assert.deepEqual(params, { did: 'device-id', siid: 2, aiid: 1, in: [] });
      return null;
    }
    if (params.length === 1 && params[0].did === '2.1') {
      statusReads++;
      return [{ siid: 2, piid: 1, code: 0, value: statusReads === 1 ? 3 : 2 }];
    }
    return original(did, domain, method, params);
  };
  await device.setSilent(true);
  assert.equal(wakeCalls, 1);
  assert.equal(writes, 2);
});

test('start Flow action starts the processing program and propagates command failures', async () => {
  const driver = new Driver();
  const actions = new Map();
  driver.homey = {
    flow: {
      getActionCard: id => ({ registerRunListener: listener => actions.set(id, listener) }),
      getConditionCard: () => ({ registerRunListener: () => {} }),
    },
  };
  await driver.onInit();
  const programs = [];
  const device = { setProgram: async program => { programs.push(program); } };
  await actions.get('sf25_start')({ device });
  assert.deepEqual(programs, ['cycle']);
  device.setProgram = async () => { throw new Error('device rejected command'); };
  await assert.rejects(actions.get('sf25_start')({ device }), /device rejected command/);
});

test('pairing reuses existing account and filters only the confirmed SF25 model', async () => {
  const driver = new Driver();
  const handlers = {};
  const api = { getDevices: async () => [
    { did: '1', model: 'dreame.fwd.u2527', bindDomain: '12.iot.dreame.tech' },
    { did: '2', model: 'dreame.vacuum.test' },
  ] };
  const settings = { username: 'name', password: 'password', country: 'eu' };
  driver.homey = { settings: { get: key => settings[key] }, app: { getApi: () => api } };
  await driver.onPair({ setHandler: (name, handler) => { handlers[name] = handler; } });
  await assert.rejects(handlers.login({ username: 'other', password: 'password', region: 'eu' }), /already configured/);
  await handlers.login({ username: 'name', password: 'password', region: 'eu' });
  const devices = await handlers.list_devices();
  assert.equal(devices.length, 1);
  assert.equal(devices[0].data.id, '1');
  assert.equal(devices[0].store.bindDomain, '12.iot.dreame.tech');
});

test('repair accepts only the existing account and updates the shared authenticated session', async () => {
  const driver = new Driver();
  const handlers = {};
  const shared = { _notifyTokenUpdate: () => { shared.notified = true; } };
  const settings = { username: 'name', country: 'eu' };
  let saved;
  driver.homey = {
    settings: { get: key => settings[key] },
    app: {
      getApi: () => shared,
      setCredentials: (...args) => { saved = args; },
    },
  };
  await driver.onRepair({ setHandler: (name, handler) => { handlers[name] = handler; } });
  const login = DreameApi.prototype.login;
  try {
    DreameApi.prototype.login = async function () {
      this.accessToken = 'new-token';
      this.refreshToken = 'new-refresh-token';
      this.tokenExpiry = 123;
      this.tenantId = 'tenant';
      this.uid = 'uid';
      this.region = 'eu';
    };
    await assert.rejects(handlers.login({ username: 'other', password: 'new-password' }), /already configured/);
    await handlers.login({ username: 'name', password: 'new-password' });
    assert.deepEqual(saved, ['name', 'new-password', 'eu']);
    assert.equal(shared.accessToken, 'new-token');
    assert.equal(shared.refreshToken, 'new-refresh-token');
    assert.equal(shared.notified, true);
  } finally {
    DreameApi.prototype.login = login;
  }
});

test('SF25 driver and Flow cards are synchronized with the generated manifest', () => {
  const manifest = require('../app.json');
  const compose = require('../drivers/sf25/driver.compose.json');
  const driver = manifest.drivers.find(item => item.id === 'sf25');
  assert.deepEqual(driver, {
    ...compose,
    images: Object.fromEntries(Object.keys(compose.images).map(size => [size, `/drivers/sf25/assets/${size}.png`])),
    id: 'sf25',
  });
  for (const type of ['actions', 'conditions', 'triggers']) {
    const directory = path.join(__dirname, '..', '.homeycompose', 'flow', type);
    for (const file of fs.readdirSync(directory).filter(name => name.startsWith('sf25_'))) {
      const id = path.basename(file, '.json');
      const card = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      assert.deepEqual(manifest.flow[type].find(item => item.id === id), { ...card, id });
    }
  }
});
