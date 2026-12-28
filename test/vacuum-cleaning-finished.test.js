'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

const originalLoad = Module._load;
let Device;
try {
  Module._load = function (request, parent, isMain) {
    if (request === 'homey') return { Device: class {} };
    return originalLoad.call(this, request, parent, isMain);
  };
  Device = require('../drivers/vacuum/device');
} finally {
  Module._load = originalLoad;
}

function createDevice() {
  const device = new Device();
  const values = {};
  const triggers = [];
  Object.assign(device, {
    _wasCleaningSession: false, _wasZoneCleaning: false, _wasCruisingPoint: false,
    _cleaningRoomIds: [], _robotCurrentRoomId: null, _lastTaskStatus: null, _operationalState: null,
  });
  device.getCapabilityValue = id => values[id];
  device.setCapabilityValue = async (id, value) => { values[id] = value; };
  device._detectChargerRoom = () => {};
  device._diag = () => {};
  device.error = error => { throw error; };
  device.homey = {
    flow: { getDeviceTriggerCard: id => ({ trigger: async () => { triggers.push(id); } }) },
  };
  const finished = () => triggers.filter(id => id === 'cleaning_finished').length;
  return { device, finished };
}

test('a mid-clean mop wash while charging does not fire cleaning finished', async () => {
  const { device, finished } = createDevice();
  await device._applyProperty('4-7', 1);
  await device._applyProperty('2-1', 12);
  await device._applyProperty('2-1', 10);
  await device._applyProperty('2-1', 6);
  assert.equal(finished(), 0);
  await device._applyProperty('2-1', 12);
  await device._applyProperty('2-1', 5);
  await device._applyProperty('2-1', 6);
  assert.equal(finished(), 0);
  await device._applyProperty('4-7', 0);
  assert.equal(finished(), 1);
  await device._applyProperty('4-7', 0);
  await device._applyProperty('2-1', 13);
  assert.equal(finished(), 1);
});

test('fires on charging when the task already completed or is never reported', async () => {
  const reported = createDevice();
  await reported.device._applyProperty('4-7', 3);
  await reported.device._applyProperty('2-1', 12);
  await reported.device._applyProperty('4-7', 0);
  await reported.device._applyProperty('2-1', 6);
  assert.equal(reported.finished(), 1);

  const legacy = createDevice();
  await legacy.device._applyProperty('2-1', 1);
  await legacy.device._applyProperty('2-1', 6);
  assert.equal(legacy.finished(), 1);
});

function createRoomDevice(customized) {
  const { device } = createDevice();
  const writes = [];
  const actions = [];
  const store = {};
  device._did = 'did';
  device.setStoreValue = async (key, value) => { store[key] = value; };
  device.hasCapability = () => false;
  device._fireRoomStartedTriggers = () => {};
  const api = {
    getProperties: async () => [{ siid: 4, piid: 26, code: 0, value: customized }],
    setProperties: async (did, domain, props) => { writes.push(props[0].value); return [{ code: 0 }]; },
    callAction: async () => { actions.push('start'); },
  };
  device._getApi = () => api;
  return { device, writes, actions, store, api };
}

test('explicit room cleaning suspends customized cleaning until the task ends', async () => {
  const { device, writes, actions, store } = createRoomDevice(1);
  await device.startMultiRoomCleaning([1, 2], 1, 'standard', 'medium');
  assert.deepEqual(writes, [0]);
  assert.deepEqual(actions, ['start']);
  await device._applyProperty('4-7', 0);
  assert.deepEqual(writes, [0]);
  await device._applyProperty('4-7', 3);
  assert.equal(store.customCleaningRestore, 'active');
  await device._applyProperty('4-7', 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [0, 1]);
  assert.equal(store.customCleaningRestore, null);
});

test('customized cleaning is left alone when off or for simple cards, and restored if starting fails', async () => {
  const off = createRoomDevice(0);
  await off.device.startRoomCleaning(1, 1, 'standard', 'medium', null);
  await off.device._applyProperty('4-7', 3);
  await off.device._applyProperty('4-7', 0);
  assert.deepEqual(off.writes, []);

  const simple = createRoomDevice(1);
  simple.device.getCapabilityValue = () => null;
  await simple.device.startMultiRoomCleaningSimple([1]);
  assert.deepEqual(simple.writes, []);

  const failing = createRoomDevice(1);
  failing.api.callAction = async () => { throw new Error('rejected'); };
  await assert.rejects(failing.device.startRoomCleaning(1, 1, 'standard', 'medium', null), /rejected/);
  assert.deepEqual(failing.writes, [0, 1]);
  assert.equal(failing.store.customCleaningRestore, null);
});
