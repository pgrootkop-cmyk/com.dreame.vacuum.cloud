'use strict';
// Pairing with the real app and driver: when the account session and region are committed
// (review 2026-11, finding 4). Homey, fetch and mqtt are stubbed: no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') {
    class Base {
      log() {}
      error() {}
    }
    return { App: Base, Driver: Base, Device: Base };
  }
  if (request === 'mqtt') return { connectAsync: async () => { throw new Error('no network in tests'); } };
  return originalLoad.call(this, request, ...rest);
};
const App = require('../app');
const Driver = require('../drivers/vacuum/driver');
const DreameApi = require('../lib/DreameApi');

Module._load = originalLoad;

const USER = 'u@example.com';

function makeHomey({ settings = {}, devices = [] } = {}) {
  const store = new Map(Object.entries(settings));
  return {
    settings: { get: k => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, v) },
    setTimeout: () => ({}),
    clearTimeout: () => {},
    setInterval: () => ({}),
    clearInterval: () => {},
    drivers: { getDriver: () => ({ ready: async () => {}, getDevices: () => devices }) },
    __: k => k,
  };
}

/** Token answers per region; device lists from `devicesByRegion`. Records "<region><path>". */
function stubFetch(t, devicesByRegion) {
  const hosts = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    const u = new URL(url);
    const region = u.hostname.split('.')[0];
    hosts.push(`${region}${u.pathname}`);
    let body = { code: 0, success: true, data: [] };
    if (u.pathname.endsWith('/oauth/token')) {
      body = {
        access_token: `T-${region}`, refresh_token: `R-${region}`, expires_in: 3600, uid: 'U1', region,
      };
    } else if (u.pathname.endsWith('/listV2')) {
      body = { code: 0, success: true, data: { page: { records: devicesByRegion[region] || [] } } };
    }
    const text = JSON.stringify(body);
    return {
      status: 200, ok: true, statusText: '200', text: async () => text, json: async () => JSON.parse(text),
    };
  };
  t.after(() => { global.fetch = original; });
  return hosts;
}

async function setup(homey, devices) {
  const app = new App();
  app.homey = homey;
  await app.onInit();
  const driver = Object.create(Driver.prototype);
  driver.homey = { ...homey, app };
  driver.getDevices = () => devices;
  driver.log = () => {};
  const handlers = {};
  await driver.onPair({ setHandler: (name, fn) => { handlers[name] = fn; } });
  return { app, handlers };
}

function pairedVacuum() {
  return {
    restarts: 0,
    getData: () => ({ id: '790067509' }),
    onCredentialsChanged() { this.restarts++; },
    onAuthFailure() {},
  };
}

test('an abandoned pairing on another region does not re-point the paired vacuum', async (t) => {
  const hosts = stubFetch(t, { eu: [{ did: '790067509', model: 'dreame.vacuum.r2449a' }] });
  const existing = pairedVacuum();
  const homey = makeHomey({
    settings: {
      username: USER, password: 'pw', country: 'eu', uid: 'U1', refreshToken: 'R0', accessToken: 'A0', tokenExpiry: Date.now() + 3600e3,
    },
    devices: [existing],
  });
  const { app, handlers } = await setup(homey, [existing]);

  await handlers.login({ username: USER, password: 'pw', region: 'us' });
  await assert.rejects(handlers.list_devices(), /No robot vacuums found/);
  assert.strictEqual(app.getRegion(), 'eu');
  assert.strictEqual(app.getApi().baseUrl, 'https://eu.iot.dreame.tech:13267');
  assert.strictEqual(app.getApi().accessToken, 'A0', 'the app session was not replaced');
  assert.strictEqual(existing.restarts, 0);

  hosts.length = 0;
  await app.getApi().getPropertiesFromCloud('790067509', [{ siid: 2, piid: 1 }]);
  assert.deepStrictEqual(hosts, ['eu/dreame-user-iot/iotstatus/props']);
});

test('pairing over a rejected session replaces it and restarts the paired vacuum', async (t) => {
  stubFetch(t, { eu: [{ did: '790067509', model: 'dreame.vacuum.r2449a' }, { did: '2', model: 'dreame.vacuum.r2449a' }] });
  const existing = pairedVacuum();
  const latch = {
    kind: 'wrong_password',
    at: Date.now(),
    credentials: new DreameApi({ username: USER, password: 'old' }).credentialsHash(),
    message: 'Wrong password.',
    status: 401,
    region: 'eu',
  };
  const homey = makeHomey({
    settings: {
      username: USER, password: 'old', country: 'eu', uid: 'U1', authLatch: latch,
    },
    devices: [existing],
  });
  const { app, handlers } = await setup(homey, [existing]);
  assert.strictEqual(app.getApi().authFailure.kind, 'wrong_password');

  await handlers.login({ username: USER, password: 'new', region: 'auto' });
  assert.strictEqual(homey.settings.get('password'), 'old', 'nothing committed at login');
  const list = await handlers.list_devices();
  assert.deepStrictEqual(list.map(d => d.data.id), ['2']);
  assert.strictEqual(app.getApi().authFailure, null);
  assert.strictEqual(app.getApi().accessToken, 'T-eu');
  assert.strictEqual(homey.settings.get('password'), 'new');
  assert.strictEqual(homey.settings.get('authLatch'), null);
  assert.strictEqual(existing.restarts, 1, 'MQTT and polling restart with the new session');
});
