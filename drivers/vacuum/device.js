'use strict';

const Homey = require('homey');
const zlib = require('zlib');
const crypto = require('crypto');

// SIID/PIID property constants
const PROP = {
  STATE:          { siid: 2, piid: 1 },
  ERROR:          { siid: 2, piid: 2 },
  FAULTS:         { siid: 4, piid: 18 },
  BATTERY:        { siid: 3, piid: 1 },
  CLEANING_TIME:  { siid: 4, piid: 2 },
  CLEANED_AREA:   { siid: 4, piid: 3 },
  SUCTION_LEVEL:  { siid: 4, piid: 4 },
  WATER_VOLUME:   { siid: 4, piid: 5 },
  CLEANING_MODE:  { siid: 4, piid: 23 },
  MOPPING_TYPE:   { siid: 2, piid: 8 },

  // Consumables
  MAIN_BRUSH_LEFT:  { siid: 9, piid: 2 },
  SIDE_BRUSH_LEFT:  { siid: 10, piid: 2 },
  FILTER_LEFT:      { siid: 11, piid: 1 },
  SENSOR_DIRTY_LEFT:{ siid: 16, piid: 1 },
  MOP_PAD_LEFT:     { siid: 18, piid: 1 },

  // Dock/Station
  SELF_WASH_BASE:   { siid: 4, piid: 34 },
  SELF_WASH_STATUS: { siid: 4, piid: 25 },
  AUTO_EMPTY_STATUS:{ siid: 15, piid: 5 },
  LOW_WATER_WARNING:{ siid: 4, piid: 41 },
  WATER_TANK:       { siid: 4, piid: 6 },   // Tasshack primary water tank status
  DUST_BAG_STATUS:  { siid: 27, piid: 3 },
  CLEAN_WATER_TANK: { siid: 27, piid: 1 },
  DIRTY_WATER_TANK: { siid: 27, piid: 2 },
  CLEANING_PROGRESS:{ siid: 4, piid: 63 },

  // Toggles
  CARPET_BOOST:     { siid: 4, piid: 12 },
  DND_ENABLED:      { siid: 5, piid: 1 },
  CHILD_LOCK:       { siid: 4, piid: 27 },
  RESUME_CLEANING:  { siid: 4, piid: 11 },
  TIGHT_MOPPING:    { siid: 4, piid: 29 },
  SILENT_DRYING:    { siid: 28, piid: 27 },

  // Auto-switch settings (JSON key-value store for CleanGenius, route, etc.)
  AUTO_SWITCH_SETTINGS: { siid: 4, piid: 50 },
  // CleanGenius mode (vacuum&mop vs vacuum-then-mop)
  CLEANGENIUS_MODE: { siid: 28, piid: 5 },
  // Task type (standard/custom/smart/etc.)
  TASK_TYPE: { siid: 4, piid: 58 },

  // Enum settings
  CARPET_SENSITIVITY:   { siid: 4, piid: 28 },
  CARPET_CLEANING:      { siid: 4, piid: 36 },
  MOP_WASH_LEVEL:       { siid: 4, piid: 46 },
  DRYING_TIME:          { siid: 4, piid: 40 },
  VOLUME:               { siid: 7, piid: 1 },
  WATER_TEMPERATURE:    { siid: 28, piid: 8 },
  AUTO_EMPTY_FREQUENCY: { siid: 15, piid: 2 },
  MOP_PRESSURE:         { siid: 28, piid: 86 },

  // Read-only status
  CHARGING_STATUS:      { siid: 3, piid: 2 },
  DRYING_PROGRESS:      { siid: 4, piid: 64 },
  DRAINAGE_STATUS:      { siid: 4, piid: 60 },
  DETERGENT_STATUS:     { siid: 27, piid: 4 },
  HOT_WATER_STATUS:     { siid: 27, piid: 15 },
  DOCK_CLEANING_STATUS: { siid: 4, piid: 61 },

  // Substatus properties
  STATUS:               { siid: 4, piid: 1 },
  TASK_STATUS:          { siid: 4, piid: 7 },
  MOP_PAD_INSTALLED:    { siid: 4, piid: 53 },
  DUST_COLLECTION:      { siid: 15, piid: 3 },

  // Shortcuts
  QUICK_COMMAND: { siid: 4, piid: 48 },

  // Per-room custom settings from the Dreame app; overrides card mode/suction/water (Tasshack)
  CUSTOMIZED_CLEANING: { siid: 4, piid: 26 },

  // Lifetime stats
  FIRST_CLEANING_DATE: { siid: 12, piid: 1 },
  TOTAL_CLEANED_AREA:  { siid: 12, piid: 4 },

  // Map data - cloud requires object name approach, not direct property read
  MAP_DATA: { siid: 6, piid: 1 },
  MAP_OBJECT_NAME: { siid: 6, piid: 2 },
  MAP_EXTEND_DATA: { siid: 6, piid: 4 },  // Tasshack: MAP_EXTEND_DATA (piid 3 is OBJECT_NAME — sending map commands there triggers a new mapping run)
  MAP_LIST: { siid: 6, piid: 8 },  // Tasshack: MAP_LIST (saved maps metadata)
  MULTI_FLOOR_MAP: { siid: 6, piid: 7 },  // Boolean read-only: device supports multi-floor
};

// SIID/AIID action constants
const ACTION = {
  START:         { siid: 2, aiid: 1 },
  PAUSE:         { siid: 2, aiid: 2 },
  CHARGE:        { siid: 3, aiid: 1 },
  START_CUSTOM:  { siid: 4, aiid: 1 },
  STOP:          { siid: 4, aiid: 2 },
  LOCATE:        { siid: 7, aiid: 1 },
  START_AUTO_EMPTY: { siid: 15, aiid: 1 },
  RESET_MAIN_BRUSH: { siid: 9, aiid: 1 },
  RESET_SIDE_BRUSH: { siid: 10, aiid: 1 },
  RESET_FILTER:     { siid: 11, aiid: 1 },
  RESET_SENSOR:     { siid: 16, aiid: 1 },
  RESET_MOP_PAD:    { siid: 18, aiid: 1 },
  CLEAR_WARNING:    { siid: 4, aiid: 3 },
  START_WASHING:    { siid: 4, aiid: 4 },
  REQUEST_MAP:      { siid: 6, aiid: 1 },
  UPDATE_MAP_DATA:  { siid: 6, aiid: 2 },  // Floor switch + map editing
};

// Dreame state → Homey vacuumcleaner_state mapping
// State mapping aligned with Tasshack DreameVacuumState (new enum, used by X50 Ultra+)
// Values 1-18 are identical in old/new enums; 19+ follow the new enum.
const STATE_MAP = {
  1: 'cleaning',   // SWEEPING
  2: 'stopped',    // IDLE
  3: 'stopped',    // PAUSED
  4: 'stopped',    // ERROR
  5: 'docked',     // RETURNING
  6: 'charging',   // CHARGING
  7: 'cleaning',   // MOPPING
  8: 'docked',     // DRYING
  9: 'docked',     // WASHING (self-clean)
  10: 'docked',    // RETURNING_TO_WASH
  11: 'docked',    // BUILDING_MAP
  12: 'cleaning',  // SWEEPING_AND_MOPPING
  13: 'charging',  // CHARGING_COMPLETED
  14: 'docked',    // UPGRADING
  15: 'docked',    // CLEAN_SUMMON
  16: 'docked',    // STATION_RESET
  17: 'docked',    // RETURNING_INSTALL_MOP
  18: 'docked',    // RETURNING_REMOVE_MOP
  19: 'cleaning',  // WATER_CHECK
  20: 'docked',    // CLEAN_ADD_WATER
  21: 'docked',    // WASHING_PAUSED
  22: 'docked',    // AUTO_EMPTYING
  23: 'stopped',   // REMOTE_CONTROL
  24: 'charging',  // SMART_CHARGING
  25: 'cleaning',  // SECOND_CLEANING
  26: 'cleaning',  // HUMAN_FOLLOWING
  27: 'cleaning',  // SPOT_CLEANING
  28: 'docked',    // RETURNING_AUTO_EMPTY
  29: 'docked',    // WAITING_FOR_TASK
  30: 'docked',    // STATION_CLEANING
  31: 'docked',    // RETURNING_TO_DRAIN
  32: 'docked',    // DRAINING
  33: 'docked',    // AUTO_WATER_DRAINING
  34: 'docked',    // EMPTYING
  35: 'docked',    // DUST_BAG_DRYING
  36: 'docked',    // DUST_BAG_DRYING_PAUSED
  37: 'cleaning',  // HEADING_TO_EXTRA_CLEANING
  38: 'cleaning',  // EXTRA_CLEANING
  // High-value states (X50 Ultra+)
  95: 'stopped',   // FINDING_PET_PAUSED
  96: 'cleaning',  // FINDING_PET
  97: 'cleaning',  // SHORTCUT
  98: 'cleaning',  // MONITORING
  99: 'stopped',   // MONITORING_PAUSED
  101: 'cleaning', // INITIAL_DEEP_CLEANING
  102: 'stopped',  // INITIAL_DEEP_CLEANING_PAUSED
  103: 'cleaning', // SANITIZING
  104: 'cleaning', // SANITIZING_WITH_DRY
  105: 'docked',   // CHANGING_MOP
  106: 'docked',   // CHANGING_MOP_PAUSED
  107: 'cleaning', // FLOOR_MAINTAINING
  108: 'stopped',  // FLOOR_MAINTAINING_PAUSED
};

// Self-wash base status mapping
const SELF_WASH_MAP = {
  0: 'idle', 1: 'washing', 2: 'drying', 3: 'returning_to_wash',
  4: 'paused', 5: 'clean_add_water', 6: 'adding_water', 7: 'returning_to_wash',
};

// Auto empty status mapping
const AUTO_EMPTY_MAP = { 0: 'idle', 1: 'active', 2: 'not_performed' };

// Water tank status mapping
const WATER_TANK_MAP = { 0: 'installed', 1: 'not_installed', 2: 'low_water', 3: 'no_water' };

// Dirty water tank mapping
const DIRTY_WATER_TANK_MAP = { 0: 'installed', 1: 'not_installed_or_full' };

// Dust bag mapping
const DUST_BAG_MAP = { 0: 'installed', 1: 'not_installed', 2: 'full' };

// Suction level mapping: enum id ↔ Dreame value
const SUCTION_MAP = { quiet: 0, standard: 1, strong: 2, turbo: 3 };
const SUCTION_REVERSE = { 0: 'quiet', 1: 'standard', 2: 'strong', 3: 'turbo' };

// Cleaning mode mapping
const CLEANING_MODE_MAP = { sweeping: 0, mopping: 1, sweeping_and_mopping: 2, mopping_after_sweeping: 3 };
const CLEANING_MODE_REVERSE = { 0: 'sweeping', 1: 'mopping', 2: 'sweeping_and_mopping', 3: 'mopping_after_sweeping' };

// Water volume mapping
const WATER_VOLUME_MAP = { low: 1, medium: 2, high: 3 };
const WATER_VOLUME_REVERSE = { 1: 'low', 2: 'medium', 3: 'high' };

// CleanGenius level mapping
const CLEANGENIUS_MAP = { off: 0, routine: 1, deep: 2 };
const CLEANGENIUS_REVERSE = { 0: 'off', 1: 'routine', 2: 'deep' };

// CleanGenius mode mapping (only when CleanGenius is active)
const CLEANGENIUS_MODE_MAP = { vacuum_and_mop: 2, mop_after_vacuum: 3 };
const CLEANGENIUS_MODE_REVERSE = { 2: 'vacuum_and_mop', 3: 'mop_after_vacuum' };

// Cleaning route mapping
const CLEANING_ROUTE_MAP = { standard: 1, intensive: 2, deep: 3, quick: 4 };
const CLEANING_ROUTE_REVERSE = { 1: 'standard', 2: 'intensive', 3: 'deep', 4: 'quick' };

// Mop wash frequency mapping (values = area in m², 0 = by room)
const MOP_WASH_FREQ_MAP = { by_room: 0, '5m2': 5, '10m2': 10, '15m2': 15, '20m2': 20, '25m2': 25 };
const MOP_WASH_FREQ_REVERSE = { 0: 'by_room', 5: '5m2', 10: '10m2', 15: '15m2', 20: '20m2', 25: '25m2' };

// Carpet sensitivity mapping
const CARPET_SENSITIVITY_MAP = { low: 1, medium: 2, high: 3 };
const CARPET_SENSITIVITY_REVERSE = { 1: 'low', 2: 'medium', 3: 'high' };

// Carpet cleaning mode
const CARPET_CLEANING_MAP = { avoidance: 1, adaptation: 2, remove_mop: 3, vacuum_and_mop: 5, ignore: 6 };
const CARPET_CLEANING_REVERSE = { 1: 'avoidance', 2: 'adaptation', 3: 'remove_mop', 5: 'vacuum_and_mop', 6: 'ignore' };

// Mop wash level
const MOP_WASH_LEVEL_MAP = { deep: 0, daily: 1, water_saving: 2 };
const MOP_WASH_LEVEL_REVERSE = { 0: 'deep', 1: 'daily', 2: 'water_saving' };

// Water temperature
const WATER_TEMP_MAP = { normal: 0, mild: 1, warm: 2, hot: 3, max: 4 };
const WATER_TEMP_REVERSE = { 0: 'normal', 1: 'mild', 2: 'warm', 3: 'hot', 4: 'max' };

// Auto empty frequency
const AUTO_EMPTY_FREQ_MAP = { standard: 0, high: 1, low: 2, intelligent: 4 };
const AUTO_EMPTY_FREQ_REVERSE = { 0: 'standard', 1: 'high', 2: 'low', 4: 'intelligent' };

// Mopping type (scrub mode)
const MOPPING_TYPE_MAP = { standard: 0, deep: 1, quick: 2 };
const MOPPING_TYPE_REVERSE = { 0: 'standard', 1: 'deep', 2: 'quick' };

// Mop pressure
const MOP_PRESSURE_MAP = { light: 0, normal: 1 };
const MOP_PRESSURE_REVERSE = { 0: 'light', 1: 'normal' };

// Charging status
const CHARGING_STATUS_MAP = { 1: 'charging', 2: 'not_charging', 3: 'completed', 5: 'returning' };

// Drainage status
const DRAINAGE_STATUS_MAP = { 0: 'idle', 1: 'draining', 2: 'completed', 3: 'failed' };

// Detergent status
const DETERGENT_STATUS_MAP = { 0: 'installed', 1: 'disabled', 2: 'low' };

// Hot water status
const HOT_WATER_STATUS_MAP = { 0: 'disabled', 1: 'enabled' };

// Dock cleaning status
const DOCK_CLEANING_STATUS_MAP = { 0: 'idle', 1: 'cleaning', 2: 'drying' };

// Vacuum substatus (siid:4, piid:1)
const STATUS_REVERSE = {
  0: 'Idle', 1: 'Paused', 2: 'Cleaning', 3: 'Returning', 4: 'Part Cleaning',
  5: 'Follow Wall', 6: 'Charging', 7: 'OTA', 12: 'Error', 13: 'Remote Control',
  14: 'Sleeping', 17: 'Standby', 18: 'Segment Cleaning', 19: 'Zone Cleaning',
  20: 'Spot Cleaning', 21: 'Fast Mapping', 22: 'Cruising Path', 23: 'Cruising Point',
  24: 'Summon Clean', 25: 'Shortcut', 26: 'Person Follow', 1501: 'Water Check',
};

// STATUS values that mean an active cleaning task is running (used to sync
// vacuumcleaner_state when the STATE property is unmapped/stale — GH #51)
const ACTIVE_CLEANING_STATUSES = new Set([2, 4, 18, 19, 20, 24, 25]);

// Task status (siid:4, piid:7)
const TASK_STATUS_REVERSE = {
  0: 'Completed', 1: 'Auto Cleaning', 2: 'Zone Cleaning', 3: 'Segment Cleaning',
  4: 'Spot Cleaning', 5: 'Fast Mapping', 6: 'Auto Cleaning Paused',
  7: 'Zone Cleaning Paused', 8: 'Segment Cleaning Paused', 9: 'Spot Cleaning Paused',
  20: 'Cruising Path', 21: 'Cruising Path Paused', 22: 'Cruising Point',
  25: 'Returning Install Mop', 26: 'Returning Remove Mop', 27: 'Station Cleaning',
};

// Dust collection availability (siid:15, piid:3)
const DUST_COLLECTION_MAP = { 0: 'not_available', 1: 'available', 2: 'overuse', 3: 'never' };

// Prop key to capability mapping for probe-based removal
const PROP_TO_CAPABILITY = {
  '4-27': 'dreame_child_lock',
  '4-11': 'dreame_resume_cleaning',
  '4-29': 'dreame_tight_mopping',
  '28-27': 'dreame_silent_drying',
  '4-28': 'dreame_carpet_sensitivity',
  '4-36': 'dreame_carpet_cleaning',
  '4-46': 'dreame_mop_wash_level',
  '4-40': 'dreame_drying_time',
  '7-1': 'dreame_volume',
  '28-8': 'dreame_water_temperature',
  '15-2': 'dreame_auto_empty_frequency',
  '2-8': 'dreame_mopping_type',
  '28-86': 'dreame_mop_pressure',
  '3-2': 'dreame_charging_status',
  '4-64': 'dreame_drying_progress',
  '4-60': 'dreame_drainage_status',
  '27-4': 'dreame_detergent_status',
  '27-15': 'dreame_hot_water_status',
  '4-61': 'dreame_dock_cleaning_status',
  '12-4': 'dreame_total_cleaned_area',
  '4-1': 'dreame_status',
  '4-7': 'dreame_task_status',
  '4-53': 'dreame_mop_pad_installed',
  '15-3': 'dreame_dust_collection_available',
  '27-2': 'dreame_dirty_water_tank',
  '27-3': 'dreame_dust_bag',
  '18-1': 'dreame_mop_pad_left',
};

// Grouped value encoding for self-wash-base cleaning mode (siid:4, piid:23)
// Devices with mop_pad_lifting use 2-bit mask (values 0-3), others use 1-bit (values 0-1)
function splitGroupedMode(value, mopPadLifting) {
  return {
    mode: mopPadLifting ? (value & 0x03) : (value & 0x01),
    washFreq: (value >> 8) & 0xFF,
    waterLevel: (value >> 16) & 0xFF,
  };
}

function combineGroupedMode(mode, washFreq, waterLevel) {
  return ((waterLevel & 0xFF) << 16) | ((washFreq & 0xFF) << 8) | (mode & 0xFF);
}

// On mop_pad_lifting devices (combo dock), wire values 0 and 2 are swapped:
// Wire 0 = Sweeping & Mopping (enum 2), Wire 2 = Sweeping (enum 0)
// This matches Tasshack device.py lines 965-980 and 1952-1976.
// Some units report the opposite (L20 Ultra, forum #108), so the swap can be
// overridden per device via the "cleaning_mode_swap" setting — see _swapModes().
function swapMopPadLiftingMode(wireValue) {
  if (wireValue === 0) return 2;
  if (wireValue === 2) return 0;
  return wireValue;
}

// Dock status codes reported as error codes but not actual errors
const DOCK_INFO_CODES = new Set([30, 38, 54, 56, 57, 61, 70, 71, 74, 75]);

// Error code descriptions
// Error codes aligned with Tasshack DreameVacuumErrorCode enum (types.py)
const ERROR_CODES = {
  0: 'No error',
  1: 'Drop sensor error',
  2: 'Cliff sensor error',
  3: 'Bumper stuck',
  4: 'Gesture sensor error',
  5: 'Bumper stuck (repeat)',
  6: 'Drop sensor error (repeat)',
  7: 'Optical flow error',
  8: 'Dust bin not installed',
  9: 'Water tank not installed',
  10: 'Water tank empty',
  11: 'Dust bin full',
  12: 'Main brush stuck',
  13: 'Side brush stuck',
  14: 'Fan error',
  15: 'Left wheel motor error',
  16: 'Right wheel motor error',
  17: 'Turn suffocate',
  18: 'Forward suffocate',
  19: 'Charging base not found',
  20: 'Battery low',
  21: 'Charge fault',
  22: 'Battery percentage error',
  23: 'Heart error',
  24: 'Camera blocked',
  25: 'Move error',
  26: 'Optical flow shielding',
  27: 'Infrared shielding',
  28: 'Charge no electric',
  29: 'Battery fault',
  30: 'Fan speed error',
  31: 'Left wheel speed error',
  32: 'Right wheel speed error',
  33: 'Accelerometer error',
  34: 'Gyro error',
  35: 'XV7001 error',
  36: 'Left magnet error',
  37: 'Right magnet error',
  38: 'Optical flow error',
  39: 'Infrared fault',
  40: 'Camera fault',
  41: 'Strong magnet detected',
  42: 'Water pump error',
  43: 'RTC error',
  44: 'Auto key trigger',
  45: 'Internal error',
  46: 'Camera idle',
  47: 'Robot blocked',
  48: 'LDS error',
  49: 'LDS bumper error',
  50: 'Water pump error',
  51: 'Filter blocked',
  54: 'Edge sensor error',
  55: 'Carpet error',
  56: 'Laser error',
  57: 'Edge sensor error',
  58: 'Ultrasonic error',
  59: 'No-go zone',
  61: 'Route error',
  62: 'Route error',
  63: 'Robot blocked',
  64: 'Robot blocked',
  65: 'Restricted area',
  66: 'Restricted area',
  67: 'Restricted area',
  68: 'Remove mop pad',
  69: 'Mop pad removed',
  70: 'Mop pad removed',
  71: 'Mop pad stopped rotating',
  72: 'Mop pad stopped rotating',
  74: 'Mop install failed',
  75: 'Low battery, turning off',
  76: 'Dirty tank not installed',
  78: 'Robot in hidden room',
  79: 'LDS failed to lift',
  80: 'Robot stuck',
  81: 'Robot stuck (repeat)',
  82: 'Slippery floor',
  84: 'Unknown error (84)',
  86: 'Abnormal water level in robot dirty water tank',
  88: 'Retractable legs stuck',
  89: 'Internal error',
  90: 'Robot stuck',
  91: 'Robot stuck on table legs',
  92: 'Robot stuck in narrow passage',
  93: 'Robot stuck on threshold',
  94: 'Robot stuck in low-lying area',
  95: 'Robot stuck on ramp',
  96: 'Robot stuck on obstacle',
  97: 'Robot stuck on pet',
  98: 'Robot stuck on slippery surface',
  99: 'Robot stuck on carpet',
  101: 'Dust bin full',
  102: 'Dust bin open',
  103: 'Dust bin open',
  104: 'Dust bin full',
  105: 'Clean water tank not installed',
  106: 'Dirty water tank full or not installed',
  107: 'Clean water tank low',
  108: 'Dirty water tank error',
  109: 'Dirty water tank blocked',
  110: 'Dirty water tank pump error',
  111: 'Washboard not installed correctly',
  112: 'Abnormal water level in washboard',
  114: 'Cleaning complete; clean the mop washboard',
  116: 'Check and fill the clean water tank',
  117: 'Base station not powered on',
  118: 'Dirty water tank level too high',
  119: 'Washboard water level too high',
  120: 'Mop pad not in station',
  121: 'Dust bag full',
  123: 'Abnormal clean water discharge',
  124: 'Washboard stopped working',
  125: 'Dirty water drainage failed',
  126: 'Mop not detected',
  127: 'Mop holder placement error',
  128: 'Dock error',
  129: 'Failed to wash mop',
  200: 'Robot stuck on curtain',
  201: 'Edge mop stopped rotating',
  202: 'Edge mop detached',
  203: 'Chassis lift malfunction',
  207: 'Internal error',
  209: 'Mop cover error',
  210: 'Roller mop error',
  212: 'Robotic arm stopped',
  213: 'Robot clean water tank low',
  214: 'Robot dirty water tank full',
  215: 'Mop not installed',
  217: 'LDS error',
  218: 'Roller mop error',
  222: 'Fluffing roller error',
  223: 'Mop cover error',
  224: 'Mop cover error',
  225: 'Roller mop error',
  226: 'Robot blocked by obstacle',
  227: 'Robot wastewater outlet filter blocked',
  228: 'Main wheels error',
  229: 'Internal error',
  230: 'Internal error',
  1000: 'Failed to return to charge',
};

// Detailed operational state names (for triggers/conditions) — Dreame STATE (2-1) values
// Operational state mapping aligned with Tasshack DreameVacuumState (new enum)
const OPERATIONAL_STATE_MAP = {
  1: 'sweeping', 2: 'idle', 3: 'paused', 4: 'error', 5: 'returning',
  6: 'charging', 7: 'mopping', 8: 'drying', 9: 'washing', 10: 'returning',
  11: 'fast_mapping', 12: 'sweeping_and_mopping', 13: 'charging', 14: 'idle',
  15: 'idle', 16: 'idle', 17: 'returning', 18: 'returning',
  19: 'sweeping',          // WATER_CHECK
  20: 'washing',           // CLEAN_ADD_WATER
  21: 'washing',           // WASHING_PAUSED
  22: 'auto_emptying',     // AUTO_EMPTYING
  23: 'remote_control',    // REMOTE_CONTROL
  24: 'charging',          // SMART_CHARGING
  25: 'sweeping',          // SECOND_CLEANING
  26: 'sweeping',          // HUMAN_FOLLOWING
  27: 'spot_cleaning',     // SPOT_CLEANING
  28: 'returning',         // RETURNING_AUTO_EMPTY
  29: 'idle',              // WAITING_FOR_TASK
  30: 'washing',           // STATION_CLEANING
  31: 'returning',         // RETURNING_TO_DRAIN
  32: 'draining',          // DRAINING
  33: 'draining',          // AUTO_WATER_DRAINING
  34: 'auto_emptying',     // EMPTYING
  35: 'drying',            // DUST_BAG_DRYING
  36: 'drying',            // DUST_BAG_DRYING_PAUSED
  37: 'sweeping',          // HEADING_TO_EXTRA_CLEANING
  38: 'sweeping',          // EXTRA_CLEANING
  // High-value states (X50 Ultra+)
  95: 'paused',            // FINDING_PET_PAUSED
  96: 'monitoring',        // FINDING_PET
  97: 'shortcut',          // SHORTCUT
  98: 'monitoring',        // MONITORING
  99: 'paused',            // MONITORING_PAUSED
  101: 'sweeping',         // INITIAL_DEEP_CLEANING
  102: 'paused',           // INITIAL_DEEP_CLEANING_PAUSED
  103: 'sanitizing',       // SANITIZING
  104: 'sanitizing',       // SANITIZING_WITH_DRY
  105: 'idle',             // CHANGING_MOP
  106: 'idle',             // CHANGING_MOP_PAUSED
  107: 'sweeping',         // FLOOR_MAINTAINING
  108: 'paused',           // FLOOR_MAINTAINING_PAUSED
};

// Friendly operational state labels for trigger tokens
const OPERATIONAL_STATE_LABELS = {
  sweeping: 'Sweeping', idle: 'Idle', paused: 'Paused', error: 'Error',
  returning: 'Returning', charging: 'Charging', mopping: 'Mopping',
  drying: 'Drying', washing: 'Washing', sweeping_and_mopping: 'Sweeping & Mopping',
  auto_emptying: 'Emptying dust bin', fast_mapping: 'Fast mapping',
  spot_cleaning: 'Spot cleaning', shortcut: 'Shortcut', monitoring: 'Monitoring',
  sanitizing: 'Sanitizing', remote_control: 'Remote control', draining: 'Draining',
};

// Error codes that indicate the robot is stuck/blocked (Tasshack: 80-81, 90-99, 200)
const STUCK_ERROR_CODES = new Set([47, 63, 64, 80, 81, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 200]);
// Error codes that indicate the dust bin is full (Tasshack: 11, 101, 104, 121)
const BIN_FULL_ERROR_CODES = new Set([11, 101, 104, 121]);

const COMMAND_DEBOUNCE_MS = 10000;

// Adaptive polling intervals (ms)
const POLL_FAST = 5000;        // MQTT disconnected (fallback)
const POLL_ACTIVE = 30000;     // MQTT connected + cleaning (backup, cloud cache)
const POLL_IDLE = 60000;       // MQTT connected + idle (safety net)
const MQTT_STALE_MS = 120000;  // If no MQTT message for 2min during cleaning, fall back to fast poll
const MAP_REFRESH_INTERVAL = 600000; // 10min — periodic map refresh via HTTP when MQTT is down
const MQTT_RESTART_DELAY = 1800000;  // 30min — full MQTT restart after giving up
const TOKEN_REFRESH_MARGIN = 100;    // seconds before expiry to proactively refresh (matches ioBroker)

// Segment/room type names from Dreame protocol, localized
const SEGMENT_TYPE_NAMES = {
  en: {
    0: 'Room', 1: 'Living Room', 2: 'Primary Bedroom', 3: 'Study',
    4: 'Kitchen', 5: 'Dining Hall', 6: 'Bathroom', 7: 'Balcony',
    8: 'Corridor', 9: 'Utility Room', 10: 'Closet', 11: 'Meeting Room',
    12: 'Office', 13: 'Fitness Area', 14: 'Recreation Area', 15: 'Secondary Bedroom',
  },
  nl: {
    0: 'Kamer', 1: 'Woonkamer', 2: 'Slaapkamer', 3: 'Studeerkamer',
    4: 'Keuken', 5: 'Eetkamer', 6: 'Badkamer', 7: 'Balkon',
    8: 'Gang', 9: 'Bijkeuken', 10: 'Kast', 11: 'Vergaderruimte',
    12: 'Kantoor', 13: 'Fitnessruimte', 14: 'Recreatieruimte', 15: 'Tweede slaapkamer',
  },
  de: {
    0: 'Raum', 1: 'Wohnzimmer', 2: 'Schlafzimmer', 3: 'Arbeitszimmer',
    4: 'Küche', 5: 'Esszimmer', 6: 'Badezimmer', 7: 'Balkon',
    8: 'Flur', 9: 'Hauswirtschaftsraum', 10: 'Abstellraum', 11: 'Besprechungsraum',
    12: 'Büro', 13: 'Fitnessraum', 14: 'Freizeitraum', 15: 'Zweites Schlafzimmer',
  },
  fr: {
    0: 'Pièce', 1: 'Salon', 2: 'Chambre principale', 3: 'Bureau',
    4: 'Cuisine', 5: 'Salle à manger', 6: 'Salle de bain', 7: 'Balcon',
    8: 'Couloir', 9: 'Buanderie', 10: 'Placard', 11: 'Salle de réunion',
    12: 'Bureau', 13: 'Salle de sport', 14: 'Salle de loisirs', 15: 'Chambre secondaire',
  },
  it: {
    0: 'Stanza', 1: 'Soggiorno', 2: 'Camera da letto principale', 3: 'Studio',
    4: 'Cucina', 5: 'Sala da pranzo', 6: 'Bagno', 7: 'Balcone',
    8: 'Corridoio', 9: 'Lavanderia', 10: 'Ripostiglio', 11: 'Sala riunioni',
    12: 'Ufficio', 13: 'Area fitness', 14: 'Area ricreativa', 15: 'Camera da letto secondaria',
  },
  es: {
    0: 'Habitación', 1: 'Salón', 2: 'Dormitorio principal', 3: 'Estudio',
    4: 'Cocina', 5: 'Comedor', 6: 'Baño', 7: 'Balcón',
    8: 'Pasillo', 9: 'Lavadero', 10: 'Trastero', 11: 'Sala de reuniones',
    12: 'Oficina', 13: 'Gimnasio', 14: 'Sala de ocio', 15: 'Dormitorio secundario',
  },
};

function getSegmentTypeName(type, lang) {
  const names = SEGMENT_TYPE_NAMES[lang] || SEGMENT_TYPE_NAMES.en;
  return names[type] || SEGMENT_TYPE_NAMES.en[type];
}

function getRoomName(room, lang) {
  if (room.customName) return room.customName;
  if (room.type === undefined) return room.name;
  const typeName = getSegmentTypeName(room.type, lang);
  if (room.type !== 0 && typeName) {
    return room.index > 0 ? `${typeName} ${room.index + 1}` : typeName;
  }
  return `${getSegmentTypeName(0, lang)} ${room.id}`;
}

// Map data header size (27 bytes: map_id, frame_id, frame_type, robot/charger pos, grid, width, height, left, top)
const MAP_HEADER_SIZE = 27;

// AES-CBC IV for map decryption, keyed by model suffix (from Tasshack DEVICE_INFO)
const MODEL_MAP_IV = {
  qFKhvoAqRFTPfKN6: ['r2209'],
  OFULk9To37qRdXY3: ['c102cn', 'c102gl', 'd103cn', 'd110ch', 'r2210'],
  dndRQ3z8ACjDdDMo: ['r2211o'],
  NRwnBj5FsNPgBNbT: null, // Default IV for most modern models (r2212+, r2235+, r2253*, r2449*, etc.)
  '4sCv3Q2BtbWVBIB2': ['r2216o'],
  ojxGnogHfVuefVfx: ['r2240'],
  '3F0ji4ufBMaH1ThM': ['r2243', 'r2312', 'r2312a', 'r2328', 'r2380', 'r2380r', 'r2388', 'r2422', 'r2422a', 'r2422b', 'r2422c', 'r2458a', 'r2458h', 'r2459a', 'r2459h', 'r2459k', 'r2459r', 'r2463r', 'r2478r', 'r2478v', 'r2479r', 'r2490', 'r2491', 'r2491a', 'r2491b', 'r2491d', 'r2493', 'r2493a', 'r2497'],
  nf3Zi2Mq8jD5AAOm: ['r2250'],
  FmnfaI2pbem0k75t: ['r2251a', 'r2251o', 'r2257o', 'r2317', 'r2345a', 'r2345h', 'r2363', 'r2363a', 'r2363n', 'r2364', 'r2364a', 'r2382a', 'r2382k', 'r2382r', 'r2383a', 'r2383k', 'r2386', 'r2471', 'r2563b', 'r2563v'],
  wRy05fYLQJMRH6Mj: ['r2254'],
  '8qnS9dqgT3CppGe1': ['p2140', 'p2140a', 'p2140o', 'p2140p', 'p2140q'],
  '6PFiLPYMHLylp7RR': ['p2114a', 'p2114o'],
  RNO4p35b2QKaovHC: ['p2149o'],
};

/**
 * Get the AES-CBC IV for a given vacuum model suffix.
 * Returns the IV string (16 chars) or null if no IV needed.
 */
function getMapIvForModel(model) {
  if (!model) return null;
  const suffix = model.replace('dreame.vacuum.', '');
  // Check specific model lists first
  for (const [iv, models] of Object.entries(MODEL_MAP_IV)) {
    if (models === null) continue; // Skip the default entry
    if (models.includes(suffix)) return iv;
  }
  // Default IV for modern models (r2212+) that use encryption
  return 'NRwnBj5FsNPgBNbT';
}

/**
 * Extract map_id from raw map binary (Int16LE at offset 0 of decompressed data).
 * Returns null on failure.
 */
function extractMapId(raw, aesKey, modelIv) {
  if (!raw || raw === '') return null;
  try {
    let mapStr = String(raw).replace(/_/g, '/').replace(/-/g, '+');
    if (!aesKey && mapStr.includes(',')) {
      const parts = mapStr.split(',');
      mapStr = parts[0];
      aesKey = parts[1];
    }
    let buf = Buffer.from(mapStr, 'base64');
    if (aesKey) {
      try {
        const keyHash = crypto.createHash('sha256').update(aesKey).digest('hex').substring(0, 32);
        const iv = modelIv ? Buffer.from(modelIv, 'utf8') : Buffer.alloc(16, 0);
        const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHash, 'utf8'), iv);
        decipher.setAutoPadding(true);
        buf = Buffer.concat([decipher.update(buf), decipher.final()]);
      } catch { buf = Buffer.from(mapStr, 'base64'); }
    }
    try { buf = zlib.inflateSync(buf); } catch { try { buf = zlib.inflateRawSync(buf); } catch { return null; } }
    if (buf.length < 4) return null;
    return buf.readInt16LE(0);
  } catch { return null; }
}

/**
 * Parse room/segment info from raw MAP_DATA property value.
 * MAP_DATA is base64 (URL-safe), optionally AES-encrypted, zlib-compressed.
 * After the binary image pixels there's a JSON object with seg_inf (segment info).
 */
function extractRoomsFromSegInf(segInf, log, lang) {
  const rooms = [];
  // Parse room info from seg_inf entries

  for (const [idStr, info] of Object.entries(segInf)) {
    const id = parseInt(idStr, 10);
    if (isNaN(id) || id <= 0) continue;

    const type = info.type !== undefined ? info.type : 0;
    const index = info.index !== undefined ? info.index : 0;

    let customName = null;
    if (info.name) {
      try {
        customName = Buffer.from(info.name, 'base64').toString('utf8');
      } catch {
        customName = null;
      }
    }

    const name = getRoomName({ id, customName, type, index }, lang);
    rooms.push({ id, name, customName, type, index });
  }

  rooms.sort((a, b) => a.id - b.id);
  // Rooms parsed successfully
  return rooms;
}

function parseMapRooms(raw, logger, aesKey, modelIv, lang) {
  const log = logger || (() => {});
  if (!raw || raw === '') {
    return [];
  }

  try {
    let mapStr = String(raw);

    // URL-safe base64 → standard base64
    mapStr = mapStr.replace(/_/g, '/').replace(/-/g, '+');

    // Key may be appended after comma (inline MQTT data)
    if (!aesKey && mapStr.includes(',')) {
      const parts = mapStr.split(',');
      mapStr = parts[0];
      aesKey = parts[1];
    }

    let buf = Buffer.from(mapStr, 'base64');
    log(`[MAP] Raw buffer: ${buf.length} bytes, hasKey: ${!!aesKey}`);

    // AES-256-CBC decrypt if key is present
    if (aesKey) {
      try {
        const keyHash = crypto.createHash('sha256').update(aesKey).digest('hex').substring(0, 32);
        // IV from model-specific lookup (16-char string → 16 bytes UTF-8)
        const iv = modelIv ? Buffer.from(modelIv, 'utf8') : Buffer.alloc(16, 0);
        const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHash, 'utf8'), iv);
        decipher.setAutoPadding(true);
        buf = Buffer.concat([decipher.update(buf), decipher.final()]);
        log(`[MAP] AES decrypted: ${buf.length} bytes`);
      } catch (e) {
        log(`[MAP] AES decrypt failed: ${e.message}, trying without`);
        buf = Buffer.from(mapStr, 'base64');
      }
    }

    // Zlib decompress (try zlib format first, then raw deflate)
    try {
      buf = zlib.inflateSync(buf);
    } catch (e1) {
      try {
        buf = zlib.inflateRawSync(buf);
      } catch (e2) {
        log(`[MAP] Inflate failed: ${e1.message}`);
        return [];
      }
    }

    if (buf.length < MAP_HEADER_SIZE) {
      log(`[MAP] Buffer too small: ${buf.length} < ${MAP_HEADER_SIZE}`);
      return [];
    }

    const width = buf.readInt16LE(19);
    const height = buf.readInt16LE(21);
    const imageSize = MAP_HEADER_SIZE + (width * height);
    log(`[MAP] Decoded: ${width}x${height}, buf=${buf.length}, imageSize=${imageSize}`);

    if (buf.length <= imageSize) {
      log(`[MAP] No JSON after pixels (buf=${buf.length} <= imageSize=${imageSize})`);
      return [];
    }

    const jsonStr = buf.slice(imageSize).toString('utf8');
    const dataJson = JSON.parse(jsonStr);
    const jsonKeys = Object.keys(dataJson).join(',');
    log(`[MAP] JSON keys: ${jsonKeys}`);

    const frameMap = !!(dataJson.fsm && dataJson.fsm === 1);
    const savedMapStatus = dataJson.ris !== undefined ? dataJson.ris : -1;
    const frameType = buf.readUInt8(4); // 73=I-frame, 80=P-frame
    const isSavedMap = frameType === 73 && !frameMap && savedMapStatus === -1
      && !dataJson.rpur && !dataJson.iscleanlog;

    // Extract segment IDs from pixel data first (matching Tasshack approach)
    const segmentIds = new Set();
    const pixelData = buf.slice(MAP_HEADER_SIZE, MAP_HEADER_SIZE + (width * height));

    if (frameMap) {
      // Frame map: segment_id = pixel >> 2 (63=wall, 62=floor, 61=unknown)
      for (let i = 0; i < pixelData.length; i++) {
        const pixel = pixelData[i];
        if (pixel > 0) {
          const segId = pixel >> 2;
          if (segId > 0 && segId < 61) segmentIds.add(segId);
        }
      }
    } else if (savedMapStatus !== 1 && savedMapStatus !== 0) {
      // Saved map / normal I-frame: segment_id = pixel & 0x3F, bit 7 = wall
      for (let i = 0; i < pixelData.length; i++) {
        const pixel = pixelData[i];
        if (pixel > 0 && !(pixel >> 7)) {
          const segId = pixel & 0x3F;
          if (segId > 0) segmentIds.add(segId);
        }
      }
    }

    // Build rooms from pixel segments, enriched with seg_inf metadata
    const segInf = dataJson.seg_inf || {};
    const roomMap = new Map(); // id -> room object

    if (segmentIds.size > 0 && segmentIds.size < 61) {
      log(`[MAP] Pixel segments: ${segmentIds.size}, seg_inf entries: ${Object.keys(segInf).length}`);
      for (const id of segmentIds) {
        const info = segInf[String(id)] || {};
        const type = info.type !== undefined ? info.type : 0;
        const index = info.index !== undefined ? info.index : 0;
        let customName = null;
        if (info.name) {
          try { customName = Buffer.from(info.name, 'base64').toString('utf8'); } catch { /* ignore */ }
        }
        const name = getRoomName({ id, customName, type, index }, lang);
        roomMap.set(id, { id, name, customName, type, index });
      }
    } else if (Object.keys(segInf).length > 0) {
      // No pixel segments found — use seg_inf directly
      const rooms = extractRoomsFromSegInf(segInf, log, lang);
      log(`[MAP] seg_inf only: ${Object.keys(segInf).length} entries, ${rooms.length} rooms`);
      for (const r of rooms) roomMap.set(r.id, r);
    }

    // Always check rism (saved map) — it may contain additional rooms not in this frame
    // Tasshack merges saved_map_data.segments into map_data.segments
    if (dataJson.rism) {
      log(`[MAP] Processing rism (${String(dataJson.rism).length} chars)`);
      const savedRooms = parseMapRooms(dataJson.rism, log, aesKey, modelIv, lang);
      log(`[MAP] Saved map (rism) has ${savedRooms.length} rooms`);
      for (const sr of savedRooms) {
        if (roomMap.has(sr.id)) {
          // Enrich existing room with saved map metadata (names, types) if missing
          const existing = roomMap.get(sr.id);
          // Merge metadata from saved map into pixel-discovered room
          if (!existing.customName && sr.customName) existing.customName = sr.customName;
          if (existing.type === 0 && sr.type !== 0) existing.type = sr.type;
          if (existing.index === 0 && sr.index !== 0) existing.index = sr.index;
          // Recalculate name from merged data (saved map has better metadata)
          if (sr.customName) {
            existing.name = sr.customName;
          } else if (sr.type !== 0 || sr.name !== existing.name) {
            existing.name = sr.name;
          }
        } else {
          // Add rooms from saved map that aren't in current frame
          roomMap.set(sr.id, sr);
        }
      }
    }

    if (roomMap.size > 0) {
      const rooms = [...roomMap.values()].sort((a, b) => a.id - b.id);
      log(`[MAP] Total rooms after merge: ${rooms.length}`);
      return rooms;
    }

    return [];
  } catch (e) {
    log(`[MAP] Parse error: ${e.message}`);
    return [];
  }
}

class DreameVacuumDevice extends Homey.Device {

  async onInit() {
    this._did = this.getData().id;
    this._bindDomain = this.getStoreValue('bindDomain') || '';
    this._pollInterval = null;
    this._lastCommandTime = 0;
    this._pollCycle = 0;
    this._forceNextPoll = false;
    this._lastTriggeredError = null;
    this._errorUpdateSequence = 0;
    this._consumableLowNotified = {};
    this._rooms = this.getStoreValue('rooms') || [];
    this._cleaningRoomIds = [];
    this._mqttConnected = false;
    this._lastMqttMessage = 0;
    this._currentPollInterval = POLL_FAST;
    this._mqttListeners = null; // track our own listeners for cleanup
    this._mapRefreshTimer = null;
    this._mqttRetryTimer = null; // track connect retry timer
    this._mqttRestartTimer = null; // track full restart timer
    this._refreshingToken = false; // guard concurrent token refresh
    this._operationalState = 'idle'; // track detailed state for triggers
    this._isStuck = false;           // track stuck status for triggers
    this._lastWaterTankInstalled = null; // track water tank for change triggers
    this._robotPositionRaw = null;    // live robot position (raw Dreame coords) from P-frames
    this._robotCurrentRoomId = null;  // segment ID the robot is currently in
    this._hasDocWaterTank = this.getStoreValue('hasDocWaterTank') || false;
    this._rismCache = null;           // cached decoded rism buffer for fast room lookups
    this._mopPadLifting = this.getStoreValue('mopPadLifting') || false; // combo dock: swap cleaning mode 0↔2
    this._shortcuts = this.getStoreValue('shortcuts') || [];
    this._zones = this.getStoreValue('zones') || [];
    this._wasCleaningSession = false; // track cleaning→charging for finished trigger
    this._wasZoneCleaning = false;    // track zone cleaning for zone finished trigger
    this._lastZoneName = null;        // zone name for trigger token
    this._lastZoneId = null;          // zone id for trigger matching
    this._waypoints = this.getStoreValue('waypoints') || [];
    this._multiFloor = this.getStoreValue('multiFloor') || false;
    this._currentMapId = this.getStoreValue('currentMapId') || null;
    this._floorMaps = this.getStoreValue('floorMaps') || {};   // {[mapId]: {mapId, name, rooms[], mapObjectName}}
    // Strip stale mapRawBase64 from floorMaps (moved to separate per-floor store keys)
    let floorMapsClean = false;
    for (const f of Object.values(this._floorMaps)) {
      if (f.mapRawBase64) { delete f.mapRawBase64; floorMapsClean = true; }
    }
    if (floorMapsClean) this.setStoreValue('floorMaps', this._floorMaps).catch(this.error);
    this._floorZones = this.getStoreValue('floorZones') || {};  // {[mapId]: zone[]}
    this._floorWaypoints = this.getStoreValue('floorWaypoints') || {}; // {[mapId]: waypoint[]}
    this.log(`[INIT] multiFloor=${this._multiFloor}, floors=${Object.keys(this._floorMaps).length}, rooms=${this._rooms.length}`);
    this._wasCruisingPoint = false;   // track waypoint navigation for trigger
    this._lastWaypointName = null;    // waypoint name for trigger token
    this._lastWaypointId = null;      // waypoint id for trigger matching
    this._lastDreameState = null;     // raw dreame state value for transition detection
    this._lastDreameStatus = null;    // raw STATUS (4-1) value for zone completion detection
    this._lastTaskStatus = null;      // raw TASK_STATUS (4-7); non-zero while a task (incl. mop washes) is active
    // 'pending' (disabled, task not seen yet) / 'active' (task running): re-enable customized cleaning when done
    this._customCleaningRestore = this.getStoreValue('customCleaningRestore') || null;
    this._stopAfterZone = false;      // stop in place after zone cleaning (set by flow card)
    this._stopAfterWaypoint = false;  // stop in place after waypoint arrival (set by flow card)

    // Remove orphaned capabilities from previous versions (v0.0.24-v0.0.29 multi-floor)
    const orphanedCapabilities = ['dreame_current_floor'];
    for (const cap of orphanedCapabilities) {
      if (this.hasCapability(cap)) {
        await this.removeCapability(cap).catch(this.error);
      }
    }

    // Ensure all capabilities are present (for devices paired before new capabilities were added)
    const requiredCapabilities = [
      'onoff', 'vacuumcleaner_state', 'measure_battery', 'dreame_suction_level',
      'dreame_cleaning_mode', 'dreame_water_volume', 'dreame_cleaned_area',
      'dreame_cleaning_time', 'dreame_cleaning_progress', 'dreame_carpet_boost',
      'dreame_dnd', 'dreame_cleangenius', 'dreame_cleaning_route', 'dreame_mop_wash_frequency',
      'dreame_self_wash_status', 'dreame_dust_collection',
      'dreame_water_tank',
      'dreame_main_brush_left', 'dreame_side_brush_left', 'dreame_filter_left',
      'dreame_sensor_dirty_left', 'dreame_error',
      'dreame_current_room',
    ];
    for (const cap of requiredCapabilities) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap);
      }
    }

    // Probeable capabilities: added initially, removed after probe if unsupported
    const probeableCapabilities = [
      'dreame_child_lock', 'dreame_resume_cleaning', 'dreame_tight_mopping',
      'dreame_silent_drying', 'dreame_carpet_sensitivity', 'dreame_carpet_cleaning',
      'dreame_mopping_type', 'dreame_mop_wash_level', 'dreame_drying_time', 'dreame_volume',
      'dreame_water_temperature', 'dreame_auto_empty_frequency', 'dreame_mop_pressure',
      'dreame_charging_status', 'dreame_drying_progress', 'dreame_drainage_status',
      'dreame_detergent_status', 'dreame_hot_water_status', 'dreame_dock_cleaning_status',
      'dreame_total_cleaned_area',
      'dreame_status', 'dreame_task_status', 'dreame_mop_pad_installed',
      'dreame_dust_collection_available',
      'dreame_water_tank', 'dreame_dirty_water_tank', 'dreame_dust_bag',
      'dreame_mop_pad_left',
    ];
    for (const cap of probeableCapabilities) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap);
      }
    }

    // Probe-once: detect which advanced properties the device supports
    // Re-probe when new probeable props are added (version bump resets probe)
    const probeVersion = this.getStoreValue('probeVersion') || 0;
    if (probeVersion < 6) { // v6: probe via relay — cloud-cache probe marked supported props unsupported
      // Clear previous marks: v1.0.0 derived them from the cloud-cache endpoint, which
      // returns error codes for cache misses, wrongly disabling features (shortcuts,
      // CleanGenius, combo-dock detection) on affected devices.
      this._unsupportedProps = new Set();
      this._probeComplete = false;
      await this.setStoreValue('unsupportedProps', []);
      await this.setStoreValue('probeVersion', 6);
      await this.setStoreValue('probeComplete', false);
    } else {
      this._unsupportedProps = new Set(this.getStoreValue('unsupportedProps') || []);
      this._probeComplete = this.getStoreValue('probeComplete') || false;
    }

    // Register capability listeners
    this.registerCapabilityListener('onoff', this._onOnOff.bind(this));
    this.registerCapabilityListener('vacuumcleaner_state', this._onVacuumState.bind(this));
    this.registerCapabilityListener('dreame_suction_level', this._onSuctionLevel.bind(this));
    this.registerCapabilityListener('dreame_cleaning_mode', this._onCleaningMode.bind(this));
    this.registerCapabilityListener('dreame_water_volume', this._onWaterVolume.bind(this));
    this.registerCapabilityListener('dreame_carpet_boost', this._onCarpetBoost.bind(this));
    this.registerCapabilityListener('dreame_dnd', this._onDnd.bind(this));
    if (this.hasCapability('dreame_cleangenius')) {
      this.registerCapabilityListener('dreame_cleangenius', this._onCleanGenius.bind(this));
    }
    if (this.hasCapability('dreame_cleaning_route')) {
      this.registerCapabilityListener('dreame_cleaning_route', this._onCleaningRoute.bind(this));
    }
    if (this.hasCapability('dreame_mop_wash_frequency')) {
      this.registerCapabilityListener('dreame_mop_wash_frequency', this._onMopWashFrequency.bind(this));
    }

    // Listeners for new probeable writable capabilities
    if (this.hasCapability('dreame_child_lock')) {
      this.registerCapabilityListener('dreame_child_lock', this._onChildLock.bind(this));
    }
    if (this.hasCapability('dreame_resume_cleaning')) {
      this.registerCapabilityListener('dreame_resume_cleaning', this._onResumeCleaning.bind(this));
    }
    if (this.hasCapability('dreame_tight_mopping')) {
      this.registerCapabilityListener('dreame_tight_mopping', this._onTightMopping.bind(this));
    }
    if (this.hasCapability('dreame_silent_drying')) {
      this.registerCapabilityListener('dreame_silent_drying', this._onSilentDrying.bind(this));
    }
    if (this.hasCapability('dreame_carpet_sensitivity')) {
      this.registerCapabilityListener('dreame_carpet_sensitivity', this._onCarpetSensitivity.bind(this));
    }
    if (this.hasCapability('dreame_carpet_cleaning')) {
      this.registerCapabilityListener('dreame_carpet_cleaning', this._onCarpetCleaning.bind(this));
    }
    if (this.hasCapability('dreame_mopping_type')) {
      this.registerCapabilityListener('dreame_mopping_type', this._onMoppingType.bind(this));
    }
    if (this.hasCapability('dreame_mop_wash_level')) {
      this.registerCapabilityListener('dreame_mop_wash_level', this._onMopWashLevel.bind(this));
    }
    if (this.hasCapability('dreame_drying_time')) {
      this.registerCapabilityListener('dreame_drying_time', this._onDryingTime.bind(this));
    }
    if (this.hasCapability('dreame_volume')) {
      this.registerCapabilityListener('dreame_volume', this._onVolume.bind(this));
    }
    if (this.hasCapability('dreame_water_temperature')) {
      this.registerCapabilityListener('dreame_water_temperature', this._onWaterTemperature.bind(this));
    }
    if (this.hasCapability('dreame_auto_empty_frequency')) {
      this.registerCapabilityListener('dreame_auto_empty_frequency', this._onAutoEmptyFrequency.bind(this));
    }
    if (this.hasCapability('dreame_mop_pressure')) {
      this.registerCapabilityListener('dreame_mop_pressure', this._onMopPressure.bind(this));
    }

    // Fetch bindDomain if not stored
    if (!this._bindDomain) {
      await this._fetchBindDomain();
    }

    // Start polling (HTTP as primary on Cloud, fallback on Local)
    this.restartPolling();

    // Connect MQTT for real-time updates (Local platform only — Cloud lacks raw socket support)
    if (this.homey.platform === 'local') {
      this._connectMqtt();
    }

    // Multi-floor: probe via relay (cloud-cache doesn't include siid 6 properties)
    // Run independently of poll cycle to avoid debounce blocking
    this.homey.setTimeout(() => {
      this._probeMultiFloor().catch(e => this._diag(`[FLOOR] Probe failed: ${e.message}`, null, 'error'));
    }, 5000); // 5s delay to let login/token settle
  }

  async _fetchBindDomain() {
    try {
      const api = this.homey.app.getApi();
      if (!api) return;

      const info = await api.getDeviceInfo(this._did);
      if (info.bindDomain) {
        this._bindDomain = info.bindDomain;
        await this.setStoreValue('bindDomain', this._bindDomain);
      }
    } catch (err) {
      this.error('Failed to fetch bindDomain:', err.message);
    }
  }

  /**
   * Log a diagnostic message (visible via homey app run --remote).
   */
  _diag(message, extra, level = 'info') {
    if (level === 'error' || level === 'fatal') this.error(`[DIAG] ${message}`);
    else if (level === 'warning') this.log(`[DIAG:WARN] ${message}`);
    // Suppress debug and info in production to reduce memory/stdout usage
  }

  /**
   * Log an error (visible via homey app run --remote).
   */
  _diagError(err, extra, level = 'error') {
    this.error(`[DIAG:ERR] ${err.message || err}`);
  }

  _getApi() {
    const api = this.homey.app.getApi();
    if (!api) {
      throw new Error('API not initialized. Please repair the device.');
    }
    return api;
  }

  /**
   * Connect to Dreame MQTT broker for real-time property updates.
   */
  async _connectMqtt() {
    try {
      const api = this.homey.app.getApi();
      if (!api) {
        return;
      }

      // Ensure we have a valid token and uid
      if (!api.accessToken || !api.uid) {
        await api.login();
        this.homey.app.saveUid(api.uid);
      }

      const uid = api.uid;
      const region = api.region || api.country || this.homey.settings.get('country') || 'eu';
      const model = this.getStoreValue('model') || '';

      if (!uid || !api.accessToken || !this._bindDomain) {
        this._mqttRetryTimer = this.homey.setTimeout(() => this._connectMqtt(), 15000);
        return;
      }

      const mqttClient = this.homey.app.getMqtt();

      // Remove previous listeners from this device (prevent leaks)
      this._removeMqttListeners(mqttClient);

      // Create bound listeners we can track and remove later
      const listeners = {
        properties: (did, params) => {
          if (did === this._did || !did) {
            this._handleMqttProperties(params);
          }
        },
        connected: () => {
          this._mqttConnected = true;
          this._lastMqttMessage = Date.now();
          const cachedRooms = this._rooms ? this._rooms.length : 0;
          this._diag(`[MQTT] Connected, ${cachedRooms} cached rooms`, null, 'info');
          this._adjustPolling();
          this._stopMapRefreshTimer();
          this._requestMapViaMqtt();

          // Set charger room if currently docked and current_room is empty
          const curState = this.getCapabilityValue('vacuumcleaner_state');
          const curRoom = this.getCapabilityValue('dreame_current_room');
          if ((curState === 'docked' || curState === 'charging') && (!curRoom || curRoom === '-')) {
            this._detectChargerRoom();
          }

          // If no 6-3 arrives within 60s, log it and try HTTP fallback
          this._mapResponseTimeout = this.homey.setTimeout(() => {
            if (!this._rooms || this._rooms.length === 0) {
              this._diag('[MAP] No 6-3 received after 60s, trying HTTP fallback', null, 'warning');
              this._refreshMapViaHttp().catch(() => {});
            }
          }, 60000);
        },
        disconnected: () => {
          this._mqttConnected = false;
          this._diag('[MQTT] Disconnected', null, 'warning');
          this._adjustPolling();
          this._startMapRefreshTimer();
        },
        auth_error: () => {
          this.log('[MQTT] Auth error — refreshing token');
          this._diag('[MQTT] Auth error', null, 'error');
          this._mqttConnected = false;
          this._adjustPolling();
          this._handleMqttAuthError();
        },
        gave_up: () => {
          this.log('[MQTT] Gave up reconnecting — relying on HTTP polling, will retry in 30min');
          this._diag('[MQTT] Gave up reconnecting', null, 'fatal');
          this._mqttConnected = false;
          this._adjustPolling();
          this._startMapRefreshTimer();
          this._scheduleMqttRestart();
        },
      };
      this._mqttListeners = { client: mqttClient, listeners };

      mqttClient.on('properties', listeners.properties);
      mqttClient.on('connected', listeners.connected);
      mqttClient.on('disconnected', listeners.disconnected);
      mqttClient.on('auth_error', listeners.auth_error);
      mqttClient.on('gave_up', listeners.gave_up);

      this._diag('[MQTT] Connecting', { uid, model, region, broker: this._bindDomain }, 'debug');
      await mqttClient.connect({
        uid,
        accessToken: api.accessToken,
        bindDomain: this._bindDomain,
        did: this._did,
        model,
        country: region,
      });

      // Start proactive token refresh to prevent auth expiry
      this._startTokenRefreshTimer();
    } catch (e) {
      this.error('[MQTT] Connect error:', e.message);
      this._diagError(e, { context: 'mqtt_connect' });
      this._startMapRefreshTimer();
      this._mqttRetryTimer = this.homey.setTimeout(() => this._connectMqtt(), 30000);
    }
  }

  _cancelMqttRetryTimer() {
    if (this._mqttRetryTimer) {
      this.homey.clearTimeout(this._mqttRetryTimer);
      this._mqttRetryTimer = null;
    }
  }

  /**
   * Schedule a full MQTT restart after giving up.
   * Fresh login + reconnect attempt after 30 minutes.
   */
  _scheduleMqttRestart() {
    this._cancelMqttRestartTimer();
    this._mqttRestartTimer = this.homey.setTimeout(() => {
      this._mqttRestartTimer = null;
      this.log('[MQTT] Attempting full restart after cooldown');
      this._restartMqtt();
    }, MQTT_RESTART_DELAY);
  }

  _cancelMqttRestartTimer() {
    if (this._mqttRestartTimer) {
      this.homey.clearTimeout(this._mqttRestartTimer);
      this._mqttRestartTimer = null;
    }
  }

  /**
   * Start proactive token refresh timer.
   * Refreshes token before expiry to prevent auth failures on MQTT and API.
   * Matches ioBroker pattern: setInterval((expires_in - 100) * 1000).
   */
  _startTokenRefreshTimer() {
    this._stopTokenRefreshTimer();
    const api = this.homey.app.getApi();
    if (!api || !api.tokenExpiry) return;

    const msUntilRefresh = api.tokenExpiry - Date.now() - (TOKEN_REFRESH_MARGIN * 1000);
    const delay = Math.max(msUntilRefresh, 60000); // At least 1 minute
    this._diag(`[TOKEN] Proactive refresh scheduled in ${Math.round(delay / 1000)}s`, null, 'debug');

    this._tokenRefreshTimer = this.homey.setTimeout(async () => {
      this._tokenRefreshTimer = null;
      try {
        const currentApi = this.homey.app.getApi();
        if (!currentApi) return;
        this._diag('[TOKEN] Proactive refresh triggered', null, 'debug');
        await currentApi.refreshAccessToken();
        this.homey.app.saveUid(currentApi.uid);
        // MQTT gets new token via onTokenUpdate → updateToken
        // Schedule next refresh
        this._startTokenRefreshTimer();
      } catch (e) {
        this.error('[TOKEN] Proactive refresh failed:', e.message);
        // Retry in 5 minutes
        this._tokenRefreshTimer = this.homey.setTimeout(() => {
          this._tokenRefreshTimer = null;
          this._startTokenRefreshTimer();
        }, 300000);
      }
    }, delay);
  }

  _stopTokenRefreshTimer() {
    if (this._tokenRefreshTimer) {
      this.homey.clearTimeout(this._tokenRefreshTimer);
      this._tokenRefreshTimer = null;
    }
  }

  /**
   * Full MQTT restart: fresh login, new connection from scratch.
   */
  async _restartMqtt() {
    try {
      const api = this.homey.app.getApi();
      if (!api) return;

      // Fresh login to get new tokens
      await api.login();
      this.homey.app.saveUid(api.uid);

      // Re-fetch bindDomain in case it changed
      await this._fetchBindDomain();

      // Clean up old listeners and reconnect
      const mqttClient = this.homey.app.getMqtt();
      this._removeMqttListeners(mqttClient);
      this._stopMapRefreshTimer();

      await this._connectMqtt();
      this.log('[MQTT] Full restart succeeded');
    } catch (e) {
      this.error('[MQTT] Full restart failed:', e.message);
      this._diagError(e, { context: 'mqtt_restart' });
      // Schedule another attempt
      this._scheduleMqttRestart();
    }
  }

  /**
   * Remove our own MQTT listeners without affecting other devices.
   */
  _removeMqttListeners(mqttClient) {
    if (this._mqttListeners) {
      const { client, listeners } = this._mqttListeners;
      const target = mqttClient || client;
      if (target) {
        for (const [event, fn] of Object.entries(listeners)) {
          target.removeListener(event, fn);
        }
      }
      this._mqttListeners = null;
    }
  }

  /**
   * Handle MQTT auth error — refresh token and reconnect.
   */
  async _handleMqttAuthError() {
    if (this._refreshingToken) return; // prevent concurrent refresh
    this._refreshingToken = true;
    try {
      const api = this.homey.app.getApi();
      if (!api) return;
      await api.login();
      this.homey.app.saveUid(api.uid);
      // updateToken triggers reconnect with fresh credentials
      const mqttClient = this.homey.app.getMqtt();
      mqttClient.updateToken(api.accessToken);
    } catch (e) {
      this.error('[MQTT] Token refresh failed:', e.message);
      this._diagError(e, { context: 'mqtt_token_refresh' });
      // Polling continues as fallback
    } finally {
      this._refreshingToken = false;
    }
  }

  /**
   * Start periodic map refresh via HTTP when MQTT is unavailable.
   */
  _startMapRefreshTimer() {
    if (this._mapRefreshTimer) return;
    this._mapRefreshTimer = this.homey.setInterval(() => {
      this._refreshMapViaHttp();
    }, MAP_REFRESH_INTERVAL);
  }

  _stopMapRefreshTimer() {
    if (this._mapRefreshTimer) {
      this.homey.clearInterval(this._mapRefreshTimer);
      this._mapRefreshTimer = null;
    }
  }

  /**
   * Refresh map data via HTTP API as fallback when MQTT is down.
   */
  async _refreshMapViaHttp() {
    try {
      // Skip while cleaning to avoid sending relay commands to busy device
      const currentState = this.getCapabilityValue('vacuumcleaner_state');
      if (currentState === 'cleaning') {
        this._diag('[MAP] HTTP fallback: skipping — device is cleaning', null, 'debug');
        return;
      }

      const api = this.homey.app.getApi();
      if (!api) return;

      this._diag('[MAP] HTTP fallback: requesting map via API', null, 'debug');

      // Request map — the response comes via the cloud API
      await api.callAction(
        this._did, this._bindDomain,
        ACTION.REQUEST_MAP.siid, ACTION.REQUEST_MAP.aiid,
        [{ piid: 2, value: '{}' }],
      );

      // Try to download map using last known object name
      const objectName = this.getStoreValue('mapObjectName');
      if (objectName) {
        this._diag(`[MAP] HTTP fallback: downloading with cached path`, null, 'debug');
        await this._downloadMapData(objectName);
      } else {
        this._diag('[MAP] HTTP fallback: no cached map path available', null, 'warning');
      }
    } catch (e) {
      this._diag(`[MAP] HTTP fallback error: ${e.message}`, null, 'warning');
    }
  }

  /**
   * Request map data via the REQUEST_MAP action after MQTT connects.
   * The device will push MAP_DATA via MQTT in response.
   */
  async _requestMapViaMqtt() {
    try {
      // Skip map request while device is actively cleaning — the ACTION 6-1
      // relay command can interfere with cleaning on some models (e.g. X50 Ultra).
      // Map updates still arrive via MQTT P-frames during cleaning.
      const currentState = this.getCapabilityValue('vacuumcleaner_state');
      if (currentState === 'cleaning') {
        this._diag('[MAP] Skipping map request — device is cleaning', null, 'debug');
        return;
      }
      const mqttClient = this.homey.app.getMqtt();
      if (!mqttClient || !mqttClient.connected) {
        this._diag('[MAP] Skipping map request — MQTT not connected', null, 'debug');
        return;
      }
      this._diag('[MAP] Requesting map via ACTION 6-1', null, 'debug');
      const api = this._getApi();
      const result = await api.callAction(
        this._did, this._bindDomain,
        ACTION.REQUEST_MAP.siid, ACTION.REQUEST_MAP.aiid,
        [{ piid: 2, value: '{"frame_type":"I"}' }],
      );
      this._diag('[MAP] Map request sent', { result: JSON.stringify(result).slice(0, 200) }, 'debug');
      // Map data will arrive via MQTT property 6-3
    } catch (e) {
      this._diag(`[MAP] Map request error: ${e.message}`, null, 'error');
    }
  }

  /**
   * Download map data from Dreame cloud using the object path from MQTT 6-3.
   */
  async _downloadMapData(objectName) {
    // Some models append an encryption key after a comma (e.g. "ali_dreame/.../0,key")
    let filePath = objectName;
    let mapKey = null;
    if (objectName && objectName.includes(',')) {
      const parts = objectName.split(',');
      filePath = parts[0];
      mapKey = parts[1];
    }

    const api = this._getApi();
    const model = this.getStoreValue('model') || '';
    const buffer = await api.getMapData(this._did, filePath, model);

    let mapStr = buffer.toString('utf8');
    const modelIv = getMapIvForModel(model);
    const lang = this._getLanguage();
    const rooms = parseMapRooms(mapStr, null, mapKey, modelIv, lang);
    if (rooms.length > 0) {
      this._rooms = rooms;
      this.setStoreValue('rooms', rooms).catch(this.error);
    }

    // Cache map data for widget rendering (object name + raw base64)
    const mapRawForStore = mapKey ? mapStr + ',' + mapKey : mapStr;
    this.setStoreValue('mapObjectName', objectName).catch(this.error);
    this.setStoreValue('mapRawBase64', mapRawForStore).catch(this.error);
    this._rismCache = null;

    // Multi-floor: extract map_id and persist per-floor metadata (not the raw map)
    let extractedMapId = null;
    if (this.isMultiFloor()) {
      extractedMapId = extractMapId(mapStr, mapKey, modelIv);
    }
    mapStr = null; // free large string for GC

    if (this.isMultiFloor() && extractedMapId != null) {
      const mapId = extractedMapId;
      if (mapId != null) {
        this._currentMapId = mapId;
        this.setStoreValue('currentMapId', mapId).catch(this.error);

        if (!this._floorMaps[mapId]) {
          this._floorMaps[mapId] = { mapId, name: `Floor ${Object.keys(this._floorMaps).length + 1}`, rooms: [], mapObjectName: '' };
        }
        this._floorMaps[mapId].rooms = rooms.length > 0 ? rooms : this._floorMaps[mapId].rooms;
        this._floorMaps[mapId].mapObjectName = objectName;
        this.setStoreValue('floorMaps', this._floorMaps).catch(this.error);
        this._diag(`[FLOOR] Updated floor map ${mapId} (${this._floorMaps[mapId].name}), ${rooms.length} rooms`, null, 'debug');
      }
    }
  }

  /**
   * Handle property updates received via MQTT.
   * Routes all properties through the same _applyProperty handler as polling.
   */
  _handleMqttProperties(params) {
    this._lastMqttMessage = Date.now();

    for (const p of params) {
      const key = `${p.siid}-${p.piid}`;
      const value = p.value;

      // MQTT 6-1 sends P-frame map updates (partial pixel data for real-time position).
      // These are NOT complete maps — they lack seg_inf/rism and have unstable pixel segments.
      // Room discovery comes from 6-3 cloud download (full saved map with seg_inf).
      // Extract robot position from every 6-1 frame for live tracking.
      if (key === '6-1' && value) {
        this._extractRobotPosition(value);
        if (!this._rooms || this._rooms.length === 0) {
          const lang = this._getLanguage();
          const rooms = parseMapRooms(value, null, null, null, lang);
          if (rooms.length > 0) {
            this._diag(`[MAP] Bootstrap rooms from 6-1 P-frame: ${rooms.length} segments`, null, 'debug');
            this._rooms = rooms;
            this.setStoreValue('rooms', rooms).catch(this.error);
          }
        }
        continue;
      }

      // Handle map object name from MQTT - download the actual map data
      if (key === '6-3' && value) {
        if (this._mapResponseTimeout) {
          this.homey.clearTimeout(this._mapResponseTimeout);
          this._mapResponseTimeout = null;
        }
        this._diag(`[MAP] Got object path via MQTT 6-3: ${String(value).slice(0, 100)}`, null, 'debug');
        this._downloadMapData(value).catch(e => {
          this._diag(`[MAP] Download error: ${e.message}`, null, 'error');
          this._diagError(e, { context: 'mqtt_map_download' });
        });
        continue;
      }

      // Route all other properties through shared handler
      this._applyProperty(key, value);
    }

    // Adjust polling speed based on new state
    this._adjustPolling();
  }

  // Unknown task status (models that never report 4-7) is treated as not active.
  _isTaskActive() {
    return Number.isFinite(this._lastTaskStatus) && this._lastTaskStatus !== 0;
  }

  _fireCleaningFinished() {
    this._wasCleaningSession = false;
    // Fallback for room-finished if the STATUS 18→3 transition was missed
    if (this._cleaningRoomIds.length > 0) this._fireRoomFinishedTriggers();
    const area = this.getCapabilityValue('dreame_cleaned_area') || 0;
    const time = this.getCapabilityValue('dreame_cleaning_time') || 0;

    const finishedCard = this.homey.flow.getDeviceTriggerCard('cleaning_finished');
    finishedCard.trigger(this, { cleaned_area: area, cleaning_time: time })
      .catch(e => this.error('Cleaning finished trigger:', e));

    if (this._wasZoneCleaning) {
      const zoneName = this._lastZoneName || '';
      const zoneId = this._lastZoneId || '';
      const zoneFinishedCard = this.homey.flow.getDeviceTriggerCard('zone_cleaning_finished');
      zoneFinishedCard.trigger(this,
        { cleaned_area: area, cleaning_time: time, zone_name: zoneName },
        { zone_name: zoneName, zone_id: zoneId }
      ).catch(e => this.error('Zone cleaning finished trigger:', e));
      this._wasZoneCleaning = false;
      this._lastZoneName = null;
      this._lastZoneId = null;
    }

    if (this._wasCruisingPoint) {
      this._fireWaypointArrivedTrigger();
    }
    if (this._customCleaningRestore === 'active') this._restoreCustomizedCleaning();
  }

  _setCustomCleaningRestore(state) {
    this._customCleaningRestore = state;
    this.setStoreValue('customCleaningRestore', state).catch(this.error);
  }

  /**
   * Customized (per-room) cleaning makes the robot ignore the card's mode, suction and
   * water. Turn it off for this task; it is re-enabled when the task ends.
   */
  async _suspendCustomizedCleaning() {
    const api = this._getApi();
    let enabled;
    try {
      const results = await api.getProperties(this._did, this._bindDomain, [PROP.CUSTOMIZED_CLEANING]);
      const item = results.find(entry => entry && entry.siid === PROP.CUSTOMIZED_CLEANING.siid
        && entry.piid === PROP.CUSTOMIZED_CLEANING.piid && entry.code === 0);
      enabled = item ? item.value === 1 || item.value === true : undefined;
    } catch (error) {
      this.error('Could not read customized cleaning state:', error);
      return;
    }
    if (enabled === undefined) return;
    if (enabled) {
      await api.setProperties(this._did, this._bindDomain, [
        { siid: PROP.CUSTOMIZED_CLEANING.siid, piid: PROP.CUSTOMIZED_CLEANING.piid, value: 0 },
      ]);
      this._diag('[CUSTOM] Customized room cleaning disabled for this task', null, 'info');
    }
    // Keep an outstanding restore from a previous task (it was disabled by us)
    if (enabled || this._customCleaningRestore) this._setCustomCleaningRestore('pending');
  }

  async _restoreCustomizedCleaning() {
    const previous = this._customCleaningRestore;
    if (!previous) return;
    this._customCleaningRestore = null;
    try {
      await this._getApi().setProperties(this._did, this._bindDomain, [
        { siid: PROP.CUSTOMIZED_CLEANING.siid, piid: PROP.CUSTOMIZED_CLEANING.piid, value: 1 },
      ]);
      this._setCustomCleaningRestore(null);
      this._diag('[CUSTOM] Customized room cleaning re-enabled', null, 'info');
    } catch (error) {
      // Retried on the next completed task status
      this._customCleaningRestore = previous;
      this.error('Could not re-enable customized cleaning:', error);
    }
  }

  /**
   * Apply a single property update to capabilities.
   * Shared between MQTT push and HTTP poll — single source of truth.
   */
  async _applyProperty(key, value) {
    switch (key) {
      case '2-1': { // STATE

        if (STATE_MAP[value] === undefined) {
          // Log unmapped values — new models introduce state codes that even the
          // reference integration doesn't know yet (GH #51)
          this._diag(`[STATE] Unmapped STATE value ${value} — vacuumcleaner_state not updated`, null, 'warning');
        }
        if (STATE_MAP[value]) {
          const homeyState = STATE_MAP[value];
          const prevHomeyState = this.getCapabilityValue('vacuumcleaner_state');
          await this.setCapabilityValue('vacuumcleaner_state', homeyState).catch(this.error);
          await this.setCapabilityValue('onoff', homeyState === 'cleaning').catch(this.error);
          // Models without TASK_STATUS: a cleaning state marks the task as started
          if (homeyState === 'cleaning' && this._lastTaskStatus === null && this._customCleaningRestore === 'pending') {
            this._setCustomCleaningRestore('active');
          }

          // Detect cleaning→non-cleaning transition: mark session for deferred trigger.
          // Do NOT fire room-finished triggers here: on combo docks a mid-clean mop wash
          // also transitions cleaning→docked, which fired them prematurely and cleared
          // the room list so the real finish never triggered (forum #94). Rooms fire on
          // STATUS 18→3 (like zones), with a session-end fallback below.
          if (prevHomeyState === 'cleaning' && homeyState !== 'cleaning') {
            this._wasCleaningSession = true;
            // Non-card cleans: fire finished for the room the robot was in when the
            // session ended (entry/exit tracking can't see the last room otherwise)
            if (this._cleaningRoomIds.length === 0 && this._robotCurrentRoomId != null) {
              this._fireRoomFinishedForRoom(this._robotCurrentRoomId);
            }
            this._robotCurrentRoomId = null;
            this._robotPositionRaw = null;
          }

          // Fire cleaning_finished + zone_cleaning_finished when robot reaches CHARGING.
          // Combo docks (e.g. X50 Master) also charge during mid-clean mop washes; the
          // task status stays active then, so wait until it reports completion.
          if (homeyState === 'charging' && this._wasCleaningSession) {
            if (this._isTaskActive()) {
              this._diag(`[STATE] Charging during active task ${this._lastTaskStatus} — mid-clean dock visit, finish deferred`, null, 'info');
            } else {
              this._fireCleaningFinished();
            }
          }

          // Waypoint navigation can also end at idle/stopped (robot stays at destination)
          if ((homeyState === 'stopped' || homeyState === 'docked') && this._wasCruisingPoint) {
            this._fireWaypointArrivedTrigger();
          }

          // If stopped/error (not transitioning through to dock), reset session flag
          if (homeyState === 'stopped' && this._wasCleaningSession) {
            this._wasCleaningSession = false;
            this._wasZoneCleaning = false;
            this._lastZoneName = null;
            this._lastZoneId = null;
          }

          if (homeyState !== 'cleaning') {
            if (homeyState === 'docked' || homeyState === 'charging') {
              this._detectChargerRoom();
            } else {
              this.setCapabilityValue('dreame_current_room', '-').catch(this.error);
            }
          }
        }
        // Fire operational state change trigger
        const newOpState = OPERATIONAL_STATE_MAP[value] || 'idle';
        if (newOpState !== this._operationalState) {
          this._operationalState = newOpState;
          const label = OPERATIONAL_STATE_LABELS[newOpState] || newOpState;
          const card = this.homey.flow.getDeviceTriggerCard('operational_state_changed');
          card.trigger(this, { state: label }, { state: newOpState }).catch(e => this.error('State trigger:', e));
        }
        this._lastDreameState = value;
        break;
      }

      case '2-2': { // ERROR
        const sequence = this._errorUpdateSequence = (this._errorUpdateSequence || 0) + 1;
        let detailedFault = false;
        if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) value = Number(value.trim());
        if (!Number.isSafeInteger(value)) {
          this.error('Invalid Dreame error code:', value);
          break;
        }
        if (value === 122) {
          // 122 is a generic warning; 4-18 can contain a more specific fault.
          try {
            const results = await this._getApi().getPropertiesFromCloud(this._did, [PROP.FAULTS]);
            const faults = results.find(item => item.siid === PROP.FAULTS.siid
              && item.piid === PROP.FAULTS.piid && item.code === 0);
            // Many models (e.g. X50 Master) never report 4-18; that just means no details.
            const text = faults && faults.value != null ? String(faults.value).trim() : '';
            if (!faults || faults.value == null) {
              this._diag('[ERROR] Warning 122 without fault details (4-18 not reported)', null, 'debug');
            }
            if (text !== '') {
              const parts = text.split(',').map(part => part.trim());
              if (parts.some(part => !/^\d+$/.test(part) || !Number.isSafeInteger(Number(part)))) {
                throw new Error('Invalid Dreame fault details');
              }
              const codes = parts.map(Number);
              const detailed = codes.find(code => code !== 0 && code !== 84 && code !== 122);
              if (detailed !== undefined) {
                value = detailed;
                detailedFault = true;
              }
            }
          } catch (error) {
            this.error('Could not resolve Dreame warning 122:', error);
          }
          if (sequence !== this._errorUpdateSequence) break;
          // Without a specific fault, 122 is only a notice (e.g. "mop pad cleaned" on
          // the X50 Master); the reference integration also treats it as no error.
          if (!detailedFault) value = 0;
        }
        const isRealError = value !== 0 && (detailedFault || !DOCK_INFO_CODES.has(value));
        if (!isRealError) {
          await this.setCapabilityValue('dreame_error', 'None').catch(this.error);
        } else {
          const errorText = ERROR_CODES[value] || `Unknown error (${value})`;
          await this.setCapabilityValue('dreame_error', errorText).catch(this.error);
        }
        if (isRealError && this._lastTriggeredError !== value) {
          this._lastTriggeredError = value;
          const errorText = ERROR_CODES[value] || `Unknown error (${value})`;
          const errorCard = this.homey.flow.getDeviceTriggerCard('dreame_error_occurred');
          await errorCard.trigger(this, { error: errorText }).catch(e => this.error('Trigger error:', e));
        } else if (!isRealError) {
          this._lastTriggeredError = null;
        }
        // Stuck detection
        const isNowStuck = STUCK_ERROR_CODES.has(value);
        if (isNowStuck && !this._isStuck) {
          this._isStuck = true;
          const errorText = ERROR_CODES[value] || `Stuck (${value})`;
          const stuckCard = this.homey.flow.getDeviceTriggerCard('robot_stuck');
          stuckCard.trigger(this, { error: errorText }).catch(e => this.error('Stuck trigger:', e));
        } else if (!isNowStuck && this._isStuck) {
          this._isStuck = false;
          const resolvedCard = this.homey.flow.getDeviceTriggerCard('robot_stuck_resolved');
          resolvedCard.trigger(this).catch(e => this.error('Stuck resolved trigger:', e));
        }
        // Dust bin full detection (error codes 15 and 43)
        if (BIN_FULL_ERROR_CODES.has(value)) {
          const binFullCard = this.homey.flow.getDeviceTriggerCard('dust_bin_full');
          binFullCard.trigger(this).catch(e => this.error('Bin full trigger:', e));
        }
        break;
      }

      case '3-1': // BATTERY
        await this.setCapabilityValue('measure_battery', value).catch(this.error);
        break;

      case '4-2': // CLEANING_TIME
        await this.setCapabilityValue('dreame_cleaning_time', value).catch(this.error);
        this.homey.flow.getDeviceTriggerCard('cleaning_time_changed')
          .trigger(this, { time: value || 0 }).catch(e => this.error('Cleaning time trigger:', e));
        break;

      case '4-3': // CLEANED_AREA
        await this.setCapabilityValue('dreame_cleaned_area', value).catch(this.error);
        break;

      case '4-4': // SUCTION_LEVEL
        if (SUCTION_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_suction_level', SUCTION_REVERSE[value]).catch(this.error);
        }
        break;

      case '4-5': // WATER_VOLUME
        if (WATER_VOLUME_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_water_volume', WATER_VOLUME_REVERSE[value]).catch(this.error);
        }
        break;

      case '4-6': { // WATER_TANK (Tasshack: 0=not_installed, 1=installed, 2=mop_installed, 3=installed, 10=mop_installed)
        // Only use 4-6 as fallback if 27-1 (dock-specific) hasn't set the water tank value
        if (!this._hasDocWaterTank) {
          let tankStatus;
          if (value === 0) tankStatus = 'not_installed';
          else if (value === 1 || value === 3) tankStatus = 'installed';
          else if (value === 10 || value === 2) tankStatus = 'installed';
          else tankStatus = 'installed';
          await this.setCapabilityValue('dreame_water_tank', tankStatus).catch(this.error);
        }
        break;
      }

      case '4-23': { // CLEANING_MODE (may be grouped value)
        const currentState = this.getCapabilityValue('vacuumcleaner_state');
        const isCleaning = currentState === 'cleaning';
        if (value > 255) {
          // Runtime mop_pad_lifting detection: grouped values (>255) are only used by
          // self_wash_base devices, which virtually all have mop_pad_lifting.
          // Enable unconditionally on first grouped value — this avoids the chicken-and-egg
          // problem where probe fails AND current mode byte is 0/1 so old detection never fired.
          if (!this._mopPadLifting) {
            this._mopPadLifting = true;
            this.setStoreValue('mopPadLifting', true).catch(this.error);
            this._diag(`[PROBE] mopPadLifting auto-detected from grouped mode value ${value} (0x${value.toString(16)})`, null, 'info');
          }
          const grouped = splitGroupedMode(value, this._mopPadLifting);
          this._isGroupedMode = true;
          this._groupedModeRaw = value;
          // On mop_pad_lifting devices, wire values 0↔2 are swapped
          const modeEnum = this._swapModes(grouped.mode);
          if (CLEANING_MODE_REVERSE[modeEnum] !== undefined) {
            if (isCleaning || !this.getCapabilityValue('dreame_cleaning_mode')) {
              await this.setCapabilityValue('dreame_cleaning_mode', CLEANING_MODE_REVERSE[modeEnum]).catch(this.error);
            }
          }
          if (this.hasCapability('dreame_mop_wash_frequency')) {
            const freq = MOP_WASH_FREQ_REVERSE[grouped.washFreq];
            if (freq !== undefined) {
              await this.setCapabilityValue('dreame_mop_wash_frequency', freq).catch(this.error);
            }
          }
        } else {
          this._isGroupedMode = false;
          // On mop_pad_lifting devices, wire values 0↔2 are swapped
          const modeEnum = this._swapModes(value);
          if (CLEANING_MODE_REVERSE[modeEnum] !== undefined) {
            if (isCleaning || !this.getCapabilityValue('dreame_cleaning_mode')) {
              await this.setCapabilityValue('dreame_cleaning_mode', CLEANING_MODE_REVERSE[modeEnum]).catch(this.error);
            }
          }
        }
        break;
      }

      case '4-25': // SELF_WASH_STATUS
        if (SELF_WASH_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_self_wash_status', SELF_WASH_MAP[value]).catch(this.error);
          // Derive dock state from self-wash activity. The dedicated DOCK_CLEANING_STATUS
          // property (4-61) never updates on most models (Tasshack defines but never uses
          // it), which left the dock state stuck on "idle" (forum #80).
          const dockState = (value === 1 || value === 5 || value === 6) ? 'cleaning'
            : value === 2 ? 'drying' : 'idle';
          await this._updateDockState(dockState);
        }
        break;

      case '4-63': // CLEANING_PROGRESS
        await this.setCapabilityValue('dreame_cleaning_progress', value || 0).catch(this.error);
        this.homey.flow.getDeviceTriggerCard('cleaning_progress_changed')
          .trigger(this, { progress: value || 0 }).catch(e => this.error('Cleaning progress trigger:', e));
        break;

      case '4-12': // CARPET_BOOST
        await this.setCapabilityValue('dreame_carpet_boost', !!value).catch(this.error);
        break;

      case '5-1': // DND_ENABLED
        await this.setCapabilityValue('dreame_dnd', !!value).catch(this.error);
        break;

      case '9-2': // MAIN_BRUSH_LEFT
        await this.setCapabilityValue('dreame_main_brush_left', value).catch(this.error);
        this._checkConsumable('Main Brush', value);
        break;

      case '10-2': // SIDE_BRUSH_LEFT
        await this.setCapabilityValue('dreame_side_brush_left', value).catch(this.error);
        this._checkConsumable('Side Brush', value);
        break;

      case '11-1': // FILTER_LEFT
        await this.setCapabilityValue('dreame_filter_left', value).catch(this.error);
        this._checkConsumable('Filter', value);
        break;

      case '16-1': // SENSOR_DIRTY_LEFT
        await this.setCapabilityValue('dreame_sensor_dirty_left', value).catch(this.error);
        this._checkConsumable('Sensor', value);
        break;

      case '18-1': // MOP_PAD_LEFT
        await this.setCapabilityValue('dreame_mop_pad_left', value).catch(this.error);
        this._checkConsumable('Mop Pad', value);
        break;

      case '15-5': // AUTO_EMPTY_STATUS
        if (AUTO_EMPTY_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_dust_collection', AUTO_EMPTY_MAP[value]).catch(this.error);
        }
        break;

      case '27-3': // DUST_BAG_STATUS
        if (DUST_BAG_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_dust_bag', DUST_BAG_MAP[value]).catch(this.error);
          if (value === 2) { // full
            const binFullCard = this.homey.flow.getDeviceTriggerCard('dust_bin_full');
            binFullCard.trigger(this).catch(e => this.error('Bin full trigger:', e));
          }
        }
        break;

      case '27-1': { // CLEAN_WATER_TANK (dock models — takes priority over 4-6)
        if (!this._hasDocWaterTank) {
          this._hasDocWaterTank = true;
          this.setStoreValue('hasDocWaterTank', true).catch(this.error);
        }
        if (WATER_TANK_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_water_tank', WATER_TANK_MAP[value]).catch(this.error);
          if (value === 2 || value === 3) {
            const status = value === 2 ? 'Low Water' : 'No Water';
            const card = this.homey.flow.getDeviceTriggerCard('low_water_warning');
            await card.trigger(this, { status }).catch(e => this.error('Low water trigger:', e));
          }
          // Water tank removed/placed trigger
          const isInstalled = value === 0;
          if (this._lastWaterTankInstalled !== null && isInstalled !== this._lastWaterTankInstalled) {
            const action = isInstalled ? 'placed' : 'removed';
            const tankCard = this.homey.flow.getDeviceTriggerCard('water_tank_changed');
            tankCard.trigger(this, { status: isInstalled ? 'Placed' : 'Removed' }, { action }).catch(e => this.error('Tank trigger:', e));
          }
          this._lastWaterTankInstalled = isInstalled;
        }
        break;
      }

      case '27-2': // DIRTY_WATER_TANK
        if (DIRTY_WATER_TANK_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_dirty_water_tank', DIRTY_WATER_TANK_MAP[value]).catch(this.error);
        }
        break;

      case '4-41': // LOW_WATER_WARNING (handled via 27-1)
        break;

      case '4-50': { // AUTO_SWITCH_SETTINGS
        try {
          if (typeof value === 'string') {
            const settings = JSON.parse(value);
            const settingsMap = {};
            if (Array.isArray(settings)) {
              for (const s of settings) settingsMap[s.k] = s.v;
            } else if (settings.k) {
              settingsMap[settings.k] = settings.v;
            }
            if (settingsMap.SmartHost !== undefined && this.hasCapability('dreame_cleangenius')) {
              const cg = CLEANGENIUS_REVERSE[settingsMap.SmartHost];
              if (cg !== undefined) {
                await this.setCapabilityValue('dreame_cleangenius', cg).catch(this.error);
              }
            }
            if (settingsMap.CleanRoute !== undefined && this.hasCapability('dreame_cleaning_route')) {
              const route = CLEANING_ROUTE_REVERSE[settingsMap.CleanRoute];
              if (route !== undefined) {
                await this.setCapabilityValue('dreame_cleaning_route', route).catch(this.error);
              }
            }
          }
        } catch (e) {
          this.error('Failed to parse AUTO_SWITCH_SETTINGS:', value);
        }
        break;
      }

      case '28-5': // CLEANGENIUS_MODE
        if (CLEANGENIUS_MODE_REVERSE[value] !== undefined) {
          this._cleanGeniusMode = CLEANGENIUS_MODE_REVERSE[value];
        }
        break;

      case '4-58': // TASK_TYPE
        this._taskType = value;
        break;

      case '4-48': { // QUICK_COMMAND (shortcuts)
        try {
          if (typeof value === 'string' && value.trim().startsWith('[')) {
            const list = JSON.parse(value);
            this._shortcuts = list.map((s, i) => {
              let name = `Shortcut ${s.id || i + 1}`;
              if (s.name) {
                try { name = Buffer.from(s.name, 'base64').toString('utf-8'); } catch { name = s.name; }
              }
              return { id: s.id, name, index: i + 1, running: s.state === 0 || s.state === 1 };
            });
            await this.setStoreValue('shortcuts', this._shortcuts);
          }
        } catch (e) {
          this.error('Failed to parse shortcuts:', e.message);
        }
        break;
      }

      case '4-27': // CHILD_LOCK
        await this.setCapabilityValue('dreame_child_lock', !!value).catch(this.error);
        break;

      case '4-11': // RESUME_CLEANING
        await this.setCapabilityValue('dreame_resume_cleaning', !!value).catch(this.error);
        break;

      case '4-29': // TIGHT_MOPPING
        await this.setCapabilityValue('dreame_tight_mopping', !!value).catch(this.error);
        break;

      case '28-27': // SILENT_DRYING
        await this.setCapabilityValue('dreame_silent_drying', !!value).catch(this.error);
        break;

      case '4-28': // CARPET_SENSITIVITY
        if (CARPET_SENSITIVITY_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_carpet_sensitivity', CARPET_SENSITIVITY_REVERSE[value]).catch(this.error);
        }
        break;

      case '4-36': // CARPET_CLEANING
        if (CARPET_CLEANING_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_carpet_cleaning', CARPET_CLEANING_REVERSE[value]).catch(this.error);
        }
        break;

      case '2-8': // MOPPING_TYPE
        if (MOPPING_TYPE_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_mopping_type', MOPPING_TYPE_REVERSE[value]).catch(this.error);
        }
        break;

      case '4-46': // MOP_WASH_LEVEL
        if (MOP_WASH_LEVEL_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_mop_wash_level', MOP_WASH_LEVEL_REVERSE[value]).catch(this.error);
        }
        break;

      case '4-40': // DRYING_TIME
        await this.setCapabilityValue('dreame_drying_time', value).catch(this.error);
        break;

      case '7-1': // VOLUME
        await this.setCapabilityValue('dreame_volume', value).catch(this.error);
        break;

      case '28-8': // WATER_TEMPERATURE
        if (WATER_TEMP_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_water_temperature', WATER_TEMP_REVERSE[value]).catch(this.error);
        }
        break;

      case '15-2': // AUTO_EMPTY_FREQUENCY
        if (AUTO_EMPTY_FREQ_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_auto_empty_frequency', AUTO_EMPTY_FREQ_REVERSE[value]).catch(this.error);
        }
        break;

      case '28-86': // MOP_PRESSURE
        if (MOP_PRESSURE_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_mop_pressure', MOP_PRESSURE_REVERSE[value]).catch(this.error);
        }
        break;

      case '3-2': // CHARGING_STATUS
        if (CHARGING_STATUS_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_charging_status', CHARGING_STATUS_MAP[value]).catch(this.error);
        }
        break;

      case '4-64': // DRYING_PROGRESS
        await this.setCapabilityValue('dreame_drying_progress', value || 0).catch(this.error);
        this.homey.flow.getDeviceTriggerCard('drying_progress_changed')
          .trigger(this, { progress: value || 0 }).catch(e => this.error('Drying progress trigger:', e));
        break;

      case '4-60': // DRAINAGE_STATUS
        if (DRAINAGE_STATUS_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_drainage_status', DRAINAGE_STATUS_MAP[value]).catch(this.error);
        }
        break;

      case '27-4': // DETERGENT_STATUS
        if (DETERGENT_STATUS_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_detergent_status', DETERGENT_STATUS_MAP[value]).catch(this.error);
        }
        break;

      case '27-15': // HOT_WATER_STATUS
        if (HOT_WATER_STATUS_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_hot_water_status', HOT_WATER_STATUS_MAP[value]).catch(this.error);
        }
        break;

      case '4-61': // DOCK_CLEANING_STATUS (rarely reported; dock state is mainly derived from 4-25)
        if (DOCK_CLEANING_STATUS_MAP[value] !== undefined) {
          await this._updateDockState(DOCK_CLEANING_STATUS_MAP[value]);
        }
        break;

      case '4-1': { // STATUS (cleaning substatus)
        // Some models report 2-1 STATE values we cannot map (or don't update 2-1 at
        // all) while actively cleaning, leaving vacuumcleaner_state stale on "Docked"
        // (GH #51, Matrix 10 Ultra). STATUS is reliable there — sync the main state
        // when it reports an active cleaning task.
        if (ACTIVE_CLEANING_STATUSES.has(value)) {
          const curState = this.getCapabilityValue('vacuumcleaner_state');
          if (curState !== 'cleaning') {
            this._diag(`[STATUS] Active cleaning status ${value} but state=${curState} — syncing to cleaning`, null, 'info');
            await this.setCapabilityValue('vacuumcleaner_state', 'cleaning').catch(this.error);
            await this.setCapabilityValue('onoff', true).catch(this.error);
          }
        }
        // Track zone cleaning: STATUS 19 = Zone Cleaning (Tasshack DreameVacuumStatus.ZONE_CLEANING)
        if (value === 19 && !this._wasCruisingPoint) this._wasZoneCleaning = true;
        // Room cleaning completion: STATUS 18 (Segment Cleaning) → 3 (Returning).
        // Mid-clean mop washes report a wash status instead of 3, so this only
        // fires when the room task actually completed (forum #94).
        if (this._lastDreameStatus === 18 && value === 3 && this._cleaningRoomIds.length > 0) {
          this._diag('[STATUS] Segment cleaning → Returning (firing room finished triggers)', null, 'info');
          this._fireRoomFinishedTriggers();
        }
        // Detect zone/waypoint completion: transition FROM zone cleaning (19) to returning (3)
        // Fire triggers here so user can react BEFORE robot reaches dock
        if (this._lastDreameStatus === 19 && value === 3) {
          this._diag(`[STATUS] Zone cleaning → Returning (firing early triggers)`, null, 'info');
          if (this._wasZoneCleaning) {
            if (this._stopAfterZone) {
              const api = this._getApi();
              api.callAction(this._did, this._bindDomain, ACTION.STOP.siid, ACTION.STOP.aiid)
                .then(() => this._diag('[ZONE] Sent STOP — stop in place enabled', null, 'info'))
                .catch(e => this.error('Failed to stop after zone clean:', e));
            }

            const area = this.getCapabilityValue('dreame_cleaned_area') || 0;
            const time = this.getCapabilityValue('dreame_cleaning_time') || 0;
            const zoneName = this._lastZoneName || '';
            const zoneId = this._lastZoneId || '';
            const zoneFinishedCard = this.homey.flow.getDeviceTriggerCard('zone_cleaning_finished');
            zoneFinishedCard.trigger(this,
              { cleaned_area: area, cleaning_time: time, zone_name: zoneName },
              { zone_name: zoneName, zone_id: zoneId }
            ).catch(e => this.error('Zone cleaning finished trigger:', e));
            this._wasZoneCleaning = false;
            this._lastZoneName = null;
            this._lastZoneId = null;
          }
          if (this._wasCruisingPoint) {
            if (this._stopAfterWaypoint) {
              const api = this._getApi();
              api.callAction(this._did, this._bindDomain, ACTION.STOP.siid, ACTION.STOP.aiid)
                .then(() => this._diag('[WAYPOINT] Sent STOP — stop in place enabled', null, 'info'))
                .catch(e => this.error('Failed to stop at waypoint:', e));
            }
            this._fireWaypointArrivedTrigger();
          }
        }
        this._lastDreameStatus = value;
        if (STATUS_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_status', STATUS_REVERSE[value]).catch(this.error);
        }
        break;
      }

      case '4-7': // TASK_STATUS
        if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value.trim());
        if (Number.isFinite(value)) {
          this._lastTaskStatus = value;
          if (value !== 0 && this._customCleaningRestore === 'pending') this._setCustomCleaningRestore('active');
          // Deferred finish: the robot was already charging when the task completed
          if (value === 0 && this._wasCleaningSession
            && this.getCapabilityValue('vacuumcleaner_state') === 'charging') {
            this._diag('[TASK] Task completed while charging — firing cleaning finished', null, 'info');
            this._fireCleaningFinished();
          }
          // Task ended (finished or stopped)
          if (value === 0 && this._customCleaningRestore === 'active') this._restoreCustomizedCleaning();
        }
        if (TASK_STATUS_REVERSE[value] !== undefined) {
          await this.setCapabilityValue('dreame_task_status', TASK_STATUS_REVERSE[value]).catch(this.error);
        }
        break;

      case '4-53': // MOP_PAD_INSTALLED
        await this.setCapabilityValue('dreame_mop_pad_installed', !!value).catch(this.error);
        break;

      case '15-3': // DUST_COLLECTION availability
        if (DUST_COLLECTION_MAP[value] !== undefined) {
          await this.setCapabilityValue('dreame_dust_collection_available', DUST_COLLECTION_MAP[value]).catch(this.error);
        }
        break;

      case '12-1': // FIRST_CLEANING_DATE (read-only, not mapped)
        break;

      case '12-4': // TOTAL_CLEANED_AREA
        await this.setCapabilityValue('dreame_total_cleaned_area', value).catch(this.error);
        break;

      case '6-7': { // MULTI_FLOOR_MAP
        this._diag(`[FLOOR] MULTI_FLOOR_MAP property received: value=${value} (type=${typeof value})`, null, 'info');
        const wasMultiFloor = this._multiFloor;
        this._multiFloor = !!value;
        if (this._multiFloor !== wasMultiFloor) {
          this.setStoreValue('multiFloor', this._multiFloor).catch(this.error);
          this._diag(`[FLOOR] Multi-floor ${this._multiFloor ? 'enabled' : 'disabled'}`, null, 'info');
          if (this._multiFloor && !this.getStoreValue('floorMigrated')) {
            this._migrateToMultiFloor();
          }
        }
        break;
      }

      case '6-8': { // MAP_LIST
        if (!this.isMultiFloor()) break;
        this._diag(`[FLOOR] MAP_LIST raw value: ${String(value).substring(0, 200)}`, null, 'info');
        try {
          const mapListData = typeof value === 'string' ? JSON.parse(value) : value;
          const objectName = mapListData.object_name || mapListData.obj_name;
          if (objectName) {
            this._fetchMapList(objectName).catch(e => {
              this._diag(`[FLOOR] Map list fetch error: ${e.message}`, null, 'error');
            });
          }
        } catch (e) { this._diag(`[FLOOR] MAP_LIST parse error: ${e.message}`, null, 'error'); }
        break;
      }
    }
  }

  /**
   * Compute the optimal poll interval based on MQTT connection state and device activity.
   */
  _getOptimalPollInterval() {
    if (!this._mqttConnected) return POLL_FAST;

    // If MQTT connected but stale during cleaning, use fast polling
    const isCleaning = this.getCapabilityValue('vacuumcleaner_state') === 'cleaning';
    if (isCleaning && this._lastMqttMessage > 0 && (Date.now() - this._lastMqttMessage) > MQTT_STALE_MS) {
      return POLL_FAST;
    }

    return isCleaning ? POLL_ACTIVE : POLL_IDLE;
  }

  /**
   * Adjust polling interval dynamically. Called when MQTT state or device state changes.
   */
  _adjustPolling() {
    const optimal = this._getOptimalPollInterval();
    if (optimal !== this._currentPollInterval) {
      this._diag(`[MQTT:POLL] Interval changed: ${this._currentPollInterval}ms to ${optimal}ms`, null, 'debug');
      this._currentPollInterval = optimal;
      this.stopPolling();
      this._pollInterval = this.homey.setInterval(() => this._poll(), optimal);
    }
  }

  restartPolling() {
    this.stopPolling();

    this._currentPollInterval = this._getOptimalPollInterval();
    this._pollInterval = this.homey.setInterval(() => this._poll(), this._currentPollInterval);

    // Initial poll
    this._poll();
  }

  stopPolling() {
    if (this._pollInterval) {
      this.homey.clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
  }

  _forceRefresh() {
    this.homey.setTimeout(() => {
      this._forceNextPoll = true;
      this._poll();
    }, 3000);
  }

  async _poll() {
    // Skip poll if a command was recently sent (debounce), unless forced
    if (!this._forceNextPoll && Date.now() - this._lastCommandTime < COMMAND_DEBOUNCE_MS) {
      return;
    }
    this._forceNextPoll = false;

    try {
      const api = this.homey.app.getApi();
      if (!api) {
        return;
      }

      if (!api.accessToken) {
        await api.login();
      }

      const props = [
        PROP.STATE,
        PROP.ERROR,
        PROP.BATTERY,
        PROP.CLEANING_TIME,
        PROP.CLEANED_AREA,
        PROP.SUCTION_LEVEL,
        PROP.WATER_VOLUME,
        PROP.WATER_TANK,
        PROP.CLEANING_MODE,
        PROP.SELF_WASH_STATUS,
        PROP.CLEANING_PROGRESS,
        PROP.CARPET_BOOST,
        PROP.DND_ENABLED,
      ];

      // Advanced properties (skip if known unsupported)
      if (!this._unsupportedProps.has('4-50')) props.push(PROP.AUTO_SWITCH_SETTINGS);
      if (!this._unsupportedProps.has('28-5')) props.push(PROP.CLEANGENIUS_MODE);
      if (!this._unsupportedProps.has('4-58')) props.push(PROP.TASK_TYPE);

      // (Multi-floor probe moved to onInit — not affected by poll debounce)

      // Probeable toggle/enum/status properties (polled every cycle)
      const probeableEvery = [
        PROP.CHILD_LOCK, PROP.RESUME_CLEANING, PROP.TIGHT_MOPPING, PROP.SILENT_DRYING,
        PROP.CARPET_SENSITIVITY, PROP.CARPET_CLEANING, PROP.MOPPING_TYPE, PROP.MOP_WASH_LEVEL,
        PROP.DRYING_TIME, PROP.VOLUME, PROP.WATER_TEMPERATURE,
        PROP.AUTO_EMPTY_FREQUENCY, PROP.MOP_PRESSURE,
        PROP.CHARGING_STATUS, PROP.DRYING_PROGRESS, PROP.DRAINAGE_STATUS,
        PROP.DETERGENT_STATUS, PROP.HOT_WATER_STATUS, PROP.DOCK_CLEANING_STATUS,
        PROP.STATUS, PROP.TASK_STATUS,
      ];
      for (const p of probeableEvery) {
        const pk = `${p.siid}-${p.piid}`;
        if (!this._unsupportedProps.has(pk)) props.push(p);
      }

      // Poll consumables + dock sensors less frequently (every 12th cycle = ~60s)
      this._pollCycle = (this._pollCycle + 1) % 12;
      if (this._pollCycle === 1) {
        props.push(
          PROP.MAIN_BRUSH_LEFT,
          PROP.SIDE_BRUSH_LEFT,
          PROP.FILTER_LEFT,
          PROP.SENSOR_DIRTY_LEFT,
          PROP.AUTO_EMPTY_STATUS,
          PROP.LOW_WATER_WARNING,
        );

        // Shortcuts (polled infrequently)
        if (!this._unsupportedProps.has('4-48')) props.push(PROP.QUICK_COMMAND);

        // Multi-floor map list (polled infrequently, only when multi-floor enabled)
        if (this.isMultiFloor() && !this._unsupportedProps.has('6-39')) props.push(PROP.MAP_LIST);

        // Probeable consumables + dock sensors (skip if known unsupported)
        const probeableInfrequent = [
          PROP.MOP_PAD_LEFT, PROP.DUST_BAG_STATUS, PROP.CLEAN_WATER_TANK,
          PROP.DIRTY_WATER_TANK, PROP.FIRST_CLEANING_DATE, PROP.TOTAL_CLEANED_AREA,
          PROP.MOP_PAD_INSTALLED, PROP.DUST_COLLECTION,
        ];
        for (const p of probeableInfrequent) {
          const pk = `${p.siid}-${p.piid}`;
          if (!this._unsupportedProps.has(pk)) props.push(p);
        }

      }

      // Use cloud-cache endpoint (reads cached state, does NOT relay to device).
      // This prevents 80001 "device offline" errors and "Manual docking" issues
      // that occur when relay-based polling interferes with active cleaning.
      // Exception: the one-time capability probe must use the relay — the cloud
      // cache returns error codes for cache misses on supported properties, which
      // wrongly marked features as unsupported. The probe waits until the device
      // is not cleaning so the relay cannot interfere with an active run.
      const probing = !this._probeComplete
        && this.getCapabilityValue('vacuumcleaner_state') !== 'cleaning';
      const results = probing
        ? await api.getProperties(this._did, this._bindDomain, props)
        : await api.getPropertiesFromCloud(this._did, props);

      if (!Array.isArray(results)) {
        this.error('Unexpected poll result:', results);
        return;
      }

      for (const r of results) {
        if (r.code !== undefined && r.code !== 0) {
          // Track unsupported properties (code -2) — only trusted from the relay probe
          if (r.code === -2 && probing) {
            const propKey = `${r.siid}-${r.piid}`;
            this._unsupportedProps.add(propKey);
          }
          continue;
        }

        const key = `${r.siid}-${r.piid}`;
        await this._applyProperty(key, r.value);
      }

      // Complete probe and save unsupported props (only after a relay probe pass ran)
      if (probing && !this._probeComplete) {
        this._probeComplete = true;
        await this.setStoreValue('probeComplete', true);
        await this.setStoreValue('unsupportedProps', [...this._unsupportedProps]);

        // Remove capabilities for unsupported features
        if (this._unsupportedProps.has('4-50')) {
          // AUTO_SWITCH_SETTINGS not supported = no CleanGenius or route
          if (this.hasCapability('dreame_cleangenius')) await this.removeCapability('dreame_cleangenius');
          if (this.hasCapability('dreame_cleaning_route')) await this.removeCapability('dreame_cleaning_route');
          if (this.hasCapability('dreame_mop_wash_frequency')) await this.removeCapability('dreame_mop_wash_frequency');
        }
        if (this._unsupportedProps.has('28-5')) {
          // No CleanGenius mode support (handled via flow cards only)
        }

        // Detect mop_pad_lifting: device has combo dock (self-wash base + auto-empty base)
        // Matches Tasshack device.py update_static_properties:
        // self_wash_base = SELF_WASH_BASE_STATUS (4-25), auto_empty = DUST_COLLECTION (15-3),
        // plus the r2216 model special case.
        // Never downgrade an earlier true: the cloud-cache endpoint returns error codes for
        // cache misses on supported props, so a probe here can misread a combo dock as absent
        // (that overwrote the runtime grouped-mode detection and re-swapped modes on L20 Ultra).
        const hasSelfWash = !this._unsupportedProps.has('4-25');
        const hasAutoEmpty = !this._unsupportedProps.has('15-3') || !this._unsupportedProps.has('15-5');
        const model = this.getStoreValue('model') || '';
        const detected = (hasSelfWash && hasAutoEmpty) || model.includes('r2216');
        this._mopPadLifting = this._mopPadLifting || detected;
        await this.setStoreValue('mopPadLifting', this._mopPadLifting);
        this._diag(`[PROBE] mopPadLifting=${this._mopPadLifting} (selfWash=${hasSelfWash}, autoEmpty=${hasAutoEmpty}, model=${model})`);

        // Remove probeable capabilities for unsupported props
        for (const [propKey, capName] of Object.entries(PROP_TO_CAPABILITY)) {
          if (this._unsupportedProps.has(propKey) && this.hasCapability(capName)) {
            await this.removeCapability(capName);
          }
        }
      }

      // Mark device available after successful poll
      if (!this.getAvailable()) {
        await this.setAvailable();
      }
    } catch (err) {
      this.error('Poll failed:', err.message);

      if (err.message.includes('401') || err.message.includes('Authentication') || err.message.includes('Login failed')) {
        await this.setUnavailable('Authentication failed. Use Repair to reconnect.');
      }
    }
  }

  // Capability listeners

  async _onOnOff(value) {
    if (value) {
      await this._onVacuumState('cleaning');
    } else {
      await this._onVacuumState('docked');
    }
  }

  async _startCleaning() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();

    // Apply configured cleaning mode, suction and water volume before starting
    const mode = this.getCapabilityValue('dreame_cleaning_mode');
    const suction = this.getCapabilityValue('dreame_suction_level');
    const water = this.getCapabilityValue('dreame_water_volume');
    const propsToSet = [];
    if (mode && CLEANING_MODE_MAP[mode] !== undefined) {
      // On mop_pad_lifting devices, swap wire values 0↔2
      let modeValue = CLEANING_MODE_MAP[mode];
      modeValue = this._swapModes(modeValue);
      if (this._isGroupedMode && this._groupedModeRaw !== undefined) {
        const grouped = splitGroupedMode(this._groupedModeRaw, this._mopPadLifting);
        modeValue = combineGroupedMode(modeValue, grouped.washFreq, grouped.waterLevel);
      }
      propsToSet.push({ siid: PROP.CLEANING_MODE.siid, piid: PROP.CLEANING_MODE.piid, value: modeValue });
    }
    if (suction && SUCTION_MAP[suction] !== undefined) {
      propsToSet.push({ siid: PROP.SUCTION_LEVEL.siid, piid: PROP.SUCTION_LEVEL.piid, value: SUCTION_MAP[suction] });
    }
    if (water && WATER_VOLUME_MAP[water] !== undefined) {
      propsToSet.push({ siid: PROP.WATER_VOLUME.siid, piid: PROP.WATER_VOLUME.piid, value: WATER_VOLUME_MAP[water] });
    }
    if (propsToSet.length > 0) {
      await api.setProperties(this._did, this._bindDomain, propsToSet).catch(e => this.error('Pre-start set props:', e));
    }
    await api.callAction(this._did, this._bindDomain, ACTION.START.siid, ACTION.START.aiid);

    // Instant feedback
    await this.setCapabilityValue('vacuumcleaner_state', 'cleaning').catch(this.error);
    await this.setCapabilityValue('onoff', true).catch(this.error);
    this._forceRefresh();
  }

  _isIdle() {
    const state = this.getCapabilityValue('vacuumcleaner_state');
    return state !== 'cleaning';
  }

  async _onVacuumState(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();

    switch (value) {
      case 'cleaning':
        await this._startCleaning();
        return; // _startCleaning handles feedback + refresh
      case 'stopped':
        await api.callAction(this._did, this._bindDomain, ACTION.PAUSE.siid, ACTION.PAUSE.aiid);
        await this.setCapabilityValue('onoff', false).catch(this.error);
        break;
      case 'docked':
      case 'charging':
        await api.callAction(this._did, this._bindDomain, ACTION.CHARGE.siid, ACTION.CHARGE.aiid);
        await this.setCapabilityValue('onoff', false).catch(this.error);
        break;
    }

    this._forceRefresh();
  }

  async _onSuctionLevel(value) {
    await this.setSuctionLevel(value);
    this._forceRefresh();
  }

  async _onCleaningMode(value) {
    await this.setCleaningMode(value);
    this._forceRefresh();
  }

  async _onWaterVolume(value) {
    await this.setWaterVolume(value);
    this._forceRefresh();
  }

  // Public command methods (used by flow cards)

  async _disableCleanGeniusIfActive() {
    if (!this.hasCapability('dreame_cleangenius')) return;
    const currentCG = this.getCapabilityValue('dreame_cleangenius');
    if (currentCG && currentCG !== 'off') {
      await this._setAutoSwitchProperty('SmartHost', 0);
      await this.setCapabilityValue('dreame_cleangenius', 'off').catch(this.error);
      this._diag('[CG] Auto-disabled CleanGenius — user set manual mode', null, 'info');
    }
  }

  async setSuctionLevel(level) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const dreameValue = SUCTION_MAP[level];

    if (dreameValue === undefined) {
      throw new Error(`Invalid suction level: ${level}`);
    }

    await this._disableCleanGeniusIfActive();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.SUCTION_LEVEL.siid, piid: PROP.SUCTION_LEVEL.piid, value: dreameValue },
    ]);

    await this.setCapabilityValue('dreame_suction_level', level);
  }

  async setCleaningMode(mode) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const dreameValue = CLEANING_MODE_MAP[mode];

    if (dreameValue === undefined) {
      throw new Error(`Invalid cleaning mode: ${mode}`);
    }

    await this._disableCleanGeniusIfActive();

    // On mop_pad_lifting devices, swap wire values 0↔2 (sweeping↔sweeping_and_mopping)
    let wireValue = this._swapModes(dreameValue);

    let valueToSend = wireValue;
    // If device uses grouped mode, preserve wash frequency and water level
    if (this._isGroupedMode && this._groupedModeRaw !== undefined) {
      const grouped = splitGroupedMode(this._groupedModeRaw, this._mopPadLifting);
      valueToSend = combineGroupedMode(wireValue, grouped.washFreq, grouped.waterLevel);
    }

    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CLEANING_MODE.siid, piid: PROP.CLEANING_MODE.piid, value: valueToSend },
    ]);

    await this.setCapabilityValue('dreame_cleaning_mode', mode);
  }

  async setWaterVolume(volume) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const dreameValue = WATER_VOLUME_MAP[volume];

    if (dreameValue === undefined) {
      throw new Error(`Invalid water volume: ${volume}`);
    }

    await this._disableCleanGeniusIfActive();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.WATER_VOLUME.siid, piid: PROP.WATER_VOLUME.piid, value: dreameValue },
    ]);

    await this.setCapabilityValue('dreame_water_volume', volume);
  }

  async locate() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.callAction(this._did, this._bindDomain, ACTION.LOCATE.siid, ACTION.LOCATE.aiid);
  }

  // Auto-switch settings helper (writes JSON key-value to siid:4, piid:50)
  /**
   * Apply the Sweeping ↔ Sweeping & Mopping wire-value swap when applicable.
   * "auto" follows combo-dock detection (Tasshack behavior); "normal"/"swapped"
   * override it for units whose firmware uses the other convention (forum #108).
   */
  _swapModes(value) {
    const pref = this.getSetting('cleaning_mode_swap') || 'auto';
    const swap = pref === 'swapped' || (pref === 'auto' && this._mopPadLifting);
    return swap ? swapMopPadLiftingMode(value) : value;
  }

  /**
   * Update the dock state capability and fire the trigger, only on actual change.
   */
  async _updateDockState(dockState) {
    const previous = this.getCapabilityValue('dreame_dock_cleaning_status');
    if (previous === dockState) return;
    await this.setCapabilityValue('dreame_dock_cleaning_status', dockState).catch(this.error);
    const dockLabel = dockState.charAt(0).toUpperCase() + dockState.slice(1);
    this.homey.flow.getDeviceTriggerCard('dock_state_changed')
      .trigger(this, { state: dockLabel }, { state: dockState }).catch(e => this.error('Dock state trigger:', e));
  }

  async _setAutoSwitchProperty(key, value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const payload = JSON.stringify({ k: key, v: value });
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.AUTO_SWITCH_SETTINGS.siid, piid: PROP.AUTO_SWITCH_SETTINGS.piid, value: payload },
    ]);
  }

  async _onCleanGenius(value) {
    const dreameValue = CLEANGENIUS_MAP[value];
    if (dreameValue === undefined) throw new Error(`Invalid CleanGenius level: ${value}`);
    await this._setAutoSwitchProperty('SmartHost', dreameValue);
    await this.setCapabilityValue('dreame_cleangenius', value);

    // Auto-start: selecting Routine or Deep while idle starts cleaning
    if (dreameValue > 0 && this._isIdle()) {
      await this._startCleaning();
    }
  }

  async setCleanGenius(level) {
    const dreameValue = CLEANGENIUS_MAP[level];
    if (dreameValue === undefined) throw new Error(`Invalid CleanGenius level: ${level}`);
    await this._setAutoSwitchProperty('SmartHost', dreameValue);
    if (this.hasCapability('dreame_cleangenius')) {
      await this.setCapabilityValue('dreame_cleangenius', level);
    }
  }

  async setCleanGeniusMode(method) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const dreameValue = CLEANGENIUS_MODE_MAP[method];
    if (dreameValue === undefined) throw new Error(`Invalid CleanGenius mode: ${method}`);

    // The method only takes effect while CleanGenius is active — the device keeps
    // reporting Vacuum & Mop otherwise (forum #77/#91). Enable Routine Cleaning first
    // when it is off so the card always has a visible effect.
    const cgLevel = this.hasCapability('dreame_cleangenius') ? this.getCapabilityValue('dreame_cleangenius') : null;
    if (cgLevel === 'off') {
      this._diag('[CLEANGENIUS] Enabling CleanGenius (routine) before setting method', null, 'info');
      await this.setCleanGenius('routine');
    }

    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CLEANGENIUS_MODE.siid, piid: PROP.CLEANGENIUS_MODE.piid, value: dreameValue },
    ]);
  }

  async _onCleaningRoute(value) {
    await this.setCleaningRoute(value);
    this._forceRefresh();
  }

  async setCleaningRoute(route) {
    const dreameValue = CLEANING_ROUTE_MAP[route];
    if (dreameValue === undefined) throw new Error(`Invalid cleaning route: ${route}`);
    await this._setAutoSwitchProperty('CleanRoute', dreameValue);
    if (this.hasCapability('dreame_cleaning_route')) {
      await this.setCapabilityValue('dreame_cleaning_route', route);
    }
  }

  async _onMopWashFrequency(value) {
    await this.setMopWashFrequency(value);
    this._forceRefresh();
  }

  async setMopWashFrequency(frequency) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const freqValue = MOP_WASH_FREQ_MAP[frequency];
    if (freqValue === undefined) throw new Error(`Invalid mop wash frequency: ${frequency}`);

    // Mop wash frequency is encoded in byte1 of the grouped cleaning mode value (siid:4, piid:23)
    // When idle, device reports 4-23=0 so _isGroupedMode may be false — construct from current caps
    let mode, waterLevel;
    if (this._isGroupedMode && this._groupedModeRaw !== undefined) {
      const grouped = splitGroupedMode(this._groupedModeRaw, this._mopPadLifting);
      mode = grouped.mode;
      waterLevel = grouped.waterLevel;
    } else {
      const currentMode = this.getCapabilityValue('dreame_cleaning_mode');
      // Convert enum to wire value: need swap for mop_pad_lifting devices
      let modeEnum = (currentMode && CLEANING_MODE_MAP[currentMode] !== undefined) ? CLEANING_MODE_MAP[currentMode] : 2;
      mode = this._swapModes(modeEnum);
      const currentWater = this.getCapabilityValue('dreame_water_volume');
      waterLevel = (currentWater && WATER_VOLUME_MAP[currentWater] !== undefined) ? WATER_VOLUME_MAP[currentWater] : 2;
    }

    const newValue = combineGroupedMode(mode, freqValue, waterLevel);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CLEANING_MODE.siid, piid: PROP.CLEANING_MODE.piid, value: newValue },
    ]);
    this._groupedModeRaw = newValue;
    this._isGroupedMode = true;

    if (this.hasCapability('dreame_mop_wash_frequency')) {
      await this.setCapabilityValue('dreame_mop_wash_frequency', frequency);
    }
  }

  getRooms() {
    const lang = this._getLanguage();
    return (this._rooms || []).map(room => ({ ...room, name: getRoomName(room, lang) }));
  }


  _getLanguage() {
    try {
      return this.homey.i18n.getLanguage() || 'en';
    } catch {
      return 'en';
    }
  }

  /**
   * Extract robot position from a 6-1 frame header + detect current room from stored full map.
   * P-frames have sparse pixel data so we look up the segment from the stored I-frame/rism map.
   */
  _extractRobotPosition(raw) {
    try {
      let mapStr = String(raw).replace(/_/g, '/').replace(/-/g, '+');
      if (mapStr.includes(',')) mapStr = mapStr.split(',')[0];
      let buf = Buffer.from(mapStr, 'base64');
      try { buf = zlib.inflateSync(buf); } catch { try { buf = zlib.inflateRawSync(buf); } catch { return; } }
      if (buf.length < MAP_HEADER_SIZE) return;

      const rX = buf.readInt16LE(5);
      const rY = buf.readInt16LE(7);
      if (rX === 32767 || rY === 32767) {
        this._robotPositionRaw = null;
        this._robotCurrentRoomId = null;
        return;
      }
      this._robotPositionRaw = { rX, rY };

      // Detect room from stored FULL map (not P-frame which has sparse pixels)
      this._detectCurrentRoom(rX, rY);
    } catch { /* ignore parse errors on individual frames */ }
  }

  /**
   * Detect the room where the charging dock is located and set dreame_current_room.
   * Reads charger position (bytes 11-14) from the stored map's outer header.
   */
  _detectChargerRoom() {
    try {
      const mapRaw = this.getStoreValue('mapRawBase64');
      if (!mapRaw) return;
      let mapStr = mapRaw;
      if (mapStr.includes(',')) mapStr = mapStr.split(',')[0];
      let buf = Buffer.from(mapStr, 'base64');
      try { buf = zlib.inflateSync(buf); } catch { try { buf = zlib.inflateRawSync(buf); } catch { return; } }
      if (buf.length < MAP_HEADER_SIZE) return;

      const cX = buf.readInt16LE(11);
      const cY = buf.readInt16LE(13);
      if (cX === 32767 || cY === 32767) return;

      // Set robot position to charger so the blue dot snaps to dock on the map
      this._robotPositionRaw = { rX: cX, rY: cY };
      // Look up room from rism using charger coords
      this._detectCurrentRoom(cX, cY);
    } catch { /* ignore */ }
  }

  /**
   * Decode and cache the rism saved map pixel data for room lookups.
   * Called when mapRawBase64 changes (new 6-3 download).
   */
  _cacheRismPixels() {
    this._rismCache = null;
    try {
      const mapRaw = this.getStoreValue('mapRawBase64');
      if (!mapRaw) return;
      const model = this.getStoreValue('model') || '';

      let buf = Buffer.from(mapRaw, 'base64');
      try { buf = zlib.inflateSync(buf); } catch { try { buf = zlib.inflateRawSync(buf); } catch { return; } }
      if (buf.length < MAP_HEADER_SIZE) return;

      const outerW = buf.readInt16LE(19);
      const outerH = buf.readInt16LE(21);
      const jsonStart = MAP_HEADER_SIZE + outerW * outerH;
      if (jsonStart >= buf.length) return;
      const outerJson = JSON.parse(buf.slice(jsonStart).toString('utf8'));
      if (!outerJson.rism) return;

      let rismBuf = Buffer.from(outerJson.rism, 'base64');
      const encKey = this.getStoreValue('mapEncryptionKey');
      if (encKey) {
        try {
          const DEVICE_KEY_IV = {
            'dreame.vacuum.r2228o': '6YDSMSVwXMFZacVo', 'dreame.vacuum.r2233': '6YDSMSVwXMFZacVo',
            'dreame.vacuum.r2205': 'NRwnBj5FsNPgBNbT', 'dreame.vacuum.r2228': 'NRwnBj5FsNPgBNbT',
            'dreame.vacuum.r2253w': 'NRwnBj5FsNPgBNbT', 'dreame.vacuum.r2449a': 'NRwnBj5FsNPgBNbT',
          };
          const iv = DEVICE_KEY_IV[model] || 'NRwnBj5FsNPgBNbT';
          const keyHash = crypto.createHash('sha256').update(encKey).digest('hex').slice(0, 32);
          const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHash, 'utf8'), Buffer.from(iv, 'utf8'));
          rismBuf = Buffer.concat([decipher.update(rismBuf), decipher.final()]);
        } catch { return; }
      }
      try { rismBuf = zlib.inflateSync(rismBuf); } catch { try { rismBuf = zlib.inflateRawSync(rismBuf); } catch { return; } }
      if (rismBuf.length < MAP_HEADER_SIZE) return;

      const width = rismBuf.readInt16LE(19);
      const height = rismBuf.readInt16LE(21);
      const left = rismBuf.readInt16LE(23);
      const top = rismBuf.readInt16LE(25);
      const gridSize = rismBuf.readInt16LE(17);
      if (gridSize <= 0 || width <= 0 || height <= 0) return;

      this._rismCache = { buf: rismBuf, width, height, left, top, gridSize };
    } catch { /* ignore */ }
  }

  /**
   * Detect which room the robot is in using cached rism pixel data.
   * Runs on every P-frame (~3s during cleaning) so must be fast.
   */
  _detectCurrentRoom(rX, rY) {
    try {
      if (!this._rismCache) this._cacheRismPixels();
      const c = this._rismCache;
      if (!c) return;

      const { buf: rismBuf, width, height, left, top, gridSize } = c;

      const px = Math.round((rX - left) / gridSize);
      const py = Math.round((rY - top) / gridSize);
      if (px < 0 || px >= width || py < 0 || py >= height) return;

      const pi = MAP_HEADER_SIZE + (py * width + px);
      if (pi >= rismBuf.length) return;

      const pixel = rismBuf[pi];
      // Saved map: segId = pixel & 0x3F
      const segId = pixel & 0x3F;
      if (segId > 0 && segId < 61 && segId !== this._robotCurrentRoomId) {
        const prevRoomId = this._robotCurrentRoomId;
        this._robotCurrentRoomId = segId;
        const room = this.getRooms().find(r => r.id === segId);
        const name = room ? room.name : `Room ${segId}`;
        this.setCapabilityValue('dreame_current_room', name).catch(this.error);

        // Fire per-room triggers on live room entry/exit, but only for cleans not
        // started via Homey cards (those fire from the card path with the exact room
        // list). Covers cleans started from the Dreame app or its schedules (GH #51).
        if (this._cleaningRoomIds.length === 0
          && this.getCapabilityValue('vacuumcleaner_state') === 'cleaning') {
          if (prevRoomId != null) this._fireRoomFinishedForRoom(prevRoomId);
          this._fireRoomStartedTriggers([segId]);
        }
      }
    } catch { /* ignore */ }
  }

  _fireRoomFinishedForRoom(roomId) {
    const room = this.getRooms().find(r => r.id === roomId);
    const roomName = room ? room.name : `Room ${roomId}`;
    const state = { room_id: roomId };
    this.homey.flow.getDeviceTriggerCard('room_cleaning_finished')
      .trigger(this, { room_name: roomName }, state)
      .catch(e => this.error('Room finish trigger:', e));
    this.homey.flow.getDeviceTriggerCard('room_cleaning_finished_by_id')
      .trigger(this, { room_name: roomName, room_id: String(roomId) }, state)
      .catch(e => this.error('Room finish by-id trigger:', e));
  }

  /**
   * Get robot position converted to the rendered map's pixel coordinate system.
   * The rendered map uses the rism (saved map) header for left/top/gridSize/width/height.
   */
  getRobotPosition() {
    if (!this._robotPositionRaw) return null;
    try {
      // Decode the stored map to get the rendered coordinate system
      const mapRaw = this.getStoreValue('mapRawBase64');
      if (!mapRaw) return null;
      const model = this.getStoreValue('model') || '';
      const header = this._getRenderedMapHeader(mapRaw, model);
      if (!header) return null;

      const { rX, rY } = this._robotPositionRaw;
      const px = Math.round((rX - header.left) / header.gridSize);
      const py = header.height - 1 - Math.round((rY - header.top) / header.gridSize);
      // Clamp to map bounds
      if (px < 0 || px >= header.width || py < 0 || py >= header.height) return null;
      // Include current room info
      const roomId = this._robotCurrentRoomId;
      let roomName = null;
      if (roomId && this._rooms) {
        const room = this.getRooms().find(r => r.id === roomId);
        if (room) roomName = room.name;
      }
      return { x: px, y: py, roomId, roomName };
    } catch {
      return null;
    }
  }

  /**
   * Get the header params (gridSize, width, height, left, top) of the rendered map.
   * Prefers rism (saved map) since that's what _renderMapPixels uses.
   */
  _getRenderedMapHeader(raw, model) {
    try {
      let mapStr = String(raw);
      let aesKey = null;
      if (mapStr.includes(',')) {
        const parts = mapStr.split(',');
        mapStr = parts[0];
        aesKey = parts[1];
      }
      mapStr = mapStr.replace(/_/g, '/').replace(/-/g, '+');
      let buf = Buffer.from(mapStr, 'base64');
      if (aesKey) {
        try {
          const keyHash = crypto.createHash('sha256').update(aesKey).digest('hex').substring(0, 32);
          const modelIv = getMapIvForModel(model);
          const iv = modelIv ? Buffer.from(modelIv, 'utf8') : Buffer.alloc(16, 0);
          const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHash, 'utf8'), iv);
          decipher.setAutoPadding(true);
          buf = Buffer.concat([decipher.update(buf), decipher.final()]);
        } catch {
          buf = Buffer.from(mapStr, 'base64');
        }
      }
      try { buf = zlib.inflateSync(buf); } catch { try { buf = zlib.inflateRawSync(buf); } catch { return null; } }
      if (buf.length < MAP_HEADER_SIZE) return null;

      const width = buf.readInt16LE(19);
      const height = buf.readInt16LE(21);
      const imageSize = MAP_HEADER_SIZE + (width * height);
      if (buf.length <= imageSize) return { gridSize: buf.readInt16LE(17), width, height, left: buf.readInt16LE(23), top: buf.readInt16LE(25) };

      // Check for rism — the rendered map prefers it
      const jsonStr = buf.slice(imageSize).toString('utf8');
      const dataJson = JSON.parse(jsonStr);
      if (dataJson.rism) {
        let rismStr = String(dataJson.rism).replace(/_/g, '/').replace(/-/g, '+');
        let rismBuf = Buffer.from(rismStr, 'base64');
        if (aesKey) {
          try {
            const keyHash = crypto.createHash('sha256').update(aesKey).digest('hex').substring(0, 32);
            const modelIv = getMapIvForModel(model);
            const iv = modelIv ? Buffer.from(modelIv, 'utf8') : Buffer.alloc(16, 0);
            const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHash, 'utf8'), iv);
            decipher.setAutoPadding(true);
            rismBuf = Buffer.concat([decipher.update(rismBuf), decipher.final()]);
          } catch {
            rismBuf = Buffer.from(rismStr, 'base64');
          }
        }
        try { rismBuf = zlib.inflateSync(rismBuf); } catch { try { rismBuf = zlib.inflateRawSync(rismBuf); } catch { return null; } }
        if (rismBuf.length >= MAP_HEADER_SIZE) {
          const rW = rismBuf.readInt16LE(19);
          const rH = rismBuf.readInt16LE(21);
          if (rW > 2 && rH > 2) {
            return { gridSize: rismBuf.readInt16LE(17), width: rW, height: rH, left: rismBuf.readInt16LE(23), top: rismBuf.readInt16LE(25) };
          }
        }
      }
      return { gridSize: buf.readInt16LE(17), width, height, left: buf.readInt16LE(23), top: buf.readInt16LE(25) };
    } catch {
      return null;
    }
  }

  isStuck() {
    return this._isStuck || false;
  }

  getOperationalState() {
    return this._operationalState || 'idle';
  }

  _fireRoomStartedTriggers(roomIds) {
    const triggerCard = this.homey.flow.getDeviceTriggerCard('room_cleaning_started');
    const triggerByIdCard = this.homey.flow.getDeviceTriggerCard('room_cleaning_started_by_id');
    for (const roomId of roomIds) {
      const room = this.getRooms().find(r => r.id === roomId);
      const roomName = room ? room.name : `Room ${roomId}`;
      const tokens = { room_name: roomName, room_id: String(roomId) };
      const state = { room_id: roomId };
      triggerCard.trigger(this, { room_name: roomName }, state)
        .catch(e => this.error('Room start trigger:', e));
      triggerByIdCard.trigger(this, tokens, state)
        .catch(e => this.error('Room start by-id trigger:', e));
    }
  }

  _fireRoomFinishedTriggers() {
    const triggerCard = this.homey.flow.getDeviceTriggerCard('room_cleaning_finished');
    const triggerByIdCard = this.homey.flow.getDeviceTriggerCard('room_cleaning_finished_by_id');
    for (const roomId of this._cleaningRoomIds) {
      const room = this.getRooms().find(r => r.id === roomId);
      const roomName = room ? room.name : `Room ${roomId}`;
      const tokens = { room_name: roomName, room_id: String(roomId) };
      const state = { room_id: roomId };
      triggerCard.trigger(this, { room_name: roomName }, state)
        .catch(e => this.error('Room finish trigger:', e));
      triggerByIdCard.trigger(this, tokens, state)
        .catch(e => this.error('Room finish by-id trigger:', e));
    }
    this._cleaningRoomIds = [];
  }

  /**
   * Check if the vacuum is currently cleaning a specific room.
   */
  isCleaningRoom(roomId) {
    const state = this.getCapabilityValue('vacuumcleaner_state');
    if (state !== 'cleaning') return false;
    return this._cleaningRoomIds.includes(roomId);
  }

  async startRoomCleaning(roomId, repeats, suction, water, mode, { keepCleanGenius = false } = {}) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const suctionValue = SUCTION_MAP[suction] !== undefined ? SUCTION_MAP[suction] : 1;
    const waterValue = WATER_VOLUME_MAP[water] !== undefined ? WATER_VOLUME_MAP[water] : 2;
    const repeatCount = Math.max(1, Math.min(3, repeats || 1));

    // Customized cleaning and CleanGenius would override the card's mode/suction/water
    // (forum #79/#80)
    if (!keepCleanGenius) {
      await this._disableCleanGeniusIfActive();
      await this._suspendCustomizedCleaning();
    }

    const cleanlist = [[roomId, repeatCount, suctionValue, waterValue, 1]];
    const params = JSON.stringify({ selects: cleanlist });

    // Track cleaning rooms for condition/trigger cards
    this._cleaningRoomIds = [roomId];

    await this._startSegmentCleaning(api, params, mode);

    this._fireRoomStartedTriggers([roomId]);
  }

  async _startSegmentCleaning(api, params, mode) {
    try {
      if (mode && CLEANING_MODE_MAP[mode] !== undefined) {
        await this.setCleaningMode(mode);
      }
      await api.callAction(this._did, this._bindDomain, ACTION.START_CUSTOM.siid, ACTION.START_CUSTOM.aiid, [
        { piid: 1, value: 18 },
        { piid: 10, value: params },
      ]);
    } catch (error) {
      if (this._customCleaningRestore === 'pending') await this._restoreCustomizedCleaning();
      throw error;
    }
  }

  async _onCarpetBoost(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CARPET_BOOST.siid, piid: PROP.CARPET_BOOST.piid, value: value ? 1 : 0 },
    ]);
  }

  async _onDnd(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.DND_ENABLED.siid, piid: PROP.DND_ENABLED.piid, value: value ? 1 : 0 },
    ]);
  }

  // Toggle capability listeners

  async _onChildLock(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CHILD_LOCK.siid, piid: PROP.CHILD_LOCK.piid, value: value ? 1 : 0 },
    ]);
  }

  async _onResumeCleaning(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.RESUME_CLEANING.siid, piid: PROP.RESUME_CLEANING.piid, value: value ? 1 : 0 },
    ]);
  }

  async _onTightMopping(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.TIGHT_MOPPING.siid, piid: PROP.TIGHT_MOPPING.piid, value: value ? 1 : 0 },
    ]);
  }

  async _onSilentDrying(value) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.SILENT_DRYING.siid, piid: PROP.SILENT_DRYING.piid, value: value ? 1 : 0 },
    ]);
  }

  // Enum capability listeners

  async _onCarpetSensitivity(value) {
    await this.setCarpetSensitivity(value);
    this._forceRefresh();
  }

  async _onCarpetCleaning(value) {
    await this.setCarpetCleaning(value);
    this._forceRefresh();
  }

  async _onMopWashLevel(value) {
    await this.setMopWashLevel(value);
    this._forceRefresh();
  }

  async _onDryingTime(value) {
    await this.setDryingTime(value);
    this._forceRefresh();
  }

  async _onVolume(value) {
    await this.setVolume(value);
    this._forceRefresh();
  }

  async _onWaterTemperature(value) {
    await this.setWaterTemperature(value);
    this._forceRefresh();
  }

  async _onAutoEmptyFrequency(value) {
    await this.setAutoEmptyFrequency(value);
    this._forceRefresh();
  }

  async _onMoppingType(value) {
    await this.setMoppingType(value);
    this._forceRefresh();
  }

  async _onMopPressure(value) {
    await this.setMopPressure(value);
    this._forceRefresh();
  }

  // Public command methods for new settings

  async setCarpetSensitivity(sensitivity) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = CARPET_SENSITIVITY_MAP[sensitivity];
    if (value === undefined) throw new Error(`Invalid carpet sensitivity: ${sensitivity}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CARPET_SENSITIVITY.siid, piid: PROP.CARPET_SENSITIVITY.piid, value },
    ]);
    await this.setCapabilityValue('dreame_carpet_sensitivity', sensitivity);
  }

  async setCarpetCleaning(mode) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = CARPET_CLEANING_MAP[mode];
    if (value === undefined) throw new Error(`Invalid carpet cleaning mode: ${mode}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CARPET_CLEANING.siid, piid: PROP.CARPET_CLEANING.piid, value },
    ]);
    await this.setCapabilityValue('dreame_carpet_cleaning', mode);
  }

  async setMoppingType(type) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = MOPPING_TYPE_MAP[type];
    if (value === undefined) throw new Error(`Invalid mopping type: ${type}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.MOPPING_TYPE.siid, piid: PROP.MOPPING_TYPE.piid, value },
    ]);
    await this.setCapabilityValue('dreame_mopping_type', type);
  }

  async setMopWashLevel(level) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = MOP_WASH_LEVEL_MAP[level];
    if (value === undefined) throw new Error(`Invalid mop wash level: ${level}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.MOP_WASH_LEVEL.siid, piid: PROP.MOP_WASH_LEVEL.piid, value },
    ]);
    await this.setCapabilityValue('dreame_mop_wash_level', level);
  }

  async setDryingTime(hours) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.DRYING_TIME.siid, piid: PROP.DRYING_TIME.piid, value: hours },
    ]);
    await this.setCapabilityValue('dreame_drying_time', hours);
  }

  async setVolume(volume) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.VOLUME.siid, piid: PROP.VOLUME.piid, value: volume },
    ]);
    await this.setCapabilityValue('dreame_volume', volume);
  }

  async setWaterTemperature(temp) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = WATER_TEMP_MAP[temp];
    if (value === undefined) throw new Error(`Invalid water temperature: ${temp}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.WATER_TEMPERATURE.siid, piid: PROP.WATER_TEMPERATURE.piid, value },
    ]);
    await this.setCapabilityValue('dreame_water_temperature', temp);
  }

  async setAutoEmptyFrequency(frequency) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = AUTO_EMPTY_FREQ_MAP[frequency];
    if (value === undefined) throw new Error(`Invalid auto empty frequency: ${frequency}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.AUTO_EMPTY_FREQUENCY.siid, piid: PROP.AUTO_EMPTY_FREQUENCY.piid, value },
    ]);
    await this.setCapabilityValue('dreame_auto_empty_frequency', frequency);
  }

  async setMopPressure(pressure) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const value = MOP_PRESSURE_MAP[pressure];
    if (value === undefined) throw new Error(`Invalid mop pressure: ${pressure}`);
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.MOP_PRESSURE.siid, piid: PROP.MOP_PRESSURE.piid, value },
    ]);
    await this.setCapabilityValue('dreame_mop_pressure', pressure);
  }

  // Multi-room cleaning

  async startMultiRoomCleaning(roomIds, repeats, suction, water, { mode = null, keepCleanGenius = false } = {}) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    const suctionValue = SUCTION_MAP[suction] !== undefined ? SUCTION_MAP[suction] : 1;
    const waterValue = WATER_VOLUME_MAP[water] !== undefined ? WATER_VOLUME_MAP[water] : 2;
    const repeatCount = Math.max(1, Math.min(3, repeats || 1));

    // Customized cleaning and CleanGenius would override the card's mode/suction/water
    // (forum #79/#80)
    if (!keepCleanGenius) {
      await this._disableCleanGeniusIfActive();
      await this._suspendCustomizedCleaning();
    }

    const cleanlist = roomIds.map(id => [id, repeatCount, suctionValue, waterValue, 1]);
    const params = JSON.stringify({ selects: cleanlist });

    // Track cleaning rooms for condition/trigger cards
    this._cleaningRoomIds = [...roomIds];

    // Sets the cleaning mode first if specified (e.g. vacuum-only room cleaning)
    await this._startSegmentCleaning(api, params, mode);

    this._fireRoomStartedTriggers(roomIds);
  }

  // Simple room cleaning (use current device settings, incl. CleanGenius if active)
  async startRoomCleaningSimple(roomId) {
    const suction = this.getCapabilityValue('dreame_suction_level') || 'standard';
    const water = this.getCapabilityValue('dreame_water_volume') || 'medium';
    await this.startRoomCleaning(roomId, 1, suction, water, null, { keepCleanGenius: true });
  }

  async startMultiRoomCleaningSimple(roomIds) {
    const suction = this.getCapabilityValue('dreame_suction_level') || 'standard';
    const water = this.getCapabilityValue('dreame_water_volume') || 'medium';
    await this.startMultiRoomCleaning(roomIds, 1, suction, water, { keepCleanGenius: true });
  }

  // Shortcuts
  getShortcuts() {
    return this._shortcuts || [];
  }

  async startShortcut(shortcutId) {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.callAction(this._did, this._bindDomain, ACTION.START_CUSTOM.siid, ACTION.START_CUSTOM.aiid, [
      { piid: 1, value: 25 },
      { piid: 10, value: String(shortcutId) },
    ]);
    this._diag(`[SHORTCUT] Started shortcut ${shortcutId}`, null, 'info');
  }

  // ── Multi-floor support ──

  isMultiFloor() {
    // Device capability AND user setting (forum request: allow disabling multi-floor management)
    if (this.getSetting('multi_floor_enabled') === false) return false;
    return this._multiFloor || false;
  }

  getCurrentMapId() {
    return this._currentMapId || null;
  }

  getFloorList() {
    if (!this.isMultiFloor()) return [];
    return Object.values(this._floorMaps).map(f => ({ mapId: f.mapId, name: f.name }));
  }

  getFloorRooms(mapId) {
    const floor = this._floorMaps[mapId];
    const lang = this._getLanguage();
    return floor ? (floor.rooms || []).map(room => ({ ...room, name: getRoomName(room, lang) })) : [];
  }

  getFloorZones(mapId) {
    return this._floorZones[mapId] || [];
  }

  getFloorWaypoints(mapId) {
    return this._floorWaypoints[mapId] || [];
  }

  async switchFloor(mapId) {
    if (!this.isMultiFloor()) throw new Error('Multi-floor not supported or disabled on this device');
    if (!this._floorMaps[mapId]) throw new Error(`Floor ${mapId} not found`);

    // Send floor switch command (Tasshack: update_map_data({"sm": {}, "mapid": map_id}))
    const api = this._getApi();
    await api.callAction(this._did, this._bindDomain, ACTION.UPDATE_MAP_DATA.siid, ACTION.UPDATE_MAP_DATA.aiid, [
      { piid: PROP.MAP_EXTEND_DATA.piid, value: JSON.stringify({ sm: {}, mapid: mapId }) },
    ]);
    this._diag(`[FLOOR] Switched to floor ${mapId} (${this._floorMaps[mapId].name})`, null, 'info');
    await this._activateFloor(mapId);
  }

  async _activateFloor(mapId) {
    const floor = this._floorMaps[mapId];
    if (!floor) return;

    this._currentMapId = mapId;
    this._rooms = floor.rooms || [];
    this._zones = this._floorZones[mapId] || [];
    this._waypoints = this._floorWaypoints[mapId] || [];

    await this.setStoreValue('currentMapId', mapId);
    await this.setStoreValue('rooms', this._rooms);
    await this.setStoreValue('zones', this._zones);
    await this.setStoreValue('waypoints', this._waypoints);
    if (floor.mapObjectName) await this.setStoreValue('mapObjectName', floor.mapObjectName);
    this._rismCache = null; // invalidate for _detectCurrentRoom

    // Load saved map base64 for this floor (stored per-floor by _fetchMapList)
    let savedMapRaw = this.getStoreValue(`floorMapRaw_${mapId}`);
    if (savedMapRaw) {
      await this.setStoreValue('mapRawBase64', savedMapRaw);
      savedMapRaw = null; // free for GC
    }
  }

  /**
   * One-time relay-based probe for MULTI_FLOOR_MAP property (siid 6, piid 7).
   * Cloud-cache endpoint doesn't include map service (siid 6), so we use relay.
   */
  async _probeMultiFloor() {
    const api = this._getApi();
    this._diag(`[FLOOR] Probing MULTI_FLOOR_MAP + MAP_LIST via relay...`, null, 'info');
    const results = await api.getProperties(this._did, this._bindDomain, [PROP.MULTI_FLOOR_MAP, PROP.MAP_LIST]);
    this._diag(`[FLOOR] Probe results: ${JSON.stringify(results).substring(0, 300)}`, null, 'info');
    if (Array.isArray(results)) {
      for (const r of results) {
        const key = `${r.siid}-${r.piid}`;
        if (r.code === 0 || r.code === undefined) {
          await this._applyProperty(key, r.value);
        } else {
          this._diag(`[FLOOR] Property ${key} not supported (code=${r.code})`, null, 'info');
        }
      }
    }
  }

  /**
   * One-time migration: promote flat room/zone/waypoint stores into per-floor structure.
   */
  async _migrateToMultiFloor() {
    const mapId = this._currentMapId || 0;
    this._diag(`[FLOOR] Migrating to multi-floor, current mapId=${mapId}`, null, 'info');

    if (!this._floorMaps[mapId]) {
      this._floorMaps[mapId] = {
        mapId,
        name: 'Floor 1',
        rooms: this._rooms || [],
        mapObjectName: this.getStoreValue('mapObjectName') || '',
      };
    }
    this._floorZones[mapId] = this._zones || [];
    this._floorWaypoints[mapId] = this._waypoints || [];

    await this.setStoreValue('floorMaps', this._floorMaps);
    await this.setStoreValue('floorZones', this._floorZones);
    await this.setStoreValue('floorWaypoints', this._floorWaypoints);
    await this.setStoreValue('currentMapId', mapId);
    await this.setStoreValue('floorMigrated', true);
    this._diag(`[FLOOR] Migration complete`, null, 'info');
  }

  /**
   * Fetch and parse the map list cloud object to discover all floors.
   * The cloud object contains: { mapstr: [{name, map, angle, ...}], curr_id: number }
   */
  async _fetchMapList(objectName) {
    const api = this._getApi();
    const model = this.getStoreValue('model') || '';
    const buffer = await api.getMapData(this._did, objectName, model);
    const json = JSON.parse(buffer.toString('utf8'));

    const savedMaps = json.mapstr || [];
    const currentId = json.curr_id;
    const modelIv = getMapIvForModel(model);
    const lang = this._getLanguage();

    // Build discovered IDs first (before we null entry.map for GC)
    const discoveredIds = new Set();
    for (const entry of savedMaps) {
      if (entry.map) {
        const mid = extractMapId(entry.map, null, modelIv);
        if (mid != null) discoveredIds.add(mid);
      }
    }

    let changed = false;
    for (let i = 0; i < savedMaps.length; i++) {
      const entry = savedMaps[i];
      const rawMap = entry.map;
      if (!rawMap) continue;

      const mapId = extractMapId(rawMap, null, modelIv);
      if (mapId == null) { entry.map = null; continue; }

      const name = (entry.name && entry.name.trim()) || `Floor ${Object.keys(this._floorMaps).length + 1}`;

      if (!this._floorMaps[mapId]) {
        const rooms = parseMapRooms(rawMap, null, null, modelIv, lang);
        this._floorMaps[mapId] = { mapId, name, rooms, mapObjectName: entry.mapobj || '' };
        this.setStoreValue(`floorMapRaw_${mapId}`, rawMap).catch(this.error);
        changed = true;
      } else {
        if (entry.name && entry.name.trim() && this._floorMaps[mapId].name !== name) {
          this._floorMaps[mapId].name = name;
          changed = true;
        }
        if (!this._floorMaps[mapId].rooms || this._floorMaps[mapId].rooms.length === 0) {
          const rooms = parseMapRooms(rawMap, null, null, modelIv, lang);
          if (rooms.length > 0) { this._floorMaps[mapId].rooms = rooms; changed = true; }
        }
        if (entry.mapobj && !this._floorMaps[mapId].mapObjectName) {
          this._floorMaps[mapId].mapObjectName = entry.mapobj;
          changed = true;
        }
        // Only re-store map if not already persisted
        if (!this.getStoreValue(`floorMapRaw_${mapId}`)) {
          this.setStoreValue(`floorMapRaw_${mapId}`, rawMap).catch(this.error);
        }
      }

      entry.map = null; // free large base64 string for GC

      if (!this._floorZones[mapId]) this._floorZones[mapId] = [];
      if (!this._floorWaypoints[mapId]) this._floorWaypoints[mapId] = [];
    }
    for (const existingId of Object.keys(this._floorMaps)) {
      const id = parseInt(existingId, 10);
      if (!discoveredIds.has(id)) {
        delete this._floorMaps[id];
        delete this._floorZones[id];
        delete this._floorWaypoints[id];
        changed = true;
      }
    }

    if (changed) {
      await this.setStoreValue('floorMaps', this._floorMaps);
      await this.setStoreValue('floorZones', this._floorZones);
      await this.setStoreValue('floorWaypoints', this._floorWaypoints);
    }

    // Track selected floor
    const floorNames = Object.values(this._floorMaps).map(f => `${f.mapId}:"${f.name}"`).join(', ');
    this._diag(`[FLOOR] Final floors: [${floorNames}], curr_id=${currentId}, currentMapId=${this._currentMapId}`, null, 'info');

    if (currentId != null && this._floorMaps[currentId] && this._currentMapId !== currentId) {
      this._currentMapId = currentId;
      await this._activateFloor(currentId);
    }
  }

  // ── Zone/Waypoint CRUD ──

  // Zone CRUD (stored flat in device store, mirrors active floor for multi-floor)
  getZones() {
    return this._zones || [];
  }

  async saveZone(zone) {
    if (!zone.id) {
      zone.id = `zone_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    }
    this._zones.push(zone);
    await this.setStoreValue('zones', this._zones);
    if (this._multiFloor && this._currentMapId != null) {
      this._floorZones[this._currentMapId] = this._zones;
      this.setStoreValue('floorZones', this._floorZones).catch(this.error);
    }
    this._diag(`[ZONE] Saved zone: ${zone.name} (${zone.id})`, null, 'info');
    return zone;
  }

  async deleteZone(zoneId) {
    this._zones = this._zones.filter(z => z.id !== zoneId);
    await this.setStoreValue('zones', this._zones);
    if (this._multiFloor && this._currentMapId != null) {
      this._floorZones[this._currentMapId] = this._zones;
      this.setStoreValue('floorZones', this._floorZones).catch(this.error);
    }
    this._diag(`[ZONE] Deleted zone: ${zoneId}`, null, 'info');
  }

  // Zone cleaning
  async startZoneCleaning(zones, repeats, suction, water, zoneName, zoneId, stopAfter) {
    this._lastCommandTime = Date.now();
    this._lastZoneName = zoneName || null;
    this._lastZoneId = zoneId || null;
    this._stopAfterZone = !!stopAfter;
    const api = this._getApi();
    const suctionValue = suction && SUCTION_MAP[suction] !== undefined
      ? SUCTION_MAP[suction]
      : (SUCTION_MAP[this.getCapabilityValue('dreame_suction_level')] || 1);
    const waterValue = water && WATER_VOLUME_MAP[water] !== undefined
      ? WATER_VOLUME_MAP[water]
      : (WATER_VOLUME_MAP[this.getCapabilityValue('dreame_water_volume')] || 2);
    const repeatCount = Math.max(1, Math.min(3, repeats || 1));

    const cleanlist = zones.map(z => [
      Math.round(z[0]), Math.round(z[1]), Math.round(z[2]), Math.round(z[3]),
      repeatCount, suctionValue, waterValue,
    ]);
    const params = JSON.stringify({ areas: cleanlist }).replace(/ /g, '');

    await api.callAction(this._did, this._bindDomain, ACTION.START_CUSTOM.siid, ACTION.START_CUSTOM.aiid, [
      { piid: 1, value: 19 },
      { piid: 10, value: params },
    ]);
    this._diag(`[ZONE] Zone cleaning started: ${zones.length} zones`, null, 'info');
  }

  // Waypoint CRUD (stored in device store)
  getWaypoints() {
    return this._waypoints || [];
  }

  async saveWaypoint(wp) {
    if (!wp.id) {
      wp.id = `wp_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    }
    this._waypoints.push(wp);
    await this.setStoreValue('waypoints', this._waypoints);
    if (this._multiFloor && this._currentMapId != null) {
      this._floorWaypoints[this._currentMapId] = this._waypoints;
      this.setStoreValue('floorWaypoints', this._floorWaypoints).catch(this.error);
    }
    this._diag(`[WAYPOINT] Saved waypoint: ${wp.name} (${wp.id})`, null, 'info');
    return wp;
  }

  async deleteWaypoint(wpId) {
    this._waypoints = this._waypoints.filter(w => w.id !== wpId);
    await this.setStoreValue('waypoints', this._waypoints);
    if (this._multiFloor && this._currentMapId != null) {
      this._floorWaypoints[this._currentMapId] = this._waypoints;
      this.setStoreValue('floorWaypoints', this._floorWaypoints).catch(this.error);
    }
    this._diag(`[WAYPOINT] Deleted waypoint: ${wpId}`, null, 'info');
  }

  // Navigate to waypoint using tiny zone (avoids camera/monitoring mode entirely)
  // Matches Tasshack's fallback: switch to sweeping+quiet, tiny zone, restore after
  async navigateToWaypoint(x, y, waypointName, waypointId, stopAfter) {
    this._lastCommandTime = Date.now();
    this._lastWaypointName = waypointName || null;
    this._lastWaypointId = waypointId || null;
    this._wasCruisingPoint = true;
    this._stopAfterWaypoint = !!stopAfter;
    const api = this._getApi();
    const rx = Math.round(x);
    const ry = Math.round(y);
    const size = 50; // ~1 grid cell

    // Save current settings to restore after arrival
    this._savedWaypointSettings = {
      mode: this.getCapabilityValue('dreame_cleaning_mode'),
      suction: this.getCapabilityValue('dreame_suction_level'),
    };

    // Switch to sweeping-only + quiet suction (no mopping, minimal noise)
    const sweepingWire = this._swapModes(0);
    let modeValue = sweepingWire;
    if (this._isGroupedMode && this._groupedModeRaw !== undefined) {
      const grouped = splitGroupedMode(this._groupedModeRaw, this._mopPadLifting);
      modeValue = combineGroupedMode(sweepingWire, grouped.washFreq, grouped.waterLevel);
    }
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.CLEANING_MODE.siid, piid: PROP.CLEANING_MODE.piid, value: modeValue },
      { siid: PROP.SUCTION_LEVEL.siid, piid: PROP.SUCTION_LEVEL.piid, value: 0 },
    ]).catch(e => this._diag(`[WAYPOINT] Failed to set sweeping+quiet: ${e.message}`, null, 'warning'));

    // Send tiny zone clean — suction 0 (quiet), water 1 (low)
    const params = JSON.stringify({
      areas: [[rx - size, ry - size, rx + size, ry + size, 1, 0, 1]],
    }).replace(/ /g, '');

    this._diag(`[WAYPOINT] Navigating to ${waypointName} (${rx}, ${ry}) via tiny zone (sweeping+quiet)`, null, 'info');
    await api.callAction(this._did, this._bindDomain, ACTION.START_CUSTOM.siid, ACTION.START_CUSTOM.aiid, [
      { piid: 1, value: 19 },
      { piid: 10, value: params },
    ]);
  }

  _fireWaypointArrivedTrigger() {
    const wpName = this._lastWaypointName || '';
    const wpId = this._lastWaypointId || '';
    const card = this.homey.flow.getDeviceTriggerCard('waypoint_arrived');
    card.trigger(this, { waypoint_name: wpName }, { waypoint_name: wpName, waypoint_id: wpId })
      .catch(e => this.error('Waypoint arrived trigger:', e));
    this._wasCruisingPoint = false;
    this._lastWaypointName = null;
    this._lastWaypointId = null;

    // Restore cleaning mode + suction after waypoint navigation
    this._restoreWaypointSettings();
  }

  _restoreWaypointSettings() {
    const saved = this._savedWaypointSettings;
    if (!saved) return;
    this._savedWaypointSettings = null;
    const api = this._getApi();
    const propsToRestore = [];
    if (saved.mode && CLEANING_MODE_MAP[saved.mode] !== undefined) {
      let modeValue = CLEANING_MODE_MAP[saved.mode];
      modeValue = this._swapModes(modeValue);
      if (this._isGroupedMode && this._groupedModeRaw !== undefined) {
        const grouped = splitGroupedMode(this._groupedModeRaw, this._mopPadLifting);
        modeValue = combineGroupedMode(modeValue, grouped.washFreq, grouped.waterLevel);
      }
      propsToRestore.push({ siid: PROP.CLEANING_MODE.siid, piid: PROP.CLEANING_MODE.piid, value: modeValue });
    }
    if (saved.suction && SUCTION_MAP[saved.suction] !== undefined) {
      propsToRestore.push({ siid: PROP.SUCTION_LEVEL.siid, piid: PROP.SUCTION_LEVEL.piid, value: SUCTION_MAP[saved.suction] });
    }
    if (propsToRestore.length > 0) {
      api.setProperties(this._did, this._bindDomain, propsToRestore)
        .then(() => this._diag('[WAYPOINT] Restored cleaning mode + suction', null, 'info'))
        .catch(e => this.error('Failed to restore settings after waypoint:', e));
    }
  }

  // Warning/dock actions

  async clearWarning() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.callAction(this._did, this._bindDomain, ACTION.CLEAR_WARNING.siid, ACTION.CLEAR_WARNING.aiid);
  }

  async startDraining() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    // Tasshack start_self_wash_base("7,1"): parameter goes in CLEANING_PROPERTIES (4-10)
    await api.callAction(this._did, this._bindDomain, ACTION.START_WASHING.siid, ACTION.START_WASHING.aiid, [
      { piid: 10, value: '7,1' },
    ]);
  }

  async startStationCleaning() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    // Tasshack start_station_cleaning → start_self_wash_base("5,1"): cleans the dock wash board
    await api.callAction(this._did, this._bindDomain, ACTION.START_WASHING.siid, ACTION.START_WASHING.aiid, [
      { piid: 10, value: '5,1' },
    ]);
    this._diag('[DOCK] Station (washboard) cleaning started', null, 'info');
  }

  async startSelfClean() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.SELF_WASH_BASE.siid, piid: PROP.SELF_WASH_BASE.piid, value: 1 },
    ]);
  }

  async startDrying() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.setProperties(this._did, this._bindDomain, [
      { siid: PROP.SELF_WASH_BASE.siid, piid: PROP.SELF_WASH_BASE.piid, value: 2 },
    ]);
  }

  async startAutoEmpty() {
    this._lastCommandTime = Date.now();
    const api = this._getApi();
    await api.callAction(this._did, this._bindDomain, ACTION.START_AUTO_EMPTY.siid, ACTION.START_AUTO_EMPTY.aiid);
  }

  async resetConsumable(siid, aiid) {
    const api = this._getApi();
    await api.callAction(this._did, this._bindDomain, siid, aiid);
  }

  _checkConsumable(name, percentage) {
    const threshold = this.getSetting('consumable_threshold') || 10;
    if (percentage <= threshold && !this._consumableLowNotified[name]) {
      this._consumableLowNotified[name] = true;
      const card = this.homey.flow.getDeviceTriggerCard('consumable_low');
      card.trigger(this, { consumable: name, percentage }).catch(e => this.error('Consumable trigger:', e));
    } else if (percentage > threshold) {
      this._consumableLowNotified[name] = false;
    }
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    if (changedKeys.includes('poll_interval') || changedKeys.includes('adaptive_polling')) {
      this.restartPolling();
    }

    if (changedKeys.includes('country')) {
      const api = this.homey.app.getApi();
      if (api) {
        api.country = newSettings.country;
      }
    }

    if (changedKeys.includes('multi_floor_enabled') && newSettings.multi_floor_enabled && this._multiFloor) {
      // Re-enabled: refresh the map list so floors are up to date
      this._requestMapViaMqtt().catch(this.error);
    }
  }

  onDeleted() {
    this.stopPolling();
    this._stopMapRefreshTimer();
    this._stopTokenRefreshTimer();
    this._cancelMqttRetryTimer();
    this._cancelMqttRestartTimer();
    if (this._mapResponseTimeout) {
      this.homey.clearTimeout(this._mapResponseTimeout);
      this._mapResponseTimeout = null;
    }
    // Only remove our listeners — don't disconnect the shared MQTT singleton
    // (other devices may still be using it; app.onUninit() handles disconnect)
    this._removeMqttListeners();
  }

}

module.exports = DreameVacuumDevice;
