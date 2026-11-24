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
