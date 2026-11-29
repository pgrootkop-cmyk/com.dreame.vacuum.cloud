'use strict';

const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/state');

test('unmapped states seen in the field are mapped (116/117/118/121/122, 0)', () => {
  assert.strictEqual(S.deriveHomeyState({ state: 121 }), 'docked'); // entering dock
  assert.strictEqual(S.deriveHomeyState({ state: 122 }), 'cleaning'); // leaving dock
  assert.strictEqual(S.deriveHomeyState({ state: 116 }), 'docked'); // installing mop
  assert.strictEqual(S.deriveHomeyState({ state: 117 }), 'docked');
  assert.strictEqual(S.deriveHomeyState({ state: 118 }), 'charging'); // intelligent recharging
  assert.strictEqual(S.deriveHomeyState({ state: 0 }), 'charging'); // raw 0 = charging completed
  assert.strictEqual(S.deriveHomeyState({ state: 27 }), 'spot_cleaning');
  assert.strictEqual(S.deriveOperationalState({ state: 121 }), 'returning');
  assert.strictEqual(S.deriveOperationalState({ state: 122 }), 'sweeping');
});

test('reference alignments: 15 cleaning, 19/103/104 docked', () => {
  assert.strictEqual(S.deriveHomeyState({ state: 15 }), 'cleaning');
  assert.strictEqual(S.deriveHomeyState({ state: 19 }), 'docked');
  assert.strictEqual(S.deriveHomeyState({ state: 103 }), 'docked');
  assert.strictEqual(S.deriveHomeyState({ state: 104 }), 'docked');
});

test('unknown STATE falls back to STATUS in both directions; nothing known = null', () => {
  assert.strictEqual(S.deriveHomeyState({ state: 999, status: 18 }), 'cleaning');
  assert.strictEqual(S.deriveHomeyState({ state: 999, status: 3 }), 'docked');
  assert.strictEqual(S.deriveHomeyState({ state: 999, status: 6 }), 'charging');
  assert.strictEqual(S.deriveHomeyState({ state: null, status: 1 }), 'stopped');
  assert.strictEqual(S.deriveHomeyState({ state: null, status: 0, chargingStatus: 3 }), 'charging');
  assert.strictEqual(S.deriveHomeyState({ state: 999 }), null);
  assert.strictEqual(S.deriveOperationalState({ state: 999 }), null); // no bogus "idle" trigger
  // A known STATE is not overridden by STATUS (no flip-flop)
  assert.strictEqual(S.deriveHomeyState({ state: 10, status: 18 }), 'docked');
});

test('old state enum translation only for old-enum models above 18', () => {
  assert.strictEqual(S.normalizeState(24, { oldStateEnum: true }), 22); // old AUTO_EMPTYING
  assert.strictEqual(S.normalizeState(26, { oldStateEnum: true }), 24); // old SMART_CHARGING
  assert.strictEqual(S.normalizeState(24, { oldStateEnum: false }), 24);
  assert.strictEqual(S.normalizeState(13, { oldStateEnum: true }), 13);
  assert.strictEqual(S.normalizeState(null), null);
  assert.strictEqual(S.normalizeState('12'), 12);
});

test('dock and returning detection', () => {
  assert.strictEqual(S.isAtDock({ state: 13 }), true);
  assert.strictEqual(S.isAtDock({ state: 5 }), false);
  assert.strictEqual(S.isAtDock({ state: 999, chargingStatus: 1 }), true);
  assert.strictEqual(S.isAtDock({}), null);
  assert.strictEqual(S.isReturning({ state: 5 }), true);
  assert.strictEqual(S.isReturning({ state: 1 }), false);
});

test('error filter: FAULTS first, hidden codes, legacy remap, ignored warnings', () => {
  // FAULTS wins over 2-2
  assert.strictEqual(S.filterError(0, { faults: '106,68' }).code, 106);
  // 68 is hidden on self-wash-base robots (GH #56)
  assert.strictEqual(S.filterError(68, { selfWashBase: true }).code, 0);
  assert.strictEqual(S.filterError(68, { selfWashBase: false }).isWarning, true);
  // 20 while charging, 84 and 122 are hidden
  assert.strictEqual(S.filterError(20, { charging: true }).code, 0);
  assert.strictEqual(S.filterError(84).code, 0);
  assert.strictEqual(S.filterError(122).code, 0);
  // Legacy warnings (e.g. r2253w): 84 -> check mop (warning), 85 -> dirty water full (error)
  const legacy84 = S.filterError(84, { legacyWarnings: true });
  assert.strictEqual(legacy84.code, 85);
  assert.strictEqual(legacy84.isWarning, true);
  const legacy85 = S.filterError(85, { legacyWarnings: true });
  assert.strictEqual(legacy85.code, 86);
  assert.strictEqual(legacy85.isError, true);
  assert.strictEqual(legacy85.dirtyWaterFull, true);
  // r2449a: legacy + ignore 84
  assert.strictEqual(S.filterError(84, { legacyWarnings: true, ignoredWarnings: [84] }).code, 0);
  // groupings
  assert.strictEqual(S.filterError(92).stuck, true);
  assert.strictEqual(S.filterError(101).binFull, true);
  assert.strictEqual(S.filterError(107).cleanWaterEmpty, true);
  assert.match(S.filterError(9999).text, /Unknown error \(9999\)/);
  assert.strictEqual(S.filterError(null).code, 0);
});

test('alarms are derived from errors and station statuses', () => {
  const none = S.filterError(0);
  assert.deepStrictEqual(S.deriveAlarms(none, {}), { alarm_problem: false, alarm_stuck: false, alarm_bin_full: false });
  const a = S.deriveAlarms(S.filterError(106), { cleanWaterTank: 0, dirtyWaterTank: 0, detergentStatus: 2 });
  assert.strictEqual(a.alarm_problem, true);
  assert.strictEqual(a['alarm_generic.dirty_water'], true);
  assert.strictEqual(a.alarm_tank_empty, false);
  assert.strictEqual(a['alarm_generic.detergent'], true);
  assert.strictEqual(S.deriveAlarms(none, { cleanWaterTank: 2 }).alarm_tank_empty, true);
  assert.strictEqual(S.deriveAlarms(none, { cleanWaterTank: 3 }).alarm_tank_empty, false); // checking
  assert.strictEqual(S.deriveAlarms(S.filterError(68), {}).alarm_problem, false); // warning, not a problem
});

test('cleaning mode decoding: lifting swap, self-wash non-lifting, override', () => {
  const lift = { mopPadLifting: true };
  assert.strictEqual(S.decodeCleaningMode(0, lift).mode, 'sweeping_and_mopping');
  assert.strictEqual(S.decodeCleaningMode(2, lift).mode, 'sweeping');
  assert.strictEqual(S.decodeCleaningMode(3, lift).mode, 'mopping_after_sweeping');
  // grouped value: mode byte + wash frequency + water level
  const grouped = S.decodeCleaningMode((2 << 16) | (10 << 8) | 2, lift);
  assert.deepStrictEqual(grouped, { mode: 'sweeping', washFreq: 10, grouped: true });
  // self-wash without lifting: 0 = sweeping & mopping, 1 = mopping
  const sw = { selfWashBase: true };
  assert.strictEqual(S.decodeCleaningMode(0, sw).mode, 'sweeping_and_mopping');
  assert.strictEqual(S.decodeCleaningMode(1, sw).mode, 'mopping');
  // plain robot
  assert.strictEqual(S.decodeCleaningMode(0, {}).mode, 'sweeping');
  // manual override wins
  assert.strictEqual(S.decodeCleaningMode(0, { mopPadLifting: true, swapOverride: 'normal' }).mode, 'sweeping');
  assert.strictEqual(S.decodeCleaningMode(0, { swapOverride: 'swapped' }).mode, 'sweeping_and_mopping');
});

test('cleaning mode encoding mirrors decoding', () => {
  for (const opts of [{ mopPadLifting: true }, {}, { swapOverride: 'swapped' }, { mopPadLifting: true, swapOverride: 'normal' }]) {
    for (const mode of ['sweeping', 'mopping', 'sweeping_and_mopping']) {
      const wire = S.encodeCleaningMode(mode, opts);
      assert.strictEqual(S.decodeCleaningMode(wire, opts).mode, mode, `${mode} ${JSON.stringify(opts)}`);
    }
  }
  assert.strictEqual(S.encodeCleaningMode('sweeping_and_mopping', { selfWashBase: true }), 0);
  assert.throws(() => S.encodeCleaningMode('bogus'));
});

test('idle refinement: paused job, docked, charging, stopped', () => {
  assert.strictEqual(S.deriveHomeyState({ state: 2, taskStatus: 8, status: 1 }), 'stopped'); // paused room clean
  assert.strictEqual(S.deriveHomeyState({ state: 2, taskStatus: 0, status: 0, chargingStatus: 3 }), 'docked');
  assert.strictEqual(S.deriveHomeyState({ state: 2, taskStatus: 0, status: 0, chargingStatus: 1 }), 'charging');
  assert.strictEqual(S.deriveHomeyState({ state: 2, taskStatus: 0, status: 0, chargingStatus: 2, selfWashStatus: 2 }), 'docked'); // drying
  assert.strictEqual(S.deriveHomeyState({ state: 2, taskStatus: 0, status: 0, chargingStatus: 2 }), 'stopped');
});

test('error override away from the dock only', () => {
  assert.strictEqual(S.deriveHomeyState({ state: 1, hasError: true }), 'stopped');
  assert.strictEqual(S.deriveOperationalState({ state: 1, hasError: true }), 'error');
  assert.strictEqual(S.deriveHomeyState({ state: 13, hasError: true, chargingStatus: 3 }), 'charging');
  assert.strictEqual(S.deriveOperationalState({ state: 13, hasError: true, chargingStatus: 3 }), 'charging');
});

test('washing paused (21) is a paused job at the dock, not washing (Tasshack vacuum.py)', () => {
  assert.strictEqual(S.deriveOperationalState({ state: 21 }), 'paused');
  assert.strictEqual(S.deriveHomeyState({ state: 21 }), 'docked');
});
