'use strict';

const test = require('node:test');
const assert = require('node:assert');
const SessionTracker = require('../lib/session');

/** Run a trace of [msOffset, snapshot] through a tracker with a controllable clock. */
function run(trace, { arm, opts } = {}) {
  let now = 0;
  const tracker = new SessionTracker({ now: () => now, ...opts });
  const events = [];
  if (arm) tracker.arm(arm);
  for (const [t, snap] of trace) {
    now = t;
    for (const e of tracker.update(snap)) events.push({ t, ...e });
    for (const e of tracker.tick()) events.push({ t, ...e });
  }
  return { events, tracker, types: events.map(e => e.type + (e.roomId ? `:${e.roomId}` : '')) };
}

const docked = (extra = {}) => ({
  homeyState: 'charging', state: 13, atDock: true, returning: false, taskStatus: 0, status: 6, ...extra,
});
const cleaning = (extra = {}) => ({
  homeyState: 'cleaning', atDock: false, returning: false, taskStatus: 3, status: 18, ...extra,
});

test('card room clean with a mid-clean mop wash: one start, ordered rooms, one finish at the dock', () => {
  const { types } = run([
    [0, docked()],
    [1000, cleaning({ state: 122 })], // leaving dock
    [2000, cleaning({ currentRoomId: 1 })],
    [40000, cleaning({ currentRoomId: 1 })],
    [80000, cleaning({ currentRoomId: 2 })],
    [120000, cleaning({ currentRoomId: 2 })],
    // back to wash the mops: task still running
    [130000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 3, status: 18 }],
    [140000, { homeyState: 'docked', atDock: true, returning: false, taskStatus: 3, status: 18 }],
    [200000, cleaning({ currentRoomId: 2 })],
    // done: task completed while returning, finish fires on arrival
    [300000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 }],
    [320000, docked()],
  ], { arm: { kind: 'rooms', rooms: [1, 2], mode: 'sweeping' } });
  assert.deepStrictEqual(types, [
    'session_started', 'room_started:1', 'room_finished:1', 'room_started:2',
    'room_finished:2', 'session_finished', 'returned_to_dock',
  ]);
});

test('external clean: transit rooms are ignored, job rooms come from the map', () => {
  const { types, events } = run([
    [0, docked()],
    [1000, cleaning({ activeSegments: [3] })],
    [2000, cleaning({ currentRoomId: 5 })], // transit through room 5
    [12000, cleaning({ currentRoomId: 3 })],
    [60000, cleaning({ currentRoomId: 3 })],
    [100000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 }],
    [130000, docked()],
  ]);
  assert.deepStrictEqual(types, ['session_started', 'room_started:3', 'room_finished:3', 'session_finished', 'returned_to_dock']);
  assert.strictEqual(events[0].session.source, 'external');
});

test('robot without task status: legacy finish at the dock, not on a stale value right after start', () => {
  const { types } = run([
    [0, docked({ taskStatus: null })],
    [1000, cleaning({ taskStatus: null, status: 2 })],
    [3000, docked({ taskStatus: null })], // lagging cache right after the start command
    [5000, cleaning({ taskStatus: null, status: 2 })],
    [600000, docked({ taskStatus: null })],
  ]);
  assert.deepStrictEqual(types, ['session_started', 'session_finished', 'returned_to_dock']);
});

test('task-based finish is not armed before the task was seen active (phantom finish)', () => {
  const { types } = run([
    [0, docked()],
    [1000, cleaning({ taskStatus: 0, status: 2 })], // optimistic state before the robot reports
    [3000, docked()], // stale cache
    [8000, cleaning({ taskStatus: 1, status: 2 })],
    [500000, docked()],
  ]);
  assert.deepStrictEqual(types.filter(x => x === 'session_finished').length, 1);
  assert.strictEqual(types.at(-2), 'session_finished');
});

test('zone: early finish when leaving zone cleaning, carries stop-after', () => {
  const { events } = run([
    [0, docked()],
    [1000, cleaning({ status: 19, taskStatus: 2 })],
    [90000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 }],
    [120000, docked()],
  ], { arm: { kind: 'zone', zone: { id: 'z1', name: 'Rug' }, stopAfter: true } });
  const zone = events.find(e => e.type === 'zone_finished');
  assert.ok(zone.early);
  assert.strictEqual(zone.zone.name, 'Rug');
  assert.strictEqual(zone.stopAfter, true);
  assert.strictEqual(events.filter(e => e.type === 'zone_finished').length, 1);
});

test('waypoint: arrival when the task completes, once', () => {
  const { events } = run([
    [0, docked()],
    [1000, cleaning({ status: 19, taskStatus: 2 })],
    // STATE says stopped before STATUS changes (forum #135): with the task still running this
    // is no arrival yet (it is also what a pause looks like)
    [60000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 2, status: 19 }],
    [61000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 0, status: 0 }],
    [62000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 0, status: 0 }],
  ], { arm: { kind: 'waypoint', waypoint: { id: 'w1', name: 'Hall' }, stopAfter: true } });
  const arrivals = events.filter(e => e.type === 'waypoint_arrived');
  assert.strictEqual(arrivals.length, 1);
  assert.strictEqual(arrivals[0].stopAfter, true);
  assert.strictEqual(arrivals[0].t, 61000);
});

const ZONE = { kind: 'zone', zone: { id: 'z1', name: 'Rug' }, stopAfter: true };
const zoneEvents = events => events.filter(e => e.type === 'zone_finished' || e.type === 'waypoint_arrived');

test('stop-after zone: a pause, a mop-wash return or a recharge is no zone end (review #1)', () => {
  const { events } = run([
    [0, docked()],
    [1000, cleaning({ status: 19, taskStatus: 2 })],
    // paused mid-zone (state 3, status 1, task 7)
    [30000, { homeyState: 'stopped', state: 3, atDock: false, returning: false, taskStatus: 7, status: 1 }],
    [40000, cleaning({ status: 19, taskStatus: 2 })],
    // back to the dock to wash the mop: status 3 while the task still runs
    [50000, { homeyState: 'docked', state: 10, atDock: false, returning: true, taskStatus: 2, status: 3 }],
    [60000, { homeyState: 'docked', state: 9, atDock: true, returning: false, taskStatus: 2, status: 6 }],
    [70000, cleaning({ status: 19, taskStatus: 2 })],
    // error mid-zone
    [80000, { homeyState: 'stopped', state: 4, hasError: true, atDock: false, returning: false, taskStatus: 2, status: 12 }],
    [90000, cleaning({ status: 19, taskStatus: 2 })],
    // zone done: task completed while the robot heads home
    [120000, { homeyState: 'docked', state: 5, atDock: false, returning: true, taskStatus: 0, status: 3 }],
  ], { arm: ZONE });
  const zones = zoneEvents(events);
  assert.strictEqual(zones.length, 1);
  assert.strictEqual(zones[0].t, 120000);
  assert.strictEqual(zones[0].early, true);
  assert.strictEqual(zones[0].stopAfter, true);
});

test('stop-after zone completed at the dock: no stop, the finish reports the zone (review #1)', () => {
  const { events } = run([
    [0, docked()],
    [1000, cleaning({ status: 19, taskStatus: 2 })],
    [120000, docked({ status: 6, taskStatus: 0 })],
  ], { arm: ZONE });
  const zones = zoneEvents(events);
  assert.strictEqual(zones.length, 1);
  assert.strictEqual(zones[0].early, false);
  assert.strictEqual(zones[0].stopAfter, false);
});

test('waypoint paused or in error en route is no arrival (review #1)', () => {
  const { events } = run([
    [0, docked()],
    [1000, cleaning({ status: 19, taskStatus: 2 })],
    [10000, { homeyState: 'stopped', state: 3, atDock: false, returning: false, taskStatus: 7, status: 1 }],
    [20000, { homeyState: 'stopped', state: 2, atDock: false, returning: false, taskStatus: 7, status: 0 }],
    [30000, { homeyState: 'stopped', state: 4, hasError: true, atDock: false, returning: false, taskStatus: 7, status: 12 }],
  ], { arm: { kind: 'waypoint', waypoint: { id: 'w1', name: 'Sofa' }, stopAfter: true } });
  assert.deepStrictEqual(zoneEvents(events), []);
});

test('zone on a robot without task status: ends on BACK_HOME after zone cleaning (Tasshack)', () => {
  const noTask = { taskStatus: null, taskStatusSupported: false };
  const { events } = run([
    [0, docked(noTask)],
    [1000, cleaning({ ...noTask, status: 19 })],
    [20000, { homeyState: 'stopped', state: 3, atDock: false, returning: false, ...noTask, status: 1 }],
    [30000, cleaning({ ...noTask, status: 19 })],
    [90000, { homeyState: 'docked', state: 5, atDock: false, returning: true, ...noTask, status: 3 }],
  ], { arm: ZONE });
  const zones = zoneEvents(events);
  assert.strictEqual(zones.length, 1);
  assert.strictEqual(zones[0].t, 90000);
  assert.strictEqual(zones[0].stopAfter, true);
});

test('monitoring / video cruise is no cleaning session; the next clean still starts one (review #7)', () => {
  const { types } = run([
    [0, docked()],
    [1000, { homeyState: 'cleaning', state: 98, atDock: false, returning: false, taskStatus: 22, status: 23 }],
    [600000, { homeyState: 'docked', state: 6, atDock: true, returning: false, taskStatus: 0, status: 6 }],
    [4000000, cleaning({ state: 1, status: 2, taskStatus: 1 })],
  ]);
  assert.deepStrictEqual(types, ['returned_to_dock', 'session_started']);
});

test('a session that never saw a cleaning task is dropped once the robot is idle (review #7)', () => {
  const { types, tracker } = run([
    [0, docked()],
    // ambiguous start (task not reported yet), then the robot reports no cleaning task
    [1000, cleaning({ state: 122, status: 2, taskStatus: null })],
    [5000, docked({ taskStatus: 0 })],
    [90000, docked({ taskStatus: 0 })],
  ]);
  assert.strictEqual(tracker.session, null);
  assert.deepStrictEqual(types, ['session_started']); // no phantom cleaning_finished
  const next = run([
    [0, docked()],
    [1000, cleaning({ state: 122, status: 2, taskStatus: null })],
    [90000, docked({ taskStatus: 0 })],
    [200000, cleaning({ state: 1, status: 2, taskStatus: 1 })],
  ]);
  assert.deepStrictEqual(next.types.filter(x => x.startsWith('session_')), ['session_started', 'session_started']);
});

test('station cleaning after the job does not hold the finish back', () => {
  const { types } = run([
    [0, docked()],
    [1000, cleaning({ status: 2, taskStatus: 1 })],
    [300000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 }],
    [310000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 27, status: 3 }],
    [320000, docked({ taskStatus: 27 })],
  ]);
  assert.deepStrictEqual(types, ['session_started', 'session_finished', 'returned_to_dock']);
});

test('stale active segments do not replace the rooms of a whole-home clean (review #8)', () => {
  const stale = [5]; // left over from yesterday's room clean (map data keeps the last "sa")
  const { tracker, types } = run([
    [0, docked({ allRoomIds: [1, 2, 3, 5] })],
    [1000, cleaning({ status: 2, taskStatus: 1, activeSegments: stale, allRoomIds: [1, 2, 3, 5] })],
    [20000, cleaning({ status: 2, taskStatus: 1, activeSegments: stale, currentRoomId: 1 })],
    [60000, cleaning({ status: 2, taskStatus: 1, activeSegments: stale, currentRoomId: 1 })],
  ]);
  assert.deepStrictEqual(tracker.session.rooms, [1, 2, 3, 5]);
  assert.deepStrictEqual(types, ['session_started', 'room_started:1']);
  // A segment job started in the Dreame app does use them
  const seg = run([
    [0, docked()],
    [1000, cleaning({ status: 18, taskStatus: 3, activeSegments: [2, 3] })],
  ]);
  assert.deepStrictEqual(seg.tracker.session.rooms, [2, 3]);
});

test('already cleaning in the first snapshot: a resumed session, no new start (review #12)', () => {
  const { events } = run([[0, cleaning({ status: 2, taskStatus: 1 })]]);
  assert.strictEqual(events[0].type, 'session_started');
  assert.strictEqual(events[0].session.resumed, true);
  const fresh = run([[0, docked()], [1000, cleaning({ status: 2, taskStatus: 1 })]]);
  assert.strictEqual(fresh.events[0].session.resumed, false);
});

test('a command armed mid-job starts a new context; disarm rolls it back (review #15)', () => {
  let now = 0;
  const tr = new SessionTracker({ now: () => now });
  const events = [];
  const step = (t, snap) => { now = t; events.push(...tr.update(snap).map(e => e.type + (e.roomId ? `:${e.roomId}` : ''))); };
  tr.arm({ kind: 'rooms', rooms: [1, 2] });
  step(0, docked());
  step(1000, cleaning({ currentRoomId: 1 }));
  step(40000, cleaning({ currentRoomId: 1 }));
  // A failed mid-job command changes nothing
  const failed = tr.arm({ kind: 'rooms', rooms: [9] });
  tr.disarm(failed);
  assert.deepStrictEqual(tr.session.rooms, [1, 2]);
  // A new room clean while room 1 is being cleaned: room 1 must not finish as if cleaned
  now = 50000;
  tr.arm({ kind: 'rooms', rooms: [3] });
  assert.deepStrictEqual(tr.session.rooms, [3]);
  step(60000, cleaning({ currentRoomId: 3 }));
  step(100000, cleaning({ currentRoomId: 3 }));
  step(300000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 });
  step(320000, docked());
  assert.deepStrictEqual(events, [
    'session_started', 'room_started:1', 'room_started:3', 'room_finished:3', 'session_finished', 'returned_to_dock',
  ]);
});

test('stop in place: finish after the robot stays stopped', () => {
  const { types } = run([
    [0, docked()],
    [1000, cleaning()],
    [60000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 0, status: 0 }],
    [100000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 0, status: 0 }],
    [200000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 0, status: 0 }],
  ]);
  assert.ok(types.includes('session_finished'));
});

test('no live position for card rooms: start events fall back after the grace period', () => {
  const { types } = run([
    [0, docked()],
    [1000, cleaning()],
    [200000, cleaning()],
    [300000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 }],
    [320000, docked()],
  ], { arm: { kind: 'rooms', rooms: [4, 6] } });
  assert.deepStrictEqual(types.filter(x => x.startsWith('room_')), ['room_started:4', 'room_started:6', 'room_finished:4', 'room_finished:6']);
});

test('returned to dock after a manual dock command (no session)', () => {
  const { types } = run([
    [0, { homeyState: 'stopped', atDock: false, taskStatus: 0, status: 0 }],
    [5000, { homeyState: 'docked', atDock: false, returning: true, taskStatus: 0, status: 3 }],
    [40000, docked()],
  ]);
  assert.deepStrictEqual(types, ['returned_to_dock']);
});

test('isCleaningRoom reflects the current job room', () => {
  let now = 0;
  const tr = new SessionTracker({ now: () => now });
  tr.arm({ kind: 'rooms', rooms: [7] });
  tr.update(docked());
  now = 1000; tr.update(cleaning({ currentRoomId: 7 }));
  now = 40000; tr.update(cleaning({ currentRoomId: 7 }));
  assert.strictEqual(tr.isCleaningRoom(7), true);
  assert.strictEqual(tr.isCleaningRoom(8), false);
});
