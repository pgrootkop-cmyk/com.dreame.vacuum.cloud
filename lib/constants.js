'use strict';

/**
 * Dreame MIoT protocol constants, aligned with Tasshack/dreame-vacuum v2.0.3
 * (types.py property/action mappings and enums). See docs/upgrade-2026-11/04 and 08.
 */

// ── Properties (siid/piid) ──────────────────────────────────────────────────
const PROP = {
  STATE: { siid: 2, piid: 1 },
  ERROR: { siid: 2, piid: 2 },

  BATTERY: { siid: 3, piid: 1 },
  CHARGING_STATUS: { siid: 3, piid: 2 },
  OFF_PEAK_CHARGING: { siid: 3, piid: 3 }, // JSON {"enable":bool,"startTime":"HH:MM","endTime":"HH:MM"}

  STATUS: { siid: 4, piid: 1 },
  CLEANING_TIME: { siid: 4, piid: 2 },
  CLEANED_AREA: { siid: 4, piid: 3 },
  SUCTION_LEVEL: { siid: 4, piid: 4 },
  WATER_VOLUME: { siid: 4, piid: 5 },
  WATER_TANK: { siid: 4, piid: 6 },
  TASK_STATUS: { siid: 4, piid: 7 },
  RESUME_CLEANING: { siid: 4, piid: 11 },
  CARPET_BOOST: { siid: 4, piid: 12 },
  FAULTS: { siid: 4, piid: 18 },
  CUSTOMIZED_CLEANING: { siid: 4, piid: 26 },
  CLEANING_MODE: { siid: 4, piid: 23 },
  SELF_WASH_BASE_STATUS: { siid: 4, piid: 25 },
  CHILD_LOCK: { siid: 4, piid: 27 },
  CARPET_SENSITIVITY: { siid: 4, piid: 28 },
  TIGHT_MOPPING: { siid: 4, piid: 29 },
  CARPET_RECOGNITION: { siid: 4, piid: 33 },
  SELF_CLEAN: { siid: 4, piid: 34 }, // auto-wash setting (NOT a trigger)
  CARPET_CLEANING: { siid: 4, piid: 36 },
  DRYING_TIME: { siid: 4, piid: 40 },
  LOW_WATER_WARNING: { siid: 4, piid: 41 },
  AUTO_MOUNT_MOP: { siid: 4, piid: 45 },
  MOP_WASH_LEVEL: { siid: 4, piid: 46 },
  SHORTCUTS: { siid: 4, piid: 48 },
  AUTO_SWITCH_SETTINGS: { siid: 4, piid: 50 },
  AUTO_WATER_REFILLING: { siid: 4, piid: 51 },
  MOP_IN_STATION: { siid: 4, piid: 52 },
  MOP_PAD_INSTALLED: { siid: 4, piid: 53 },
  TASK_TYPE: { siid: 4, piid: 58 },
  DRAINAGE_STATUS: { siid: 4, piid: 60 },
  DOCK_CLEANING_STATUS: { siid: 4, piid: 61 },
  CLEANING_PROGRESS: { siid: 4, piid: 63 },
  DRYING_PROGRESS: { siid: 4, piid: 64 },
  ONBOARD_WETNESS_LEVEL: { siid: 4, piid: 105 },

  DND: { siid: 5, piid: 1 },
  DND_TASK: { siid: 5, piid: 4 }, // JSON list; used instead of 5-1 when present

  MAP_DATA: { siid: 6, piid: 1 },
  FRAME_INFO: { siid: 6, piid: 2 },
  OBJECT_NAME: { siid: 6, piid: 3 },
  MAP_EXTEND_DATA: { siid: 6, piid: 4 }, // floor switch / map edits (piid 3 would start a mapping run)
  MULTI_FLOOR_MAP: { siid: 6, piid: 7 },
  MAP_LIST: { siid: 6, piid: 8 },

  VOLUME: { siid: 7, piid: 1 },

  FIRST_CLEANING_DATE: { siid: 12, piid: 1 },
  TOTAL_CLEANED_AREA: { siid: 12, piid: 4 },

  MAP_SAVING: { siid: 13, piid: 1 }, // only robots without lidar report it (Tasshack lidar_navigation)

  KEEP_ALIVE: { siid: 14, piid: 4 },

  AUTO_DUST_COLLECTING: { siid: 15, piid: 1 }, // auto-empty mode on AUTO_EMPTY_MODE models
  AUTO_EMPTY_FREQUENCY: { siid: 15, piid: 2 }, // 1/2/3 cleanings, models without AUTO_EMPTY_MODE
  DUST_COLLECTION: { siid: 15, piid: 3 },
  AUTO_EMPTY_STATUS: { siid: 15, piid: 5 },

  CLEAN_WATER_TANK_STATUS: { siid: 27, piid: 1 },
  DIRTY_WATER_TANK_STATUS: { siid: 27, piid: 2 },
  DUST_BAG_STATUS: { siid: 27, piid: 3 },
  DETERGENT_STATUS: { siid: 27, piid: 4 },
  HOT_WATER_STATUS: { siid: 27, piid: 15 },
  WASHBOARD_CLEANING_STATUS: { siid: 27, piid: 27 },

  WETNESS_LEVEL: { siid: 28, piid: 1 },
  CLEANGENIUS_MODE: { siid: 28, piid: 5 },
  WATER_TEMPERATURE: { siid: 28, piid: 8 },
  SMART_MOP_WASHING: { siid: 28, piid: 22 },
  SILENT_DRYING: { siid: 28, piid: 27 },
  MOP_PRESSURE: { siid: 28, piid: 86 },
};

// ── Actions (siid/aiid) ─────────────────────────────────────────────────────
const ACTION = {
  START: { siid: 2, aiid: 1 },
  PAUSE: { siid: 2, aiid: 2 },
  CHARGE: { siid: 3, aiid: 1 },
  START_CUSTOM: { siid: 4, aiid: 1 },
  STOP: { siid: 4, aiid: 2 },
  CLEAR_WARNING: { siid: 4, aiid: 3 },
  START_WASHING: { siid: 4, aiid: 4 },
  REQUEST_MAP: { siid: 6, aiid: 1 },
  UPDATE_MAP_DATA: { siid: 6, aiid: 2 },
  LOCATE: { siid: 7, aiid: 1 },
  PLAY_SOUND: { siid: 7, aiid: 2 },
  START_AUTO_EMPTY: { siid: 15, aiid: 1 },
};

// in-parameter piid used by START_CUSTOM / START_WASHING / CLEAR_WARNING payloads
const CLEANING_PROPERTIES_PIID = 10;

// START_WASHING (4-4) payload values ("<op>,<on>"), Tasshack device.py
const STATION_OP = {
  RESUME_WASH: '1,1',
  PAUSE_WASH: '1,0',
  WASH: '2,1',
  DRY: '3,1',
  STOP_DRY: '3,0',
  CLEAN_WASHBOARD: '5,1',
  DRAIN: '7,1',
  RESUME_RETURN_TO_EMPTY: '8,1', // return_to_base on firmware > 1037 (device.py:4721-4728)
};

// START_CUSTOM (4-1) piid 1 status values
const CUSTOM_TASK = {
  SEGMENT: 18,
  ZONE: 19,
  SPOT: 20,
  CRUISE_POINT: 23,
  SHORTCUT: 25,
};

// ── State (2-1) ─────────────────────────────────────────────────────────────
// Homey vacuumcleaner_state per raw STATE (new enum). Unknown values return undefined.
const STATE_TO_HOMEY = {
  0: 'charging', // raw 0 is reported as CHARGING_COMPLETED (Tasshack device.py)
  1: 'cleaning', 2: 'stopped', 3: 'stopped', 4: 'stopped', 5: 'docked', 6: 'charging', 7: 'cleaning',
  8: 'docked', 9: 'docked', 10: 'docked', 11: 'docked', 12: 'cleaning', 13: 'charging', 14: 'docked',
  15: 'cleaning', // CLEAN_SUMMON (robot drives to clean)
  16: 'docked', 17: 'docked', 18: 'docked',
  19: 'docked', // WATER_CHECK (dock activity)
  20: 'docked', 21: 'docked', 22: 'docked', 23: 'stopped', 24: 'charging', 25: 'cleaning', 26: 'cleaning',
  27: 'spot_cleaning',
  28: 'docked', 29: 'docked', 30: 'docked', 31: 'docked', 32: 'docked', 33: 'docked', 34: 'docked',
  35: 'docked', 36: 'docked', 37: 'cleaning', 38: 'cleaning',
  95: 'stopped', 96: 'cleaning', 97: 'cleaning', 98: 'cleaning', 99: 'stopped',
  101: 'cleaning', 102: 'stopped',
  103: 'docked', 104: 'docked', // SANITIZING (station activity after a run)
  105: 'docked', 106: 'docked', 107: 'cleaning', 108: 'stopped',
  109: 'cleaning', 113: 'cleaning', 114: 'cleaning', 115: 'stopped',
  116: 'docked', 117: 'docked', // (UN)INSTALLING_MOP
  118: 'charging', // INTELLIGENT_RECHARGING (mid-task recharge)
  120: 'cleaning',
  121: 'docked', // ENTERING_DOCK
  122: 'cleaning', // LEAVING_DOCK
  140: 'cleaning', 141: 'cleaning', 142: 'cleaning', 143: 'cleaning',
  144: 'cleaning', 145: 'cleaning', 146: 'cleaning', 147: 'cleaning',
};

// Raw STATE values that are not a cleaning job although Homey shows some of them as cleaning:
// remote control, person following, pet finding, monitoring, remote pickup, arranging items and
// pet guarding (and their paused variants). They never start a cleaning session.
const NON_CLEANING_STATES = new Set([23, 26, 95, 96, 98, 99, 109, 113, 114, 115]);

// Raw STATE values that mean "driving back" (shown as docked in Homey, but not at the dock yet)
const RETURNING_STATES = new Set([5, 10, 17, 18, 28, 31]);
// Raw STATE values that mean the robot is physically at the dock
const AT_DOCK_STATES = new Set([0, 6, 8, 9, 13, 14, 16, 19, 20, 21, 22, 24, 29, 30, 32, 33, 34, 35, 36, 103, 104, 105, 106, 116, 117, 118, 121]);

// Old STATE enum (models without NEW_STATE): values 19-26 translate to the new enum
const OLD_TO_NEW_STATE = {
  19: 23, 20: 20, 21: 98, 22: 99, 23: 21, 24: 22, 25: 19, 26: 24,
};

// Operational state id per raw STATE (ids are used by existing flow cards; never rename)
const STATE_TO_OPERATIONAL = {
  0: 'charging', 1: 'sweeping', 2: 'idle', 3: 'paused', 4: 'error', 5: 'returning', 6: 'charging',
  7: 'mopping', 8: 'drying', 9: 'washing', 10: 'returning', 11: 'fast_mapping', 12: 'sweeping_and_mopping',
  13: 'charging', 14: 'idle', 15: 'sweeping', 16: 'idle', 17: 'returning', 18: 'returning',
  19: 'washing', 20: 'washing', 21: 'paused', 22: 'auto_emptying', 23: 'remote_control', 24: 'charging',
  25: 'sweeping', 26: 'sweeping', 27: 'spot_cleaning', 28: 'returning', 29: 'idle', 30: 'washing',
  31: 'returning', 32: 'draining', 33: 'draining', 34: 'auto_emptying', 35: 'drying', 36: 'drying',
  37: 'sweeping', 38: 'sweeping',
  95: 'paused', 96: 'monitoring', 97: 'shortcut', 98: 'monitoring', 99: 'paused',
  101: 'sweeping', 102: 'paused', 103: 'sanitizing', 104: 'sanitizing', 105: 'idle', 106: 'idle',
  107: 'sweeping', 108: 'paused',
  109: 'remote_control', 113: 'remote_control', 114: 'monitoring', 115: 'paused',
  116: 'idle', 117: 'idle', 118: 'charging', 120: 'sweeping', 121: 'returning', 122: 'sweeping',
  140: 'sweeping', 141: 'sweeping', 142: 'sweeping', 143: 'sweeping',
  144: 'sweeping', 145: 'sweeping', 146: 'sweeping', 147: 'sweeping',
};

const OPERATIONAL_STATE_LABELS = {
  sweeping: 'Sweeping', idle: 'Idle', paused: 'Paused', error: 'Error',
  returning: 'Returning', charging: 'Charging', mopping: 'Mopping',
  drying: 'Drying', washing: 'Washing', sweeping_and_mopping: 'Sweeping & Mopping',
  auto_emptying: 'Emptying dust bin', fast_mapping: 'Fast mapping',
  spot_cleaning: 'Spot cleaning', shortcut: 'Shortcut', monitoring: 'Monitoring',
  sanitizing: 'Sanitizing', remote_control: 'Remote control', draining: 'Draining',
};

// ── Status (4-1) and task status (4-7) ─────────────────────────────────────
const STATUS_LABELS = {
  0: 'Idle', 1: 'Paused', 2: 'Cleaning', 3: 'Returning to dock', 4: 'Spot cleaning',
  5: 'Follow wall cleaning', 6: 'Charging', 7: 'OTA', 8: 'FCT', 9: 'WiFi set', 10: 'Power off', 11: 'Factory',
  12: 'Error', 13: 'Remote control', 14: 'Sleeping', 15: 'Self test', 16: 'Factory test',
  17: 'Standby', 18: 'Room cleaning', 19: 'Zone cleaning', 20: 'Spot cleaning', 21: 'Fast mapping',
  22: 'Cruising on path', 23: 'Cruising to a point', 24: 'Summon to clean', 25: 'Shortcut', 26: 'Person follow',
  27: 'Pet guarding', 28: 'Auto arrangement', 29: 'Smart arrangement', 30: 'Zoned arrangement', 1501: 'Water checking',
};
const ACTIVE_CLEANING_STATUSES = new Set([2, 4, 5, 18, 19, 20, 24, 25]);
// STATUS values of activities that are not a cleaning job: remote control, fast mapping,
// cruising (path / point), person follow, pet guarding and the item-arrangement statuses
const NON_CLEANING_STATUSES = new Set([13, 21, 22, 23, 26, 27, 28, 29, 30]);
const STATUS = {
  IDLE: 0, PAUSED: 1, CLEANING: 2, RETURNING: 3, PARTIAL_CLEANING: 4, CHARGING: 6, ERROR: 12,
  SLEEPING: 14, STANDBY: 17, SEGMENT_CLEANING: 18, ZONE_CLEANING: 19, SPOT_CLEANING: 20,
  FAST_MAPPING: 21, CRUISING_PATH: 22, CRUISING_POINT: 23, SUMMON_CLEAN: 24, SHORTCUT: 25,
};

const TASK_STATUS_LABELS = {
  0: 'Completed', 1: 'Cleaning', 2: 'Zone cleaning', 3: 'Room cleaning', 4: 'Spot cleaning', 5: 'Fast mapping',
  6: 'Cleaning paused', 7: 'Zone cleaning paused', 8: 'Room cleaning paused', 9: 'Spot cleaning paused',
  10: 'Map cleaning paused', 11: 'Docking paused', 12: 'Mopping paused', 13: 'Room mopping paused',
  14: 'Zone mopping paused', 15: 'Mopping paused', 16: 'Docking paused', 17: 'Docking paused', 18: 'Docking paused',
  20: 'Cruising on path', 21: 'Cruising on path paused', 22: 'Cruising to a point', 23: 'Cruising to a point paused',
  24: 'Summon to clean paused', 25: 'Returning to install mop', 26: 'Returning to remove mop', 27: 'Station cleaning',
  30: 'Pet finding', 31: 'Auto cleaning washing paused', 32: 'Area cleaning washing paused',
  33: 'Custom cleaning washing paused', 34: 'Picking up item', 35: 'Picking up item paused', 36: 'Picking up item success',
  37: 'Remote pickup initializing', 38: 'Remote pickup identifying', 39: 'Manual remote pickup',
  40: 'Automatic remote pickup', 41: 'Remote pickup in progress', 42: 'Remote pickup paused', 43: 'Placing item',
  44: 'Placing item paused',
};
// Task statuses that are NOT a cleaning job (do not arm "cleaning finished")
const NON_CLEANING_TASKS = new Set([5, 20, 21, 22, 23, 25, 26, 27, 30, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44]);
// Paused task statuses (a paused job can be resumed); Tasshack paused, device.py:9582-9604
const PAUSED_TASKS = new Set([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 23, 24, 31, 32, 33, 35, 42, 44]);
// Segment (room) job, running or paused: Tasshack segment_cleaning, device.py:9283-9294
const SEGMENT_TASKS = new Set([3, 8, 13, 17]);
// Return to the dock paused: Tasshack returning_paused, device.py:9522-9533
const DOCKING_PAUSED_TASKS = new Set([11, 16, 17, 18]);
// Washing paused in the middle of a job: start_washing sends "2,1" (device.py:5425-5429)
const WASHING_PAUSED_TASKS = new Set([31, 32, 33]);

// ── Errors (2-2 / FAULTS 4-18) ──────────────────────────────────────────────
const ERROR_CODES = {
  0: 'No error',
  1: 'Wheels are suspended', 2: 'Cliff sensor error', 3: 'Collision sensor is stuck', 4: 'Robot is tilted',
  5: 'Collision sensor is stuck', 6: 'Wheels are suspended', 7: 'Optical flow sensor error',
  8: 'Dust bin not installed', 9: 'Water tank not installed', 10: 'Water tank is empty',
  11: 'The filter is not dry or blocked', 12: 'The main brush is wrapped', 13: 'The side brush is wrapped',
  14: 'The filter is not dry or blocked',
  15: 'The robot is stuck, or its left wheel may be blocked by foreign objects',
  16: 'The robot is stuck, or its right wheel may be blocked by foreign objects',
  17: 'The robot is stuck, or cannot turn', 18: 'The robot is stuck, or cannot go forward',
  19: 'Cannot find the base', 20: 'Low battery', 21: 'Charging error', 22: 'Battery level error',
  23: 'Internal error', 24: 'Visual positioning sensor error', 25: 'Move sensor error',
  26: 'Optical sensor error', 27: 'Infrared shielding error', 28: 'The charging dock is not powered on',
  29: 'Battery error', 30: 'Fan speed sensor error', 31: 'Left wheel may be blocked by foreign objects',
  32: 'Right wheel may be blocked by foreign objects', 33: 'Accelerometer error', 34: 'Gyro error',
  35: 'Gyro error', 36: 'Left magnet sensor error', 37: 'Right magnet sensor error', 38: 'Flow sensor error',
  39: 'Infrared error', 40: 'Camera error', 41: 'Strong magnetic field detected', 42: 'Water pump error',
  43: 'RTC error', 44: 'Internal error', 45: 'Internal error', 46: 'Internal error',
  47: 'Cleaning route is blocked, returning to the dock', 48: 'Laser distance sensor error',
  49: 'Laser distance sensor bumper error', 50: 'Water pump error', 51: 'The filter is not dry or blocked',
  54: 'Edge sensor error', 55: 'Please start the robot in a non-carpet area', 56: 'The 3D obstacle avoidance sensor is malfunctioning',
  57: 'Edge sensor error', 58: 'The ultrasonic sensor is malfunctioning', 59: 'No-go zone or virtual wall detected',
  61: 'Cleaning route is blocked', 62: 'Cleaning route is blocked', 63: 'Cleaning route is blocked, returning to the dock',
  64: 'Cleaning route is blocked, returning to the dock', 65: 'The robot is in a restricted area',
  66: 'The robot is in a restricted area', 67: 'The robot is in a restricted area',
  68: 'Mopping completed. Please remove and clean the mop', 69: 'The mop pad came off during cleaning',
  70: 'The mop pad came off during cleaning', 71: 'The mop pad has stopped rotating', 72: 'The mop pad has stopped rotating',
  74: 'Mop pad installation failed', 75: 'Low battery. The robot will shut down soon',
  76: 'The used water tank of the robot is not installed', 78: 'Hidden area. Move the robot to another area and retry',
  79: 'Failed to lift the LDS module', 80: 'The LDS cannot be raised here for positioning',
  81: 'The LDS cannot be raised here for positioning', 82: 'Slippery floor. Please try again later',
  84: 'Unknown error', 85: 'Please check if the mop is installed properly',
  86: 'Abnormal water level in the robot\'s used water tank', 88: 'Please check if the retractable legs are tangled',
  89: 'Internal error. Try to restart the robot', 90: 'The LDS cannot be raised here for positioning',
  91: 'Robot stuck among the tables and chairs', 92: 'Robot stuck in a narrow passage',
  93: 'Robot stuck at a step or threshold', 94: 'Robot stuck in a low-clearance area',
  95: 'Robot detected easy-to-fall ramps on the path', 96: 'Robot detected obstacles on the path',
  97: 'Robot detected people or pets on the path', 98: 'Robot is stuck due to slipping', 99: 'Robot slips on the carpet',
  101: 'The dust bag is full, or the air duct is blocked',
  102: 'The cover of the auto-empty base is not closed, or the dust bag is not installed',
  103: 'The cover of the auto-empty base is not closed, or the dust bag is not installed',
  104: 'The dust bag is full, or the air duct is blocked', 105: 'The clean water tank is not installed',
  106: 'The dirty water tank is full or not installed', 107: 'Low water level in the clean water tank, please refill it',
  108: 'The dirty water tank is full or not installed', 109: 'The dirty water tank is blocked',
  110: 'Dirty water tank pump error', 111: 'The washboard is not installed properly',
  112: 'The water level of the washboard is abnormal, please clean the washboard',
  114: 'The cleaning task is complete, please clean the washboard', 116: 'Check and fill the clean water tank',
  117: 'The base station is not powered on', 118: 'The water level in the used water tank is too high',
  119: 'The water level in the washboard is too high', 120: 'The mop pad is not in the station',
  121: 'The dust bag is full or the vents are blocked', 122: 'Unknown warning',
  123: 'Abnormal water discharge from the clean water tank', 124: 'The washboard stopped working',
  125: 'Abnormal water drainage from the used water tank', 126: 'Mop not detected',
  127: 'Mop holder quantity or placement error in the dock', 128: 'Dock error', 129: 'Failed to wash the dirty mop',
  200: 'Robot slips in the curtain area', 201: 'The edge mop stopped rotating', 202: 'The edge mop detached',
  203: 'Chassis lift malfunction', 207: 'Internal error. Try to restart the robot',
  209: 'Check for debris near the roller mop and mop cover', 210: 'Check for debris near the roller mop and mop cover',
  212: 'The robotic arm stopped', 213: 'Low water level in the robot\'s clean water box',
  214: 'The robot\'s used water box is full', 215: 'Mop not installed', 217: 'Laser distance sensor error',
  218: 'Check for debris near the roller mop and mop cover', 222: 'Fluffing roller error',
  223: 'Check for debris near the roller mop and mop cover', 224: 'Check for debris near the roller mop and mop cover',
  225: 'Check for debris near the roller mop and mop cover', 226: 'Robot blocked by an obstacle',
  227: 'The wastewater outlet filter of the robot is clogged', 228: 'Main wheels error',
  229: 'Internal error. Try to restart the robot', 230: 'Internal error. Try to restart the robot',
  1000: 'Failed to return to the dock',
};
const WARNING_CODES = new Set([9, 10, 20, 47, 51, 56, 68, 70, 71, 72, 75, 82, 85, 107, 114, 117, 121, 122, 123, 129, 213, 214]);
const CLEARABLE_WARNINGS = new Set([20, 68, 70, 75, 82, 84, 114, 117, 121, 123, 213, 214]);
// Groupings are ours (Tasshack has none); by Dreame label (08 E9/E10). 11 is "filter not dry or blocked".
const STUCK_ERROR_CODES = new Set([15, 16, 17, 18, 80, 81, 88, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 200, 226]);
const BIN_FULL_ERROR_CODES = new Set([101, 104, 121]);
const DIRTY_WATER_FULL_CODES = new Set([86, 106, 108, 118, 214]);
const CLEAN_WATER_EMPTY_CODES = new Set([10, 105, 107, 116, 213]);

// ── Value maps (capability enum id <-> device value) ───────────────────────
function invert(map) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k]));
}

const SUCTION_MAP = {
  quiet: 0, standard: 1, strong: 2, turbo: 3,
};
const CLEANING_MODE_MAP = {
  sweeping: 0, mopping: 1, sweeping_and_mopping: 2, mopping_after_sweeping: 3,
};
const WATER_VOLUME_MAP = { low: 1, medium: 2, high: 3 };
const CLEANGENIUS_MAP = { off: 0, routine: 1, deep: 2 };
const CLEANGENIUS_MODE_MAP = { vacuum_and_mop: 2, mop_after_vacuum: 3 };
const CLEANING_ROUTE_MAP = {
  standard: 1, intensive: 2, deep: 3, quick: 4,
};
// Byte 1 of the grouped 4-23 value: 0 = after every room, otherwise the area (m²) between washes
const MOP_WASH_FREQ_MAP = {
  by_room: 0, '5m2': 5, '8m2': 8, '10m2': 10, '15m2': 15, '20m2': 20, '25m2': 25, '30m2': 30, '35m2': 35,
};
const CARPET_SENSITIVITY_MAP = { low: 1, medium: 2, high: 3 };
const CARPET_CLEANING_MAP = {
  not_set: 0, avoidance: 1, adaptation: 2, remove_mop: 3, adaptation_without_route: 4, vacuum_and_mop: 5, ignore: 6, cross: 7,
};
const MOP_WASH_LEVEL_MAP = { water_saving: 0, daily: 1, deep: 2 }; // was 0<->2 swapped before v1.1.0
const WATER_TEMP_MAP = {
  normal: 0, mild: 1, warm: 2, hot: 3, max: 4,
};
const MOP_PRESSURE_MAP = { light: 0, normal: 2 }; // normal was written as 1 before v1.1.0
// Auto-switch "CleanType" (Tasshack DreameVacuumMoppingType): daily 0, accurate 1, deep 2.
// Capability ids are kept for backward compatibility: standard = daily, quick = accurate.
const MOPPING_TYPE_MAP = { standard: 0, quick: 1, deep: 2 };
// Mop humidity written to WETNESS_LEVEL (28-1 / 4-105) on wetness models (Tasshack device.py)
const WETNESS_WRITE = { low: 5, medium: 16, high: 27 };
// ...and on custom-mopping-route models with the custom mopping mode off (device.py:2222-2233)
const WETNESS_ROUTE_WRITE = { low: 100, medium: 200, high: 400 };

// Auto-empty: three model variants (Tasshack select.py / types.py)
const AUTO_EMPTY_V1_MAP = {
  off: 0, standard: 1, high: 2, low: 3,
}; // 15-1 on AUTO_EMPTY_MODE models
const AUTO_EMPTY_V2_MAP = {
  off: 0, standard: 1, intelligent: 2, low: 3, custom: 4, high: 5,
}; // 15-1 on INTELLIGENT_AUTO_EMPTY models
const AUTO_EMPTY_FREQUENCY_MAP = { every_1: 1, every_2: 2, every_3: 3 }; // 15-2 on other models
const AUTO_EMPTY_LEGACY_FREQUENCY = {
  standard: 'every_1', high: 'every_1', low: 'every_2', intelligent: 'every_1',
}; // 1.0.4 flow values on 15-2 models

// Status capabilities (device value -> capability enum id)
const SELF_WASH_STATUS = {
  0: 'idle', 1: 'washing', 2: 'drying', 3: 'returning_to_wash', 4: 'paused', 5: 'clean_add_water',
  6: 'returning_to_drain', 7: 'returning_for_dry_mop',
};
const AUTO_EMPTY_STATUS = {
  0: 'idle', 1: 'active', 2: 'not_performed', 3: 'returning',
};
// 3 = CHECKING, displayed as installed by the Dreame app (no trigger)
const CLEAN_WATER_TANK_STATUS = {
  0: 'installed', 1: 'not_installed', 2: 'low_water', 3: 'installed',
};
const DIRTY_WATER_TANK_STATUS = { 0: 'installed', 1: 'not_installed_or_full' };
const DUST_BAG_STATUS = { 0: 'installed', 1: 'not_installed', 2: 'check' };
const CHARGING_STATUS = {
  1: 'charging', 2: 'not_charging', 3: 'completed', 5: 'returning',
};
const DRAINAGE_STATUS = {
  0: 'idle', 1: 'draining', 2: 'completed', 3: 'failed',
};
const DETERGENT_STATUS = { 0: 'installed', 1: 'disabled', 2: 'low' };
const HOT_WATER_STATUS = { 0: 'disabled', 1: 'enabled' };
const DOCK_CLEANING_STATUS = { 0: 'idle', 1: 'cleaning', 2: 'drying' };
const DUST_COLLECTION = {
  0: 'not_available', 1: 'available', 2: 'overuse', 3: 'never',
};

// ── Consumables ─────────────────────────────────────────────────────────────
// percent / hours properties and the reset action (Tasshack types.py, v2.0.3 piid fixes)
const CONSUMABLES = [
  { key: 'main_brush', name: 'Main brush', percent: { siid: 9, piid: 2 }, hours: { siid: 9, piid: 1 }, reset: { siid: 9, aiid: 1 }, capability: 'dreame_main_brush_left' },
  { key: 'side_brush', name: 'Side brush', percent: { siid: 10, piid: 2 }, hours: { siid: 10, piid: 1 }, reset: { siid: 10, aiid: 1 }, capability: 'dreame_side_brush_left' },
  { key: 'filter', name: 'Filter', percent: { siid: 11, piid: 1 }, hours: { siid: 11, piid: 2 }, reset: { siid: 11, aiid: 1 }, capability: 'dreame_filter_left' },
  { key: 'sensor', name: 'Sensors', percent: { siid: 16, piid: 1 }, hours: { siid: 16, piid: 2 }, reset: { siid: 16, aiid: 1 }, capability: 'dreame_sensor_dirty_left' },
  { key: 'tank_filter', name: 'Water tank filter', percent: { siid: 17, piid: 1 }, hours: { siid: 17, piid: 2 }, reset: { siid: 17, aiid: 1 } },
  { key: 'mop_pad', name: 'Mop pads', percent: { siid: 18, piid: 1 }, hours: { siid: 18, piid: 2 }, reset: { siid: 18, aiid: 1 }, capability: 'dreame_mop_pad_left' },
  { key: 'silver_ion', name: 'Silver ion', percent: { siid: 19, piid: 2 }, hours: { siid: 19, piid: 1 }, reset: { siid: 19, aiid: 1 } },
  { key: 'detergent', name: 'Detergent', percent: { siid: 20, piid: 1 }, hours: { siid: 20, piid: 2 }, reset: { siid: 20, aiid: 1 } },
  { key: 'squeegee', name: 'Squeegee', percent: { siid: 24, piid: 2 }, hours: { siid: 24, piid: 1 }, reset: { siid: 24, aiid: 1 } },
  { key: 'dirty_water_channel', name: 'Dirty water channel', percent: { siid: 25, piid: 2 }, hours: { siid: 25, piid: 1 }, reset: { siid: 25, aiid: 1 } },
  { key: 'onboard_dirty_water_tank', name: 'Onboard dirty water tank', percent: { siid: 26, piid: 2 }, hours: { siid: 26, piid: 1 }, reset: { siid: 26, aiid: 1 } },
  { key: 'deodorizer', name: 'Deodorizer', percent: { siid: 29, piid: 2 }, hours: { siid: 29, piid: 1 }, reset: { siid: 29, aiid: 1 } },
  { key: 'wheel', name: 'Wheels', percent: { siid: 30, piid: 2 }, hours: { siid: 30, piid: 1 }, reset: { siid: 30, aiid: 1 } },
  { key: 'scale_inhibitor', name: 'Scale inhibitor', percent: { siid: 31, piid: 2 }, hours: { siid: 31, piid: 1 }, reset: { siid: 31, aiid: 1 } },
  { key: 'fluffing_roller', name: 'Fluffing roller', percent: { siid: 32, piid: 1 }, hours: { siid: 32, piid: 2 }, reset: { siid: 32, aiid: 1 } },
  { key: 'roller_mop_filter', name: 'Roller mop filter', percent: { siid: 33, piid: 1 }, hours: { siid: 33, piid: 2 }, reset: { siid: 33, aiid: 1 } },
  { key: 'water_outlet_filter', name: 'Water outlet filter', percent: { siid: 35, piid: 2 }, hours: { siid: 35, piid: 1 }, reset: { siid: 35, aiid: 1 } },
  { key: 'washboard', name: 'Washboard', percent: { siid: 37, piid: 2 }, hours: { siid: 37, piid: 1 }, reset: { siid: 37, aiid: 1 } },
];
// Actions without a percentage property
const EXTRA_RESETS = {
  track: { siid: 36, aiid: 1 },
  filter_cleaning: { siid: 38, aiid: 1 },
};

module.exports = {
  PROP,
  ACTION,
  CLEANING_PROPERTIES_PIID,
  STATION_OP,
  CUSTOM_TASK,
  STATE_TO_HOMEY,
  NON_CLEANING_STATES,
  RETURNING_STATES,
  AT_DOCK_STATES,
  OLD_TO_NEW_STATE,
  STATE_TO_OPERATIONAL,
  OPERATIONAL_STATE_LABELS,
  STATUS,
  STATUS_LABELS,
  ACTIVE_CLEANING_STATUSES,
  NON_CLEANING_STATUSES,
  TASK_STATUS_LABELS,
  NON_CLEANING_TASKS,
  PAUSED_TASKS,
  SEGMENT_TASKS,
  DOCKING_PAUSED_TASKS,
  WASHING_PAUSED_TASKS,
  ERROR_CODES,
  WARNING_CODES,
  CLEARABLE_WARNINGS,
  STUCK_ERROR_CODES,
  BIN_FULL_ERROR_CODES,
  DIRTY_WATER_FULL_CODES,
  CLEAN_WATER_EMPTY_CODES,
  invert,
  SUCTION_MAP,
  CLEANING_MODE_MAP,
  WATER_VOLUME_MAP,
  CLEANGENIUS_MAP,
  CLEANGENIUS_MODE_MAP,
  CLEANING_ROUTE_MAP,
  MOP_WASH_FREQ_MAP,
  CARPET_SENSITIVITY_MAP,
  CARPET_CLEANING_MAP,
  MOP_WASH_LEVEL_MAP,
  WATER_TEMP_MAP,
  MOP_PRESSURE_MAP,
  MOPPING_TYPE_MAP,
  WETNESS_WRITE,
  WETNESS_ROUTE_WRITE,
  AUTO_EMPTY_V1_MAP,
  AUTO_EMPTY_V2_MAP,
  AUTO_EMPTY_FREQUENCY_MAP,
  AUTO_EMPTY_LEGACY_FREQUENCY,
  SELF_WASH_STATUS,
  AUTO_EMPTY_STATUS,
  CLEAN_WATER_TANK_STATUS,
  DIRTY_WATER_TANK_STATUS,
  DUST_BAG_STATUS,
  CHARGING_STATUS,
  DRAINAGE_STATUS,
  DETERGENT_STATUS,
  HOT_WATER_STATUS,
  DOCK_CLEANING_STATUS,
  DUST_COLLECTION,
  CONSUMABLES,
  EXTRA_RESETS,
};
