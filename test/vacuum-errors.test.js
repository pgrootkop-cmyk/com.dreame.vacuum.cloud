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
  device.setCapabilityValue = async (id, value) => { values[id] = value; };
  device.error = error => { throw error; };
  device.homey = {
    app: { getApi: () => ({ getPropertiesFromCloud: async () => [] }) },
    flow: {
      getDeviceTriggerCard: id => ({
        trigger: async (target, tokens) => { triggers.push({ id, tokens }); },
      }),
    },
  };
  return { device, values, triggers };
}

test('reports post-cleaning and newer dock faults with meaningful descriptions', async () => {
  const { device, values, triggers } = createDevice();
  for (const [code, text] of [
    [114, 'Cleaning complete; clean the mop washboard'],
    [125, 'Dirty water drainage failed'],
    [203, 'Chassis lift malfunction'],
  ]) {
    await device._applyProperty('2-2', code);
    assert.equal(values.dreame_error, text);
    assert.deepEqual(triggers.at(-1), { id: 'dreame_error_occurred', tokens: { error: text } });
  }
});

test('preserves unknown codes and clears and re-triggers errors correctly', async () => {
  const { device, values, triggers } = createDevice();
  await device._applyProperty('2-2', 9876);
  assert.equal(values.dreame_error, 'Unknown error (9876)');
  await device._applyProperty('2-2', 9876);
  assert.equal(triggers.length, 1);
  await device._applyProperty('2-2', 0);
  assert.equal(values.dreame_error, 'None');
  await device._applyProperty('2-2', 9876);
  assert.equal(triggers.length, 2);
});

test('resolves warning 122 using detailed faults and ignores it as a notice without one', async () => {
  const { device, values, triggers } = createDevice();
  device._did = 'device';
  let faultValue = '0';
  device.homey.app.getApi = () => ({
    getPropertiesFromCloud: async (did, props) => {
      assert.equal(did, 'device');
      assert.deepEqual(props, [{ siid: 4, piid: 18 }]);
      return [{ siid: 4, piid: 18, code: 0, value: faultValue }];
    },
  });
  await device._applyProperty('2-2', 122);
  assert.equal(values.dreame_error, 'None');
  assert.equal(triggers.length, 0);
  faultValue = '122,114';
  await device._applyProperty('2-2', 122);
  assert.equal(values.dreame_error, 'Cleaning complete; clean the mop washboard');
  assert.equal(triggers[0].tokens.error, values.dreame_error);
  faultValue = '30';
  await device._applyProperty('2-2', 122);
  assert.equal(values.dreame_error, 'Fan speed error');
  assert.equal(triggers[1].tokens.error, 'Fan speed error');
  faultValue = '';
  await device._applyProperty('2-2', 122);
  assert.equal(values.dreame_error, 'None');
  assert.equal(triggers.length, 2);
});

test('ignores missing fault details for warning 122 and logs only unreadable ones', async () => {
  const { device, values, triggers } = createDevice();
  const errors = [];
  const diagnostics = [];
  device.error = (...args) => errors.push(args);
  device._diag = message => diagnostics.push(message);
  await device._applyProperty('2-2', 122);
  assert.equal(values.dreame_error, 'None');
  assert.equal(triggers.length, 0);
  assert.equal(errors.length, 0);
  assert.equal(diagnostics.length, 1);
  device.homey.app.getApi = () => ({
    getPropertiesFromCloud: async () => [{ siid: 4, piid: 18, code: 0, value: 'garbled' }],
  });
  await device._applyProperty('2-2', 122);
  assert.equal(values.dreame_error, 'None');
  assert.equal(errors.length, 1);
});

test('a late warning lookup cannot overwrite a newer error update', async () => {
  const { device, values, triggers } = createDevice();
  let complete;
  device.homey.app.getApi = () => ({
    getPropertiesFromCloud: () => new Promise(resolve => { complete = resolve; }),
  });
  const pending = device._applyProperty('2-2', 122);
  await device._applyProperty('2-2', 0);
  complete([{ siid: 4, piid: 18, code: 0, value: '114' }]);
  await pending;
  assert.equal(values.dreame_error, 'None');
  assert.equal(triggers.length, 0);
});

test('accepts numeric error strings without turning a string zero into an error', async () => {
  const { device, values, triggers } = createDevice();
  await device._applyProperty('2-2', '125');
  assert.equal(values.dreame_error, 'Dirty water drainage failed');
  await device._applyProperty('2-2', '0');
  assert.equal(values.dreame_error, 'None');
  assert.equal(triggers.length, 1);
});
