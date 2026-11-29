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

test('waypoint: arrival from whichever signal comes first, once', () => {
  const { events } = run([
    [0, docked()],
    [1000, cleaning({ status: 19, taskStatus: 2 })],
    // STATE says stopped before STATUS changes (the order that broke stop-in-place, forum #135)
    [60000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 2, status: 19 }],
    [61000, { homeyState: 'stopped', atDock: false, returning: false, taskStatus: 0, status: 0 }],
  ], { arm: { kind: 'waypoint', waypoint: { id: 'w1', name: 'Hall' }, stopAfter: true } });
  const arrivals = events.filter(e => e.type === 'waypoint_arrived');
  assert.strictEqual(arrivals.length, 1);
  assert.strictEqual(arrivals[0].stopAfter, true);
  assert.strictEqual(arrivals[0].t, 60000);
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
