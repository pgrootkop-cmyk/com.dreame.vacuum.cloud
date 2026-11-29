'use strict';

/**
 * Pure state derivation and error filtering (no Homey dependencies, unit tested).
 */

const C = require('./constants');

/**
 * Normalise a raw STATE (2-1) value. Models without the NEW_STATE capability (or below its
 * firmware threshold) report the old enum for values 19-26 (Tasshack device.py).
 */
function normalizeState(raw, { oldStateEnum = false } = {}) {
  const v = Number(raw);
  if (raw === null || raw === undefined || raw === '' || !Number.isFinite(v)) return null;
  if (oldStateEnum && v > 18 && C.OLD_TO_NEW_STATE[v] !== undefined) return C.OLD_TO_NEW_STATE[v];
  return v;
}

const isKnownState = (state) => state !== null && state !== undefined && C.STATE_TO_HOMEY[state] !== undefined;

/**
 * Homey vacuumcleaner_state from a snapshot. STATE (2-1) is authoritative when known; only when
 * it is unknown/absent do STATUS (4-1) and CHARGING_STATUS (3-2) decide, in both directions.
 * Returns null when nothing is known (keep the previous value).
 * @param {{state?:number|null, status?:number|null, chargingStatus?:number|null}} snap
 */
function deriveHomeyState(snap) {
  if (isKnownState(snap.state)) {
    // A real error while away from the dock: Tasshack's state is ERROR (Homey has no error state)
    if (snap.hasError && isAtDock(snap) !== true) return 'stopped';
    if (snap.state === 2) return refineIdle(snap);
    return C.STATE_TO_HOMEY[snap.state];
  }

  const st = snap.status;
  const ch = snap.chargingStatus;
  if (st === 4 || st === 20) return 'spot_cleaning';
  if (C.ACTIVE_CLEANING_STATUSES.has(st) || [21, 22, 23, 26, 27, 28, 29, 30].includes(st)) return 'cleaning';
  if (st === C.STATUS.RETURNING) return 'docked';
  if (st === C.STATUS.CHARGING || ch === 1 || ch === 3) return 'charging';
  if (st === C.STATUS.PAUSED || st === C.STATUS.ERROR || st === 13) return 'stopped';
  if (st === 0 || st === 14 || st === 17) return ch === 2 ? 'stopped' : 'docked';
  return null;
}

/**
 * IDLE (2) refinement (Tasshack device.py:8415-8434): idle with a started task is paused; idle in
 * the dock is charging (3-2 = 1) or docked; otherwise stopped.
 */
function refineIdle(snap) {
  const st = snap.status;
  const task = snap.taskStatus;
  const started = (task !== null && task !== undefined && task !== 0 && task !== 11)
    || [2, 4, 18, 19, 20, 21, 22, 23, 25].includes(st);
  if (started) return 'stopped';
  const sw = snap.selfWashStatus;
  const ch = snap.chargingStatus;
  const docked = (ch === 1 || ch === 3 || sw === 1 || sw === 2 || sw === 4 || sw === 5) && st !== C.STATUS.RETURNING;
  if (docked) return ch === 1 ? 'charging' : 'docked';
  return 'stopped';
}

/** Operational state id (flow-card ids). null = unknown (keep the previous one, fire nothing). */
function deriveOperationalState(snap) {
  if (snap.hasError && isAtDock(snap) !== true && (isKnownState(snap.state) || snap.status !== null)) return 'error';
  if (isKnownState(snap.state) && C.STATE_TO_OPERATIONAL[snap.state]) return C.STATE_TO_OPERATIONAL[snap.state];
  const st = snap.status;
  if (st === 4 || st === 20) return 'spot_cleaning';
  if (st === C.STATUS.SHORTCUT) return 'shortcut';
  if (C.ACTIVE_CLEANING_STATUSES.has(st)) return 'sweeping';
  if (st === C.STATUS.RETURNING) return 'returning';
  if (st === C.STATUS.CHARGING || snap.chargingStatus === 1) return 'charging';
  if (st === C.STATUS.PAUSED) return 'paused';
  if (st === C.STATUS.ERROR) return 'error';
  if (st === 21) return 'fast_mapping';
  if (st === 13) return 'remote_control';
  if (st === 0 || st === 14 || st === 17) return 'idle';
  return null;
}

/** True when the robot is physically at the dock. null = unknown. */
function isAtDock(snap) {
  if (snap.chargingStatus === 1 || snap.chargingStatus === 3) return true;
  if (isKnownState(snap.state)) return C.AT_DOCK_STATES.has(snap.state);
  if (snap.status === C.STATUS.CHARGING) return true;
  if (snap.status !== null && snap.status !== undefined) return false;
  return null;
}

/** True when the robot is driving back to the dock (Homey shows these as "docked"). */
function isReturning(snap) {
  if (isKnownState(snap.state)) return C.RETURNING_STATES.has(snap.state);
  return snap.status === C.STATUS.RETURNING || snap.chargingStatus === 5;
}

/** First non-zero code of the FAULTS (4-18) list, or null. */
function firstFault(faults) {
  if (faults === null || faults === undefined || faults === '') return null;
  const list = Array.isArray(faults) ? faults : String(faults).split(',');
  for (const item of list) {
    const n = parseInt(item, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Apply Tasshack's error rules (device.py error property / _faults_changed):
 *  - FAULTS (4-18) first element wins over ERROR (2-2)
 *  - IGNORED_WARNINGS (per model, e.g. 84) are dropped
 *  - LEGACY_WARNINGS models: raw 84 -> 85 (check mop install), 85 -> 86 (dirty water full)
 *  - hidden: 0, 84, 122; 20 while charging; 68 on self-wash-base robots
 * @returns {{code:number, deviceCode:number, text:string|null, isWarning:boolean, isError:boolean,
 *            stuck:boolean, binFull:boolean, dirtyWaterFull:boolean, cleanWaterEmpty:boolean}}
 */
function filterError(rawError, {
  faults = null, ignoredWarnings = [], legacyWarnings = false, selfWashBase = false, charging = false,
} = {}) {
  const none = {
    code: 0, deviceCode: 0, text: null, isWarning: false, isError: false, stuck: false, binFull: false, dirtyWaterFull: false, cleanWaterEmpty: false,
  };
  const fault = firstFault(faults);
  const raw = fault !== null ? fault : Number(rawError);
  if (!Number.isFinite(raw) || raw <= 0) return none;
  if (ignoredWarnings.includes(raw)) return { ...none, deviceCode: raw };

  let code = raw;
  if (legacyWarnings) {
    if (raw === 84) code = 85;
    else if (raw === 85) code = 86;
  }
  if (code === 84 || code === 122) return { ...none, deviceCode: raw };
  if (code === 20 && charging) return { ...none, deviceCode: raw };
  if (code === 68 && selfWashBase) return { ...none, deviceCode: raw };

  const isWarning = C.WARNING_CODES.has(code);
  return {
    code,
    deviceCode: raw,
    text: C.ERROR_CODES[code] || `Unknown error (${code})`,
    isWarning,
    isError: !isWarning,
    stuck: C.STUCK_ERROR_CODES.has(code),
    binFull: C.BIN_FULL_ERROR_CODES.has(code),
    dirtyWaterFull: C.DIRTY_WATER_FULL_CODES.has(code),
    cleanWaterEmpty: C.CLEAN_WATER_EMPTY_CODES.has(code),
  };
}

/**
 * Alarm capability values from the filtered error and station statuses. A value is only
 * included when there is information for it (undefined = leave the capability alone).
 */
function deriveAlarms(err, {
  cleanWaterTank, dirtyWaterTank, detergentStatus, lowWaterWarning,
} = {}) {
  const alarms = {
    alarm_problem: err.isError,
    alarm_stuck: err.stuck,
    alarm_bin_full: err.binFull,
  };
  const tankEmpty = err.cleanWaterEmpty || cleanWaterTank === 2 || (lowWaterWarning >= 2 && lowWaterWarning <= 5);
  if (tankEmpty || cleanWaterTank !== undefined || lowWaterWarning !== undefined) alarms.alarm_tank_empty = !!tankEmpty;
  const dirtyFull = err.dirtyWaterFull || dirtyWaterTank === 1;
  if (dirtyFull || dirtyWaterTank !== undefined) alarms['alarm_generic.dirty_water'] = !!dirtyFull;
  if (detergentStatus !== undefined) alarms['alarm_generic.detergent'] = detergentStatus === 2;
  return alarms;
}

/**
 * Cleaning mode from the 4-23 value (grouped on self-wash bases: mode | washFreq<<8 | water<<16).
 * Lifting models swap wire 0 and 2; self-wash models without lifting report Sweeping &
 * Mopping as 0 (Tasshack device.py:1049-1101). `swapOverride` is the per-device setting
 * ('auto' | 'normal' | 'swapped').
 * @returns {{ mode: string|null, washFreq: number|null, grouped: boolean }}
 */
function decodeCleaningMode(value, { mopPadLifting = false, selfWashBase = false, swapOverride = 'auto' } = {}) {
  const v = Number(value);
  if (!Number.isFinite(v)) return { mode: null, washFreq: null, grouped: false };
  const grouped = v > 255;
  const raw = grouped ? (v & (mopPadLifting ? 0x03 : 0x01)) : v;
  const washFreq = grouped ? (v >> 8) & 0xFF : null;
  const swap = swapOverride === 'swapped' || (swapOverride === 'auto' && mopPadLifting);

  let mode;
  if (swap && (raw === 0 || raw === 2)) {
    mode = raw === 0 ? 'sweeping_and_mopping' : 'sweeping';
  } else if (!swap && swapOverride === 'auto' && selfWashBase && !mopPadLifting) {
    mode = raw === 0 ? 'sweeping_and_mopping' : raw === 1 ? 'mopping' : null;
  } else {
    mode = C.invert(C.CLEANING_MODE_MAP)[raw] || null;
  }
  return { mode, washFreq, grouped };
}

/** Wire value for a cleaning mode (inverse of decodeCleaningMode, without the grouped bytes). */
function encodeCleaningMode(mode, { mopPadLifting = false, selfWashBase = false, swapOverride = 'auto' } = {}) {
  const base = C.CLEANING_MODE_MAP[mode];
  if (base === undefined) throw new Error(`Unknown cleaning mode: ${mode}`);
  const swap = swapOverride === 'swapped' || (swapOverride === 'auto' && mopPadLifting);
  if (swap && (base === 0 || base === 2)) return base === 0 ? 2 : 0;
  if (!swap && swapOverride === 'auto' && selfWashBase && !mopPadLifting && mode === 'sweeping_and_mopping') return 0;
  return base;
}

module.exports = {
  normalizeState,
  isKnownState,
  deriveHomeyState,
  refineIdle,
  deriveOperationalState,
  isAtDock,
  isReturning,
  firstFault,
  filterError,
  deriveAlarms,
  decodeCleaningMode,
  encodeCleaningMode,
};
