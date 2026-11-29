'use strict';

// Device job starts: resume, CleanGenius suspend / restore, waypoints (v1.1.0 review findings).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  boot, settle, DOCKED, sets, actions,
} = require('./device-harness');

const CG_OFF = JSON.stringify([{ k: 'SmartHost', v: 0 }]);
const CG_ON = '4-50={"k":"SmartHost","v":1}';
const CG_SUSPEND = '4-50={"k":"SmartHost","v":0}';
const KITCHEN = { rooms: [{ id: 1, name: 'Kitchen' }] };

/** The robot finishes its job and is back in the dock (the cache has it). */
async function finishAtDock(dev, api) {
  api.setCloud({
    '2-1': 13, '3-2': 1, '4-1': 6, '4-7': 0,
  }, Date.now() + 5);
  await dev._poll({ force: true });
  await settle(80);
}

test('resume never starts a new clean when nothing is paused (review #22)', async () => {
  const { dev, api } = await boot();
  api.calls.length = 0;
  await assert.rejects(dev.resumeCleaning(), { message: 'Nothing to resume: the vacuum is not paused.' });
  assert.deepEqual(actions(api), []);
});

test('resume follows Tasshack start(): wash, return to dock or START (review #6)', async () => {
  const cases = [
    // [what, cloud, expected action]
    ['paused room clean', { '2-1': 3, '3-2': 2, '4-1': 1, '4-7': 8 }, '2-1'],
    ['return to wash paused', { '2-1': 3, '3-2': 2, '4-1': 1, '4-7': 3, '4-25': 3 }, '4-4 [{"piid":10,"value":"2,1"}]'],
    ['washing paused mid-job', { '2-1': 21, '3-2': 1, '3-1': 60, '4-1': 6, '4-7': 31, '4-25': 4 }, '4-4 [{"piid":10,"value":"2,1"}]'],
    ['washing paused at the dock', { '2-1': 21, '3-2': 1, '3-1': 60, '4-1': 6, '4-7': 0, '4-25': 4 }, '4-4 [{"piid":10,"value":"1,1"}]'],
    ['return to dock paused', { '2-1': 3, '3-2': 2, '4-1': 1, '4-7': 17 }, '3-1'],
    ['fast mapping paused', { '2-1': 3, '3-2': 2, '4-1': 1, '4-7': 5 }, '4-1 [{"piid":1,"value":21}]'],
  ];
  for (const [what, cloud, expected] of cases) {
    const { dev, api } = await boot({ cloud: { ...DOCKED, ...cloud } });
    api.calls.length = 0;
    await dev.resumeCleaning();
    assert.deepEqual(actions(api), [expected], what);
  }
});

test('whole home writes the water level where this robot keeps it (review #3)', async () => {
  // r2253w: mop humidity in WETNESS_LEVEL 28-1
  const wet = await boot({ cloud: { ...DOCKED, '4-50': CG_OFF } });
  wet.api.calls.length = 0;
  await wet.dev.cleanWholeHome({ water: 'high' });
  assert.deepEqual(sets(wet.api), ['28-1=27']);
  assert.deepEqual(actions(wet.api), ['2-1']);
  // Self-wash robot without wetness: byte 2 of the grouped 4-23
  const grouped = await boot({
    cloud: { ...DOCKED, '4-50': CG_OFF },
    store: { model: 'dreame.vacuum.r2316', firmwareVersion: '4.3.9_2000', unsupportedProps: ['28-1', '4-105'] },
  });
  grouped.api.calls.length = 0;
  await grouped.dev.cleanWholeHome({ water: 'high' });
  assert.deepEqual(sets(grouped.api), [`4-23=${0x031400}`]);
});

test('a failed start switches CleanGenius back on (review #5)', async () => {
  const zone = await boot({ apiOpts: { failActions: true } });
  zone.api.calls.length = 0;
  await assert.rejects(zone.dev.startZoneCleaning([[0, 0, 2000, 2000]], 1, null, null, 'Z', 'z1', false), /robot offline/);
  assert.deepEqual(sets(zone.api), [CG_SUSPEND, CG_ON]);
  assert.equal(zone.dev.getCapabilityValue('dreame_cleangenius'), 'routine');
  assert.equal(zone.dev.getStoreValue('cgRestore'), null);
  assert.equal(zone.dev._session._pending, null);

  const rooms = await boot({ store: KITCHEN, apiOpts: { failActions: true } });
  rooms.api.calls.length = 0;
  await assert.rejects(rooms.dev.cleanRooms({ roomIds: [1], suction: 'turbo' }), /robot offline/);
  assert.deepEqual(sets(rooms.api), [CG_SUSPEND, CG_ON]);
  assert.equal(rooms.dev._session._pending, null);
});

test('whole home: battery check first, and a failed start undoes everything (review #5, #20)', async () => {
  const low = await boot({
    cloud: {
      ...DOCKED, '3-1': 10, '3-2': 2, '2-1': 2, '4-1': 0,
    },
  });
  low.api.calls.length = 0;
  await assert.rejects(low.dev.cleanWholeHome({ suction: 'turbo' }), /battery is too low/);
  assert.deepEqual(sets(low.api), []);
  assert.equal(low.dev.getCapabilityValue('dreame_cleangenius'), 'routine');

  const failing = await boot({ apiOpts: { failActions: true } });
  failing.api.calls.length = 0;
  await assert.rejects(failing.dev.cleanWholeHome({ suction: 'turbo' }), /robot offline/);
  assert.equal(failing.dev._session._pending, null);
  assert.deepEqual(sets(failing.api), [CG_SUSPEND, '4-4=3', CG_ON]);
  assert.equal(failing.dev.getCapabilityValue('dreame_cleangenius'), 'routine');
});

test('a failed CleanGenius restore keeps its restore info (review #5)', async () => {
  const { dev, api } = await boot();
  dev._cgRestore = 'routine';
  await dev.setStoreValue('cgRestore', 'routine');
  api.failSet = true;
  await assert.rejects(dev._restoreCleanGenius(), /set failed/);
  assert.equal(dev._cgRestore, 'routine');
  assert.equal(dev.getStoreValue('cgRestore'), 'routine');
});

test('"each room\'s default" without defaults leaves CleanGenius alone (review #23)', async () => {
  const { dev, api } = await boot({ store: KITCHEN });
  api.calls.length = 0;
  await dev.cleanRooms({
    roomIds: [1], mode: 'room_default', suction: 'room_default', water: 'room_default',
  });
  assert.deepEqual(sets(api), []);
  assert.deepEqual(actions(api).map(a => a.split(' ')[0]), ['4-1']);
  await dev.setRoomSettings({ roomId: 1, defaults: { suction: 'turbo' } });
  api.calls.length = 0;
  await dev.cleanRooms({ roomIds: [1], suction: 'room_default' });
  assert.deepEqual(sets(api), [CG_SUSPEND]);
});

test('waypoint: restore info stored before any change, restored when the start fails (review #4)', async () => {
  const { dev, api } = await boot({ apiOpts: { failActions: true } });
  const store = dev.setStoreValue.bind(dev);
  dev.setStoreValue = async (k, v) => { api.calls.push(['store', k]); return store(k, v); };
  api.calls.length = 0;
  await assert.rejects(dev.navigateToWaypoint(1000, 1000, 'Sofa', 'w1', true), /robot offline/);
  const order = api.calls.map(c => (c[0] === 'store' ? `store ${c[1]}` : c[0]));
  assert.ok(order.indexOf('store waypointRestore') < order.indexOf('set'));
  assert.deepEqual(sets(api), [CG_SUSPEND, `4-23=${0x021402}`, '4-4=0', `4-23=${0x021400}`, '4-4=1', CG_ON]);
  assert.equal(dev.getStoreValue('waypointRestore'), null);
  assert.equal(dev.getCapabilityValue('dreame_cleaning_mode'), 'sweeping_and_mopping');
  assert.equal(dev.getCapabilityValue('dreame_cleangenius'), 'routine');
  assert.equal(dev._session._pending, null);
});

test('waypoint: an app restart mid-waypoint still restores at the end of the session (review #4)', async () => {
  const { dev, api } = await boot({
    cloud: {
      ...DOCKED, '2-1': 1, '3-2': 2, '4-1': 19, '4-7': 2, '4-23': 0x021402, '4-4': 0, '4-50': CG_OFF,
    },
    store: { waypointRestore: { mode: 'sweeping_and_mopping', suction: 'standard' }, cgRestore: 'routine' },
  });
  assert.equal(dev._session.session.kind, 'zone'); // rebuilt after the restart: no waypoint arrival
  api.calls.length = 0;
  await finishAtDock(dev, api);
  assert.deepEqual(sets(api), [`4-23=${0x021400}`, '4-4=1', CG_ON]);
  assert.equal(dev.getStoreValue('waypointRestore'), null);
  assert.equal(dev.getStoreValue('cgRestore'), null);
});

test('waypoint: a pending restore is applied before the next job and never overwritten (review #4)', async () => {
  const { dev, api } = await boot({
    cloud: {
      ...DOCKED, '4-23': 0x021402, '4-4': 0, '4-50': CG_OFF,
    },
    store: { waypointRestore: { mode: 'sweeping_and_mopping', suction: 'standard' } },
  });
  api.calls.length = 0;
  await dev.navigateToWaypoint(1000, 1000, 'Hall', 'w2', false);
  // The old waypoint's restore runs first, so the new one saves the user's settings
  assert.deepEqual(sets(api).slice(0, 2), [`4-23=${0x021400}`, '4-4=1']);
  assert.deepEqual(dev.getStoreValue('waypointRestore'), { mode: 'sweeping_and_mopping', suction: 'standard' });
});

test('a flow on "cleaning finished" waits for the CleanGenius restore (review #16)', async () => {
  const {
    dev, api, homey,
  } = await boot({
    cloud: {
      ...DOCKED, '2-1': 1, '3-2': 2, '4-1': 2, '4-7': 1, '4-50': CG_OFF,
    },
    store: { cgRestore: 'routine', ...KITCHEN },
  });
  let flowRun = null;
  homey.flow.getDeviceTriggerCard = id => ({
    trigger: async () => {
      if (id === 'cleaning_finished') flowRun = dev.cleanRooms({ roomIds: [1], suction: 'turbo' });
    },
  });
  api.calls.length = 0;
  await finishAtDock(dev, api);
  assert.ok(flowRun, 'the flow ran');
  await flowRun;
  // Restore first, then the new job switches it off again (and will restore it after)
  assert.deepEqual(sets(api), [CG_ON, CG_SUSPEND]);
  assert.equal(dev.getStoreValue('cgRestore'), 'routine');
});

test('waypoint: a run that ends away from the point (route blocked) is no arrival: no stop, no trigger', async () => {
  const { dev, api, triggers } = await boot();
  await dev.navigateToWaypoint(-3218, -876, 'Test', 'w9', true);
  api.calls.length = 0;
  dev._robotWorld = { x: 150, y: 200 }; // back at the dock, 3.5 m away
  dev._dispatchSessionEvents([{ type: 'waypoint_arrived', waypoint: { id: 'w9', name: 'Test' }, stopAfter: true }]);
  await settle(20);
  assert.ok(!api.calls.some(c => c[0] === 'action' && String(c[1]).startsWith('4-2')), 'no stop in place');
  assert.ok(!triggers.some(t => t.id === 'waypoint_arrived'), 'no "arrived" trigger');
  assert.ok(dev.logs.some(l => l.includes('waypoint Test not reached (3.5 m away)')));
});

test('waypoint: a robot at the point is stopped there (stop-after) and fires "arrived"', async () => {
  const { dev, api, triggers } = await boot();
  await dev.navigateToWaypoint(-3218, -876, 'Test', 'w9', true);
  api.calls.length = 0;
  dev._robotWorld = { x: -3150, y: -900 }; // 7 cm from the point
  dev._dispatchSessionEvents([{ type: 'waypoint_arrived', waypoint: { id: 'w9', name: 'Test' }, stopAfter: true }]);
  await settle(20);
  assert.ok(api.calls.some(c => c[0] === 'action' && String(c[1]).startsWith('4-2')), 'stopped in place');
  assert.ok(triggers.some(t => t.id === 'waypoint_arrived'));
});

test('waypoint: an error during the run (61, route blocked) is no arrival, even close to the point', async () => {
  const { dev, api, triggers } = await boot();
  await dev.navigateToWaypoint(-3218, -876, 'Test', 'w9', true);
  dev._errorTriggersSeeded = true;
  await dev._applyErrors({ code: 61, deviceCode: 61, text: 'Cleaning route is blocked', isError: true, isWarning: false });
  api.calls.length = 0;
  dev._robotWorld = { x: -3000, y: -800 }; // stuck 0.2 m short of the point
  dev._dispatchSessionEvents([{ type: 'waypoint_arrived', waypoint: { id: 'w9', name: 'Test' }, stopAfter: true }]);
  await settle(20);
  assert.ok(!api.calls.some(c => c[0] === 'action' && String(c[1]).startsWith('4-2')), 'no stop in place');
  assert.ok(!triggers.some(t => t.id === 'waypoint_arrived'));
  assert.ok(dev.logs.some(l => l.includes('waypoint Test not reached (error 61)')));
});
