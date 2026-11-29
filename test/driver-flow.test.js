'use strict';
// Flow card wiring in drivers/vacuum/driver.js, with a mocked Homey runtime.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const APP = path.join(__dirname, '..');
const Rooms = require('../lib/rooms');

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
