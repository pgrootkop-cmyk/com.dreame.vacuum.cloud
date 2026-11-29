'use strict';
// Flow card wiring in drivers/vacuum/driver.js, with a mocked Homey runtime.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const APP = path.join(__dirname, '..');
const Rooms = require('../lib/rooms');
const DreameApi = require('../lib/DreameApi');

// The SDK is provided by Homey at runtime; tests only need the base classes
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { Driver: class {}, Device: class {}, App: class {} };
  return originalLoad.call(this, request, ...rest);
};
const Driver = require('../drivers/vacuum/driver');

Module._load = originalLoad;

const en = JSON.parse(fs.readFileSync(path.join(APP, 'locales/en.json'), 'utf8'));
function translate(key, tokens) {
  const s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), en);
  if (typeof s !== 'string') return key;
  return s.replace(/__([a-zA-Z]+)__/g, (m, n) => (tokens && tokens[n] !== undefined ? String(tokens[n]) : m));
}

const composeIds = kind => fs.readdirSync(path.join(APP, '.homeycompose/flow', kind)).map(f => f.replace(/\.json$/, ''));

function makeFlow() {
  const cards = { actions: {}, conditions: {}, triggers: {} };
  const card = (kind, id) => {
    if (!composeIds(kind).includes(id)) throw new Error(`Invalid Flow Card ID: ${id}`);
    if (!cards[kind][id]) {
      const c = { run: null, autocomplete: {} };
      c.registerRunListener = (fn) => { c.run = fn; return c; };
      c.registerArgumentAutocompleteListener = (arg, fn) => { c.autocomplete[arg] = fn; return c; };
      cards[kind][id] = c;
    }
    return cards[kind][id];
  };
  return {
    cards,
    getActionCard: id => card('actions', id),
    getConditionCard: id => card('conditions', id),
    getDeviceTriggerCard: id => card('triggers', id),
  };
}

const FLOOR_ROOMS = {
  10: [{ id: 1, name: 'Kitchen' }, { id: 2, name: 'Hall' }, { id: 3, name: 'Living room' }],
  20: [{ id: 1, name: 'Bedroom' }, { id: 2, name: 'Bathroom' }, { id: 5, name: 'Attic' }],
};
const ROOM_SETTINGS = { 20: { 5: { hidden: true } } }; // hidden via the app settings page

function makeDevice({ multiFloor = false, currentMapId = 10 } = {}) {
  const calls = [];
  const roomsFor = mapId => Rooms.applyRoomSettings(FLOOR_ROOMS[mapId] || [], ROOM_SETTINGS[mapId] || {}, mapId);
  return {
    calls,
    isMultiFloor: () => multiFloor,
    getCurrentMapId: () => currentMapId,
    getRooms: () => roomsFor(multiFloor ? currentMapId : 10),
    getFloorRooms: mapId => roomsFor(mapId),
    getFloorList: () => (multiFloor ? [{ mapId: 10, name: 'Ground' }, { mapId: 20, name: 'Upstairs' }] : []),
    getShortcuts: () => [{ id: 7, name: 'Evening', index: 1 }],
    getZones: () => [],
    getWaypoints: () => [],
    getFloorZones: () => [],
    getFloorWaypoints: () => [],
    hasCapability: id => id !== 'dreame_dust_bag',
    getCapabilityValue: id => ({ vacuumcleaner_state: 'spot_cleaning', alarm_bin_full: true, dreame_water_tank: 'low_water' })[id] ?? null,
    hasError: () => false,
    cleanRooms: async (opts) => { calls.push(['cleanRooms', opts]); },
    resetConsumableByKey: async (key) => { calls.push(['reset', key]); },
    isCleaningRoom: (roomId, mapId) => roomId === 2 && (mapId == null || mapId === 10),
  };
}

async function setup() {
  const drv = Object.create(Driver.prototype);
  drv.homey = { __: translate, flow: makeFlow() };
  drv.log = () => {};
  await drv.onInit();
  return drv;
}

test('every action and condition card has a run listener; ids exist in the manifest', async () => {
  const drv = await setup();
  const { cards } = drv.homey.flow;
  for (const kind of ['actions', 'conditions']) {
    const missing = composeIds(kind).filter(id => !cards[kind][id] || typeof cards[kind][id].run !== 'function');
    assert.deepStrictEqual(missing, [], `${kind} without run listener`);
  }
  // Autocomplete arguments are all wired
  for (const kind of ['actions', 'conditions', 'triggers']) {
    for (const id of composeIds(kind)) {
      const def = JSON.parse(fs.readFileSync(path.join(APP, '.homeycompose/flow', kind, `${id}.json`), 'utf8'));
      for (const arg of (def.args || []).filter(a => a.type === 'autocomplete')) {
        assert.ok(cards[kind][id] && cards[kind][id].autocomplete[arg.name], `${kind}/${id} autocomplete ${arg.name}`);
      }
    }
  }
});

test('clean_rooms: suggestions and options reach device.cleanRooms', async () => {
  const drv = await setup();
  const card = drv.homey.flow.cards.actions.clean_rooms;
  const device = makeDevice();
  const list = await card.autocomplete.rooms('', { device });
  assert.strictEqual(list[0].name, 'All rooms');
  assert.strictEqual(list[0].id, '1,2,3');
  const typed = await card.autocomplete.rooms('kitchen + living', { device });
  assert.deepStrictEqual(typed.map(r => r.id), ['1,3']);
  await card.run({
    device, rooms: typed[0], mode: 'mopping', suction: 'room_default', water: 'high', repeats: '2',
  });
  assert.deepStrictEqual(device.calls[0], ['cleanRooms', {
    roomIds: [1, 3], mapId: null, mode: 'mopping', suction: 'room_default', water: 'high', repeats: '2',
  }]);
  await assert.rejects(card.run({ device, rooms: { id: '_none' } }), /Choose one or more rooms/);
});

test('multi-floor: floor-encoded ids, hidden rooms left out, vacuum/mop shortcuts', async () => {
  const drv = await setup();
  const device = makeDevice({ multiFloor: true, currentMapId: 10 });
  const list = await drv.homey.flow.cards.actions.vacuum_rooms.autocomplete.rooms('', { device });
  assert.ok(list.some(r => r.id === 'floor:20:rooms:1,2' && r.name === 'All rooms (Upstairs)'));
  assert.ok(!list.some(r => r.name.startsWith('Attic')));
  await drv.homey.flow.cards.actions.mop_rooms.run({
    device, rooms: { id: 'floor:20:rooms:2' }, water: 'low', repeats: 'room_default',
  });
  assert.deepStrictEqual(device.calls[0][1], {
    roomIds: [2], mapId: 20, mode: 'mopping', suction: 'current', water: 'low', repeats: 'room_default',
  });
});

test('clean_rooms_by_name: active floor first, then other floors, readable error', async () => {
  const drv = await setup();
  const card = drv.homey.flow.cards.actions.clean_rooms_by_name;
  const device = makeDevice({ multiFloor: true, currentMapId: 10 });
  await card.run({
    device, names: 'bedroom, bathroom', mode: 'current', suction: 'current', water: 'current',
  });
  assert.deepStrictEqual(device.calls[0][1].roomIds, [1, 2]);
  assert.strictEqual(device.calls[0][1].mapId, 20);
  await assert.rejects(card.run({ device, names: 'Kitchen, Garage' }), /Room not found: Garage\. Known rooms: Kitchen, Hall, Living room/);
});

test('room ids from text: lists, duplicates and invalid input', async () => {
  const drv = await setup();
  const device = makeDevice();
  await drv.homey.flow.cards.actions.start_multi_room_cleaning_by_id_simple.run({ device, room_ids: '3, 1,3' });
  assert.deepStrictEqual(device.calls[0][1], { roomIds: [3, 1] });
  await assert.rejects(drv.homey.flow.cards.actions.start_multi_room_cleaning_by_id_simple.run({ device, room_ids: 'kitchen' }),
    /is not a list of room IDs/);
});

test('room triggers: any room, room id and floor filter', async () => {
  const drv = await setup();
  const run = drv.homey.flow.cards.triggers.room_cleaning_started.run;
  assert.strictEqual(await run({ room: { id: '' } }, { room_id: 4, map_id: 10 }), true);
  assert.strictEqual(await run({ room: { id: '2' } }, { room_id: 2, map_id: 10 }), true);
  assert.strictEqual(await run({ room: { id: 'floor:20:room:2' } }, { room_id: 2, map_id: 10 }), false);
  assert.strictEqual(await run({ room: { id: 'floor:10:room:2' } }, { room_id: 2, map_id: 10 }), true);
  const device = makeDevice({ multiFloor: true });
  const choices = await drv.homey.flow.cards.triggers.room_cleaning_started.autocomplete.room('', { device });
  assert.strictEqual(choices[0].name, 'Any room');
  assert.strictEqual(choices[0].id, '');
  const byId = drv.homey.flow.cards.triggers.room_cleaning_finished_by_id.run;
  assert.strictEqual(await byId({ room_id: ' 3 ' }, { room_id: 3 }), true);
  assert.strictEqual(await byId({ room_id: '' }, { room_id: 9 }), true);
});

test('conditions: spot cleaning counts as cleaning, bin alarm, tank, room on floor', async () => {
  const drv = await setup();
  const { conditions } = drv.homey.flow.cards;
  const device = makeDevice({ multiFloor: true });
  assert.strictEqual(await conditions.is_cleaning.run({ device }), true);
  assert.strictEqual(await conditions.dust_bag_full.run({ device }), true); // no dust bag capability, alarm on
  assert.strictEqual(await conditions.water_tank_installed.run({ device }), true);
  assert.strictEqual(await conditions.is_cleaning_room.run({ device, room: { id: 'floor:10:room:2' } }), true);
  assert.strictEqual(await conditions.is_cleaning_room.run({ device, room: { id: 'floor:20:room:2' } }), false);
});

test('shortcut_finished: any shortcut or a specific one; consumable reset cards', async () => {
  const drv = await setup();
  const t = drv.homey.flow.cards.triggers.shortcut_finished;
  assert.strictEqual(await t.run({ shortcut: { id: '' } }, { shortcut_id: '7' }), true);
  assert.strictEqual(await t.run({ shortcut: { id: '7' } }, { shortcut_id: '7' }), true);
  assert.strictEqual(await t.run({ shortcut: { id: '8' } }, { shortcut_id: '7' }), false);
  const choices = await t.autocomplete.shortcut('', { device: makeDevice() });
  assert.deepStrictEqual(choices.map(c => c.id), ['', '7']);
  const device = makeDevice();
  await drv.homey.flow.cards.actions.reset_consumable.run({ device, consumable: 'squeegee' });
  await drv.homey.flow.cards.actions.reset_filter.run({ device });
  assert.deepStrictEqual(device.calls, [['reset', 'squeegee'], ['reset', 'filter']]);
});

// ════════════════════════════════════════════════════════════════════════
// Pairing and repair (review 2026-11, findings 4, 5 and 9). No network: fetch is stubbed.
// ════════════════════════════════════════════════════════════════════════

const TOKEN = {
  access_token: 'AT', refresh_token: 'RT', expires_in: 3600, uid: 'U1', tenant_id: '000000',
};
const WRONG_PASSWORD = { status: 401, body: { error: 'limit_attempts_unauthorized', error_description: 'user password not match', remains: '4' } };
const UNKNOWN_USER = { status: 400, body: { error: 'invalid_user', error_description: 'username or password error' } };
const vacuum = (did, model = 'dreame.vacuum.r2449a') => ({ did, model, name: `Vacuum ${did}` });

/**
 * Route stubbed requests by region (host) and kind: handler({ region, kind }) returns
 * { status?, body } or an Error (network failure). kind is 'token' or 'devices'.
 */
function routeFetch(t, handler) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    const u = new URL(url);
    const region = u.hostname.split('.')[0];
    const kind = u.pathname.endsWith('/oauth/token') ? 'token' : u.pathname.endsWith('/listV2') ? 'devices' : u.pathname;
    calls.push(`${region}:${kind}`);
    const res = await handler({ region, kind });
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

const devicesAnswer = list => ({ body: { code: 0, success: true, data: { page: { records: list } } } });
const pairedDevice = did => ({ getData: () => ({ id: did }) });

/** Driver with a stub app that records session commits. */
async function setupPairing({ devices = [], region = 'eu' } = {}) {
  const drv = await setup();
  const settings = { uid: 'U1', username: 'u@example.com' };
  const app = {
    region,
    sessions: [],
    notified: 0,
    getRegion() { return this.region; },
    useSession(api, creds) { this.sessions.push({ api, creds }); this.region = creds.country; },
    notifyCredentialsChanged() { this.notified++; },
  };
  drv.homey.app = app;
  drv.homey.settings = { get: k => (k in settings ? settings[k] : null) };
  drv.getDevices = () => devices;
  const handlers = {};
  await drv.onPair({ setHandler: (name, fn) => { handlers[name] = fn; } });
  return { drv, app, handlers };
}

test('pairing commits the account session only when list_devices has vacuums', async (t) => {
  // The existing vacuum is bound on EU; the US server knows the account but has no vacuums
  routeFetch(t, ({ region, kind }) => (kind === 'token' ? { body: TOKEN }
    : devicesAnswer(region === 'eu' ? [vacuum('790067509'), vacuum('2')] : [])));
  const { app, handlers } = await setupPairing({ devices: [pairedDevice('790067509')] });

  await handlers.login({ username: 'u@example.com', password: 'pw', region: 'us' });
  assert.strictEqual(app.sessions.length, 0, 'login alone commits nothing');
  await assert.rejects(handlers.list_devices(), /No robot vacuums found .* US server/);
  assert.strictEqual(app.sessions.length, 0, 'abandoned login on another region');
  assert.strictEqual(app.region, 'eu');

  await handlers.login({ username: 'u@example.com', password: 'pw', region: 'eu' });
  assert.strictEqual(app.sessions.length, 0);
  const list = await handlers.list_devices();
  assert.deepStrictEqual(list.map(d => d.data.id), ['2']);
  assert.strictEqual(app.sessions.length, 1);
  assert.strictEqual(app.sessions[0].creds.country, 'eu');
  assert.strictEqual(app.notified, 1, 'paired vacuums restart with the new session');
  await handlers.list_devices();
  assert.strictEqual(app.sessions.length, 1, 'committed once per login');
});

test('pairing shows why the device list is empty instead of "No robot vacuums found"', async (t) => {
  routeFetch(t, ({ kind }) => (kind === 'token' ? { body: TOKEN } : { body: { code: 10007, success: false, msg: 'device not bound' } }));
  const { app, handlers } = await setupPairing();
  await handlers.login({ username: 'u@example.com', password: 'pw', region: 'eu' });
  await assert.rejects(handlers.list_devices(), /Could not read the devices on the Dreame EU server: Dreame cloud error 10007: device not bound/);
  assert.strictEqual(app.sessions.length, 0);
});

test('pairing refuses a region that would leave the paired vacuums behind', async (t) => {
  let usList = [vacuum('555')];
  routeFetch(t, ({ region, kind }) => (kind === 'token' ? { body: TOKEN } : devicesAnswer(region === 'us' ? usList : [])));
  const { app, handlers } = await setupPairing({ devices: [pairedDevice('790067509')] });
  await assert.rejects(handlers.login({ username: 'u@example.com', password: 'pw', region: 'us' }),
    /Your other vacuums use the Dreame EU server, but this login found vacuums on the US server/);
  assert.strictEqual(app.sessions.length, 0);

  // A region that also lists the paired vacuum may take over
  usList = [vacuum('790067509'), vacuum('555')];
  await handlers.login({ username: 'u@example.com', password: 'pw', region: 'us' });
  await handlers.list_devices();
  assert.strictEqual(app.sessions.length, 1);
  assert.strictEqual(app.sessions[0].creds.country, 'us');
});

test('repair commits only when the device list contains the vacuum', async (t) => {
  let answer = { body: { code: 10007, success: false, msg: 'device not bound' } };
  routeFetch(t, ({ kind }) => (kind === 'token' ? { body: TOKEN } : answer));
  const { drv, app } = await setupPairing();
  const handlers = {};
  await drv.onRepair({ setHandler: (name, fn) => { handlers[name] = fn; } }, pairedDevice('790067509'));
  const creds = { username: 'u@example.com', password: 'pw' };

  await assert.rejects(handlers.login(creds), /Could not read the devices on the Dreame EU server/);
  answer = devicesAnswer([]);
  await assert.rejects(handlers.login(creds), /This vacuum is not in that Dreame account/);
  answer = devicesAnswer([vacuum('123')]);
  await assert.rejects(handlers.login(creds), /This vacuum is not in that Dreame account/);
  assert.strictEqual(app.sessions.length, 0);

  answer = devicesAnswer([vacuum('790067509')]);
  assert.strictEqual(await handlers.login(creds), true);
  assert.strictEqual(app.sessions.length, 1);
  assert.strictEqual(app.notified, 1);
});

test('region detection skips an unreachable region; a wrong password stops at once', async (t) => {
  const unreachable = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
  let calls = routeFetch(t, ({ region, kind }) => {
    if (region === 'cn') return unreachable();
    if (region !== 'kr') return UNKNOWN_USER;
    return kind === 'token' ? { body: TOKEN } : devicesAnswer([vacuum('9')]);
  });
  const drv = await setup();
  const result = await drv._loginAndDiscover('u@example.kr', 'pw', 'auto');
  assert.strictEqual(result.region, 'kr');
  assert.deepStrictEqual(result.vacuums.map(v => v.did), ['9']);
  assert.deepStrictEqual(calls.filter(c => c.endsWith(':token')).map(c => c.split(':')[0]), DreameApi.REGIONS);

  // Wrong password on the first region: no further login attempts (account lockout)
  calls = routeFetch(t, () => WRONG_PASSWORD);
  await assert.rejects(drv._loginAndDiscover('u@example.com', 'bad', 'auto'), err => err.kind === 'wrong_password');
  assert.deepStrictEqual(calls, ['eu:token']);

  // Nobody knows the account and one region was unreachable: that is the error to show
  routeFetch(t, ({ region }) => (region === 'sg' ? unreachable() : UNKNOWN_USER));
  await assert.rejects(drv._loginAndDiscover('u@example.com', 'pw', 'auto'), err => err instanceof DreameApi.DreameTransientError && /sg/.test(err.message));

  // A region that answers without vacuums while another is unreachable: say so
  routeFetch(t, ({ region, kind }) => {
    if (region === 'us') return unreachable();
    return kind === 'token' ? { body: TOKEN } : devicesAnswer([]);
  });
  const empty = await drv._loginAndDiscover('u@example.com', 'pw', 'auto');
  assert.strictEqual(empty.vacuums.length, 0);
  assert.match(empty.discoveryError.message, /US server could not be reached/);
});
