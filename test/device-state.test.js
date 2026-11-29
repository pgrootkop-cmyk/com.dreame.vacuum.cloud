'use strict';

// Device property pipeline, optimistic state and startup triggers (v1.1.0 review findings).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  boot, settle, DOCKED, sets, actions, capHistory,
} = require('./device-harness');

const CLEANING = {
  ...DOCKED, '2-1': 1, '3-2': 2, '4-1': 2, '4-7': 1,
};

test('a newer cloud-cache value wins over older MQTT data, also with MQTT down (review #9)', async () => {
  const { dev, api } = await boot();
  dev._handleMqttProperties([
    { siid: 2, piid: 1, value: 1 }, { siid: 4, piid: 1, value: 2 }, { siid: 4, piid: 7, value: 1 }, { siid: 3, piid: 2, value: 2 },
  ]);
  await settle();
  assert.equal(dev.getCapabilityValue('vacuumcleaner_state'), 'cleaning');
  dev._mqttConnected = false; // MQTT dropped; the robot docks meanwhile
  // A poll with the cache's old (pre-push) values changes nothing
  await dev._poll({ force: true });
  await settle();
  assert.equal(dev.getCapabilityValue('vacuumcleaner_state'), 'cleaning');
  // The cache got the docked state after the push: it wins right away (no 15-minute wait)
  api.setCloud({
    '2-1': 6, '4-1': 6, '4-7': 0, '3-2': 1,
  }, Date.now() + 5);
  await dev._poll({ force: true });
  await settle();
  assert.equal(dev.getCapabilityValue('vacuumcleaner_state'), 'charging');
});

test('cache values without updatedAt keep the 15-minute source priority', async () => {
  const { dev } = await boot({ apiOpts: { withUpdatedAt: false } });
  dev._handleMqttProperties([{ siid: 2, piid: 1, value: 1 }, { siid: 4, piid: 1, value: 2 }, { siid: 4, piid: 7, value: 1 }]);
  await settle();
  await dev._poll({ force: true });
  await settle();
  assert.equal(dev.getCapabilityValue('vacuumcleaner_state'), 'cleaning');
});

test('the forced poll after a start does not undo the optimistic "cleaning" (review #10)', async () => {
  const { dev, api, timers } = await boot();
  dev.capLog.length = 0;
  let commits = 0;
  const commit = dev._commit.bind(dev);
  dev._commit = async () => { commits++; return commit(); };
  await dev.startCleaning({ source: 'flow' });
  // The forced poll 3 s later still sees the pre-start cache values (same updatedAt): skipped
  const forced = timers.filter(x => x.ms === 3000 && !x.cleared).pop();
  forced.fn();
  await settle(60);
  assert.equal(commits, 0);
  assert.deepEqual(capHistory(dev, 'vacuumcleaner_state'), ['cleaning']);
  assert.deepEqual(capHistory(dev, 'onoff'), [true]);
  // Something unrelated changes in the cache before the robot reports: still no flip
  api.setCloud({ '3-1': 99 }, Date.now() + 5);
  await dev._poll({ force: true });
  await settle();
  assert.ok(commits > 0);
  assert.deepEqual(capHistory(dev, 'onoff'), [true]);
  // The robot reports: real data takes over
  api.setCloud({
    '2-1': 1, '4-1': 2, '4-7': 1, '3-2': 2,
  }, Date.now() + 10);
  await dev._poll({ force: true });
  await settle();
  assert.equal(dev.getCapabilityValue('vacuumcleaner_state'), 'cleaning');
  assert.equal(dev._optimisticState, null);
});

test('an optimistic "cleaning" the robot never confirms gives way after a minute', async () => {
  const { dev, api } = await boot();
  await dev.startCleaning({ source: 'flow' });
  dev._optimisticState.at -= 61 * 1000;
  api.setCloud({ '3-1': 98 }, Date.now() + 5);
  await dev._poll({ force: true });
  await settle();
  assert.equal(dev.getCapabilityValue('vacuumcleaner_state'), 'charging');
  assert.equal(dev.getCapabilityValue('onoff'), false);
});

test('errors already active at app start fire no triggers; new ones do (review #12)', async () => {
  const { dev, api, triggers } = await boot({
    cloud: {
      ...DOCKED, '2-1': 4, '3-2': 2, '4-1': 12, '2-2': 17,
    },
  });
  assert.deepEqual(triggers.map(t => t.id), []);
  assert.equal(dev.getCapabilityValue('alarm_stuck'), true);
  api.setCloud({ '2-2': 0, '2-1': 2, '4-1': 0 }, Date.now() + 5);
  await dev._poll({ force: true });
  await settle();
  assert.deepEqual(triggers.map(t => t.id).filter(id => id.startsWith('robot_') || id.startsWith('dreame_')), ['robot_stuck_resolved']);
  api.setCloud({ '2-2': 17, '2-1': 4, '4-1': 12 }, Date.now() + 10);
  await dev._poll({ force: true });
  await settle();
  const ids = triggers.map(t => t.id);
  assert.ok(ids.includes('dreame_error_occurred'));
  assert.ok(ids.includes('robot_stuck'));
});

test('an app restart mid-clean fires no cleaning_started (review #12)', async () => {
  const { triggers, dev } = await boot({ cloud: CLEANING });
  assert.deepEqual(triggers.map(t => t.id), []);
  assert.equal(dev._session.session.resumed, true);
});

test('a mode chosen in the Dreame app while docked is followed and used by room cleans (review #2)', async () => {
  const { dev, api } = await boot({
    cloud: { ...DOCKED, '4-50': JSON.stringify([{ k: 'SmartHost', v: 0 }]) },
    store: { rooms: [{ id: 1, name: 'Kitchen' }] },
  });
  assert.equal(dev.getCapabilityValue('dreame_cleaning_mode'), 'sweeping_and_mopping');
  dev._handleMqttProperties([{ siid: 4, piid: 23, value: 0x021402 }]); // lifting model: sweeping
  await settle();
  assert.equal(dev.getCapabilityValue('dreame_cleaning_mode'), 'sweeping');
  api.calls.length = 0;
  await dev.cleanRooms({ roomIds: [1], mode: 'sweeping_and_mopping' });
  assert.deepEqual(sets(api), [`4-23=${0x021400}`]);
  assert.equal(actions(api)[0].split(' ')[0], '4-1');
});

test('stale active segments from the map are only used during a segment job (review #8)', async () => {
  const { dev } = await boot({ cloud: CLEANING }); // whole-home clean (task 1)
  const frame = { json: { sa: [[5]] } };
  dev._activeSegments = [5];
  dev._noteActiveSegments(frame);
  assert.equal(dev._activeSegments, null);
  dev._handleMqttProperties([{ siid: 4, piid: 7, value: 3 }, { siid: 4, piid: 1, value: 18 }]); // segment job
  await settle();
  dev._noteActiveSegments(frame);
  assert.deepEqual(dev._activeSegments, [5]);
});

test('malformed MQTT pushes are skipped instead of crashing (review #25)', async () => {
  const { dev } = await boot();
  assert.doesNotThrow(() => dev._handleMqttProperties([null, 5, 'x', { siid: 3 }, { piid: 1 }, { siid: 3, piid: 1, value: 42 }]));
  assert.doesNotThrow(() => dev._handleMqttProperties({ siid: 3, piid: 1, value: 1 }));
  assert.doesNotThrow(() => dev._handleMqttProperties(null));
  await settle();
  assert.equal(dev.getCapabilityValue('measure_battery'), 42);
});
