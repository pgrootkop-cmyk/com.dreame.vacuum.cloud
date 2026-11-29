'use strict';
// app.js: sign-in latch across restarts, proactive token refresh, MQTT client registry and the
// data handed to the UI (review 2026-11, findings 2, 3, 8 and 10). Homey, fetch and mqtt are
// stubbed: nothing here touches the network.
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
const DreameApi = require('../lib/DreameApi');

Module._load = originalLoad;

const USER = 'u@example.com';
const OLD_PASSWORD = 'old-pw-7f3a';
const TOKEN = {
  access_token: 'AT', refresh_token: 'RT', expires_in: 3600, uid: 'U1', tenant_id: '000000', region: 'eu',
};
const WRONG_PASSWORD = { status: 401, body: { error: 'limit_attempts_unauthorized', error_description: 'user password not match', remains: '4' } };
const flush = () => new Promise(r => setImmediate(r));

/** Homey runtime stub; timers are collected and run by the test. */
function makeHomey({ settings = {}, devices = [] } = {}) {
  const store = new Map(Object.entries(settings));
  const timers = new Set();
  return {
    settings: {
      get: k => (store.has(k) ? store.get(k) : null),
      set: (k, v) => store.set(k, v),
      unset: k => store.delete(k),
    },
    timers,
    setTimeout: (fn, ms) => {
      const timer = { fn, ms };
      if (ms !== 2 * 60 * 1000) timers.add(timer); // the first [MEM] log line is not under test
      return timer;
    },
    clearTimeout: timer => timers.delete(timer),
    setInterval: () => ({}),
    clearInterval: () => {},
    drivers: { getDriver: () => ({ ready: async () => {}, getDevices: () => devices }) },
    __: k => k,
  };
}

/** Run (and forget) the only pending Homey timer. */
async function runTimer(homey) {
  assert.strictEqual(homey.timers.size, 1, 'one pending timer');
  const [timer] = homey.timers;
  homey.timers.delete(timer);
  await timer.fn();
  return timer;
}

/** fetch stub: handler({ region, path, body }) returns { status?, body } or an Error. */
function stubFetch(t, handler) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const req = { region: u.hostname.split('.')[0], path: u.pathname, body: String(opts.body || '') };
    calls.push(req);
    const res = await handler(req);
    if (res instanceof Error) throw res;
    const status = res.status || 200;
    const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    return {
      status, ok: status < 400, statusText: String(status), text: async () => text, json: async () => JSON.parse(text),
    };
  };
  t.after(() => { global.fetch = original; });
  return calls;
}

const grant = req => (/grant_type=(\w+)/.exec(req.body) || [])[1];

async function startApp(homey) {
  const app = new App();
  app.homey = homey;
  await app.onInit();
  return app;
}

function storedLatch({ password = OLD_PASSWORD, at = Date.now(), kind = 'wrong_password' } = {}) {
  return {
    kind,
    at,
    credentials: new DreameApi({ username: USER, password }).credentialsHash(),
    message: 'Wrong password. If you signed up with Google or Apple, first set a password in the Dreame Home app.',
    status: 401,
    region: 'eu',
  };
}

test('a rejected password stays rejected across app restarts; the rejected refresh token is not restored', async (t) => {
  let passwordAttempts = 0;
  stubFetch(t, (req) => {
    if (grant(req) === 'refresh_token') return { status: 401, body: { error: 'invalid_token', error_description: 'Invalid refresh token' } };
    if (grant(req) === 'password') {
      passwordAttempts++;
      return WRONG_PASSWORD;
    }
    return { body: { code: 0, data: {} } };
  });
  const homey = makeHomey({
    settings: {
      username: USER, password: OLD_PASSWORD, country: 'eu', refreshToken: 'R-revoked', accessToken: 'A-old', tokenExpiry: Date.now() - 1000, uid: 'U1',
    },
  });
  for (let start = 1; start <= 5; start++) {
    const app = await startApp(homey);
    await assert.rejects(app.getApi().getDeviceInfo('1'), err => err instanceof DreameApi.DreameAuthError && err.kind === 'wrong_password');
    await app.onUninit();
  }
  assert.strictEqual(passwordAttempts, 1, 'one password attempt in five starts');
  assert.strictEqual(homey.settings.get('refreshToken'), null);
  const latch = homey.settings.get('authLatch');
  assert.strictEqual(latch.kind, 'wrong_password');
  assert.match(latch.credentials, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(latch).includes(OLD_PASSWORD), 'never the password');
  assert.strictEqual(homey.timers.size, 0, 'no token refresh while latched');
});

test('the stored rejection ends after the cooldown, with new credentials, and with a working session', async (t) => {
  const calls = stubFetch(t, () => ({ body: TOKEN }));
  const base = { username: USER, password: OLD_PASSWORD, country: 'eu' };

  // Cooldown over: dropped at start, one automatic attempt is allowed again
  let homey = makeHomey({ settings: { ...base, authLatch: storedLatch({ at: Date.now() - DreameApi.WRONG_PASSWORD_COOLDOWN_MS - 1000 }) } });
  let app = await startApp(homey);
  assert.strictEqual(homey.settings.get('authLatch'), null);
  await app.getApi().ensureSession();
  assert.strictEqual(calls.length, 1);
  await app.onUninit();

  // Changed credentials (e.g. a settings import) do not match the stored hash
  homey = makeHomey({ settings: { ...base, password: 'other', authLatch: storedLatch() } });
  app = await startApp(homey);
  assert.strictEqual(app.getApi().authFailure, null);
  assert.strictEqual(homey.settings.get('authLatch'), null);
  await app.onUninit();

  // Repair/pairing stores new credentials and adopts their session
  homey = makeHomey({ settings: { ...base, authLatch: storedLatch() } });
  app = await startApp(homey);
  assert.strictEqual(app.getApi().authFailure.kind, 'wrong_password');
  await assert.rejects(app.getApi().ensureSession(), DreameApi.DreameAuthError);
  const probe = new DreameApi({ username: USER, password: 'new-pw' });
  await probe.login({ force: true });
  app.useSession(probe, { username: USER, password: 'new-pw', country: 'eu' });
  assert.strictEqual(app.getApi().authFailure, null);
  assert.strictEqual(homey.settings.get('authLatch'), null);
  assert.strictEqual(homey.settings.get('password'), 'new-pw');
  await app.onUninit();

  // An explicit sign-in that works clears it as well
  homey = makeHomey({ settings: { ...base, authLatch: storedLatch() } });
  app = await startApp(homey);
  await app.getApi().login({ force: true });
  assert.strictEqual(homey.settings.get('authLatch'), null);
  await app.onUninit();
});

test('a rejection restored at start is shown on every vacuum once it is ready', async () => {
  const seen = [];
  let release;
  const ready = new Promise((r) => { release = r; });
  const device = {
    ready: () => ready,
    getData: () => ({ id: '1' }),
    onAuthFailure: err => seen.push(err.message),
  };
  const homey = makeHomey({
    settings: {
      username: USER, password: OLD_PASSWORD, country: 'eu', authLatch: storedLatch(),
    },
    devices: [device],
  });
  const app = await startApp(homey);
  await flush();
  assert.deepStrictEqual(seen, [], 'not before the device is initialized');
  release();
  await flush();
  assert.strictEqual(seen.length, 1);
  assert.match(seen[0], /Wrong password/);
  await app.onUninit();
});

test('the proactive token refresh is rescheduled after temporary failures, never while latched', async (t) => {
  let refreshAnswers = [{ status: 520, body: '<html>origin error</html>' }];
  let passwordAnswers = [];
  stubFetch(t, (req) => {
    if (grant(req) === 'refresh_token') return refreshAnswers.shift() || { body: TOKEN };
    if (grant(req) === 'password') return passwordAnswers.shift() || { body: TOKEN };
    return { body: { code: 0, data: {} } };
  });
  const homey = makeHomey({
    settings: {
      username: USER, password: OLD_PASSWORD, country: 'eu', refreshToken: 'R0', accessToken: 'A0', tokenExpiry: Date.now() + 3600e3, uid: 'U1',
    },
  });
  const app = await startApp(homey);
  const api = app.getApi();

  // CDN error: temporary, retried in 5 minutes, refresh token kept
  let timer = await runTimer(homey);
  assert.ok(timer.ms > 49 * 60e3, 'first refresh 10 minutes before expiry');
  assert.strictEqual(api.refreshToken, 'R0');
  assert.strictEqual(api.authFailure, null);
  timer = await runTimer(homey);
  assert.strictEqual(timer.ms, 5 * 60e3);
  // ... which schedules the next refresh, that works
  await runTimer(homey);
  assert.strictEqual(api.accessToken, 'AT');
  assert.strictEqual(homey.settings.get('accessToken'), 'AT');

  // Rejected refresh token, then the password login fails temporarily: the timer goes on
  // (without refresh token it signs in with the password)
  refreshAnswers = [{ status: 400, body: { error: 'invalid_grant', error_description: 'Invalid refresh token: RT' } }];
  passwordAnswers = [{ status: 503, body: 'busy' }];
  await runTimer(homey);
  assert.strictEqual(api.refreshToken, null);
  assert.strictEqual(homey.settings.get('refreshToken'), null);
  timer = await runTimer(homey);
  assert.strictEqual(timer.ms, 5 * 60e3);
  await runTimer(homey); // password login works
  assert.strictEqual(api.refreshToken, 'RT');

  // A rejected password latches: no timer is left behind
  refreshAnswers = [{ status: 400, body: { error: 'invalid_grant', error_description: 'Invalid refresh token: RT' } }];
  passwordAnswers = [WRONG_PASSWORD];
  await runTimer(homey);
  assert.strictEqual(api.authFailure.kind, 'wrong_password');
  assert.strictEqual(homey.timers.size, 0);
  app._scheduleTokenRefresh();
  assert.strictEqual(homey.timers.size, 0);
  await app.onUninit();
});

test('a deleted vacuum gets no new MQTT client until it is added again', async () => {
  const devices = [];
  const homey = makeHomey({ settings: { username: USER, password: OLD_PASSWORD, country: 'eu' }, devices });
  const app = await startApp(homey);
  const first = app.getMqtt('42');
  assert.ok(first);
  assert.strictEqual(app.getMqtt('42'), first);

  app.releaseMqtt('42'); // onDeleted
  assert.strictEqual(first._stopped, true);
  // A connect that resumes after the deletion (await in _connectMqtt) gets nothing
  assert.strictEqual(app.getMqtt('42'), null);
  devices.push({ getData: () => ({ id: '42' }), _deleted: true }); // still listed while deleting
  assert.strictEqual(app.getMqtt('42'), null);
  assert.strictEqual(app._mqtt.size, 0);

  // Paired again
  devices.splice(0, devices.length, { getData: () => ({ id: '42' }) });
  const again = app.getMqtt('42');
  assert.ok(again && again !== first);
  assert.strictEqual(app.getMqtt('42'), again);
  assert.strictEqual(app.getMqtt(undefined), null);
  await app.onUninit();
});

test('vacuum data for the settings page and widgets does not contain the map key', async () => {
  const homey = makeHomey({ settings: {} });
  const app = await startApp(homey);
  const store = { model: 'dreame.vacuum.r2449a', mapObjectName: 'ali_dreame/U1/790067509/0,FeOBSpy0kY8vEQOz' };
  const device = {
    __id: 'uuid-1',
    getCapabilities: () => ['measure_battery'],
    getCapabilityValue: () => 80,
    isMultiFloor: () => false,
    getCurrentMapId: () => null,
    getData: () => ({ id: '790067509' }),
    getName: () => 'Robot',
    getStoreValue: k => store[k],
    getUiState: () => ({}),
    getRooms: () => [],
    getFloorList: () => [],
    getFloorRooms: () => [],
    getZones: () => [],
    getWaypoints: () => [],
    getConsumables: () => [],
    getShortcuts: () => [],
    getSupports: () => ({}),
  };
  const data = app.getVacuumDataForDevice(device);
  assert.deepStrictEqual(data.store, { model: 'dreame.vacuum.r2449a' });
  assert.ok(!JSON.stringify(data).includes('FeOBSpy0kY8vEQOz'));
  await app.onUninit();
});

test('the rendered map is decoded with the device map options (map version 0 stays 0)', async (t) => {
  const MapCodec = require('../lib/MapCodec');
  const B = require('./fixtures/map/builder');
  const decode = MapCodec.decode;
  const seen = [];
  MapCodec.decode = (raw, opts) => {
    seen.push(opts);
    return decode(raw, opts);
  };
  t.after(() => { MapCodec.decode = decode; });
  const app = await startApp(makeHomey({ settings: {} }));
  const store = { model: 'dreame.vacuum.r2449a', mapRawBase64: B.encodeMap(B.legacyHouse()) };
  const device = {
    getData: () => ({ id: '790067509' }),
    getCurrentMapId: () => null,
    isMultiFloor: () => false,
    getStoreValue: k => store[k],
    getMapOptions: () => ({ iv: 'NRwnBj5FsNPgBNbT', mapVersion: 0 }), // a robot without lidar
    getRooms: () => [],
    getRobotPosition: () => null,
  };
  app._getDevices = () => [device];
  const map = await app.getRenderedMap('790067509', 'dreame_light', null);
  assert.ok(map && map.width > 0);
  assert.deepStrictEqual(seen, [{ iv: 'NRwnBj5FsNPgBNbT', mapVersion: 0 }]);
  await app.onUninit();
});

test('the active floor is served from the device render; the live robot is added to a copy', async () => {
  const app = await startApp(makeHomey({ settings: {} }));
  const cachedRender = { width: 2, height: 2, pixels: 'AAAA', roomLabels: [], robotPos: null };
  const device = {
    getData: () => ({ id: '790067509' }),
    getCurrentMapId: () => null,
    isMultiFloor: () => false,
    getRenderedMap: palette => (palette === 'dreame_dark' ? cachedRender : null),
    getRobotPosition: () => ({ x: 1, y: 1 }),
    getStoreValue: () => { throw new Error('the stored map is not decoded again'); },
  };
  app._getDevices = () => [device];
  const map = await app.getRenderedMap('790067509', 'dreame_dark', null);
  assert.deepStrictEqual(map.robotPos, { x: 1, y: 1 });
  assert.strictEqual(cachedRender.robotPos, null, 'the cached render is not changed');
  await app.onUninit();
});
