'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

const originalLoad = Module._load;
let Driver;
try {
  Module._load = function (request, parent, isMain) {
    if (request === 'homey') return { Driver: class {} };
    return originalLoad.call(this, request, parent, isMain);
  };
  Driver = require('../drivers/vacuum/driver');
} finally {
  Module._load = originalLoad;
}

async function getAction() {
  const actions = new Map();
  const getCard = id => ({
    registerRunListener: listener => actions.set(id, listener),
    registerArgumentAutocompleteListener: () => {},
  });
  const driver = new Driver();
  driver.homey = { flow: { getActionCard: getCard, getConditionCard: getCard, getDeviceTriggerCard: getCard } };
  await driver.onInit();
  return actions.get('start_multi_room_cleaning_by_name');
}

test('resolves case-insensitive names in order and forwards cleaning options', async () => {
  const action = await getAction();
  const calls = [];
  const device = {
    getRooms: () => [{ id: 10, name: 'Cucina' }, { id: 12, name: 'Soggiorno' }],
    startMultiRoomCleaning: async (...args) => calls.push(args),
  };
  await action({ device, room_names: ' soggiorno, CUCINA ', repeats: 2, suction: 'strong', water: 'high', mode: 'mopping' });
  assert.deepEqual(calls, [[[12, 10], 2, 'strong', 'high', { mode: 'mopping' }]]);
  await action({ device, room_names: 'cucina', repeats: 1, suction: 'quiet', water: 'low', mode: 'current' });
  assert.deepEqual(calls[1], [[10], 1, 'quiet', 'low', { mode: null }]);
});

test('rejects empty, unknown and ambiguous names before starting cleaning', async () => {
  const action = await getAction();
  let started = false;
  const device = {
    getRooms: () => [{ id: 1, name: 'Cucina' }, { id: 2, name: 'CUCINA' }, { id: 3, name: 'Bagno' }],
    startMultiRoomCleaning: async () => { started = true; },
  };
  await assert.rejects(action({ device, room_names: ' , ' }), /No room names provided/);
  await assert.rejects(action({ device, room_names: 'Bagno, Studio' }), /Room not found: Studio/);
  await assert.rejects(action({ device, room_names: 'cucina' }), /Ambiguous room name: cucina/);
  assert.equal(started, false);
});

test('uses the current room list on each invocation', async () => {
  const action = await getAction();
  let rooms = [{ id: 1, name: 'Cucina' }];
  const calls = [];
  const device = {
    getRooms: () => rooms,
    startMultiRoomCleaning: async (...args) => calls.push(args),
  };
  await action({ device, room_names: 'Cucina' });
  rooms = [{ id: 5, name: 'Cucina' }];
  await action({ device, room_names: 'Cucina' });
  assert.deepEqual(calls.map(call => call[0]), [[1], [5]]);
});

test('generated manifest contains the compose action unchanged', () => {
  const compose = require('../.homeycompose/flow/actions/start_multi_room_cleaning_by_name.json');
  const manifest = require('../app.json');
  const card = manifest.flow.actions.find(action => action.id === 'start_multi_room_cleaning_by_name');
  assert.deepEqual(card, { ...compose, id: 'start_multi_room_cleaning_by_name' });
});
