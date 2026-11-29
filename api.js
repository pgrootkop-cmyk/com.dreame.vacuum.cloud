'use strict';

/**
 * App web API used by the settings page. The widget APIs in widgets/<id>/api.js
 * delegate to these handlers, so all input validation lives in this file.
 *
 * Every `did` may be the Dreame DID (settings page) or the Homey device UUID
 * (widgets). homey.app resolves both (Contract A).
 */

const crypto = require('crypto');

// ── Allowed values (Contract A) ──────────────────────────────────────────────

const CLEANING_MODES = ['sweeping', 'mopping', 'sweeping_and_mopping', 'mopping_after_sweeping'];
const ROOM_CLEAN_MODES = ['room_default', 'current', ...CLEANING_MODES];
const HOME_CLEAN_MODES = ['current', ...CLEANING_MODES];
const SUCTION_LEVELS = ['quiet', 'standard', 'strong', 'turbo'];
const WATER_LEVELS = ['low', 'medium', 'high'];
const REPEATS = [1, 2, 3];
const COMMANDS = ['pause', 'resume', 'stop', 'dock', 'locate'];
const COLOR_SCHEMES = ['dreame_light', 'dreame_dark', 'mijia_light', 'mijia_dark', 'grayscale'];
const DEFAULT_COLOR_SCHEME = 'dreame_light';
const ACTIVE_STATES = ['cleaning', 'spot_cleaning'];

const NAME_MAX = 40;
const MAX_ROOMS_PER_CLEAN = 64;
const COORD_LIMIT = 100000; // robot coordinates in mm: far beyond any real floor plan
const PIXEL_LIMIT = 10000; // rendered-map pixels

// ── Errors ───────────────────────────────────────────────────────────────────

// User-readable, translatable error (keys under api.errors in /locales). `code` is the key.
function fail(homey, key, tokens) {
  const fullKey = `api.errors.${key}`;
  let message;
  try {
    message = homey.__(fullKey, tokens);
  } catch (err) {
    message = null;
  }
  const error = new Error(typeof message === 'string' && message && message !== fullKey ? message : key);
  error.code = key;
  return error;
}

// ── Input parsing ────────────────────────────────────────────────────────────

function requireBody(homey, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(homey, 'invalidRequest');
  return body;
}

function requireDid(homey, value) {
  const did = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof did !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(did)) throw fail(homey, 'missingDevice');
  return did;
}

// Read-only routes keep the legacy fallback: no did means the first vacuum.
function optionalDid(homey, value) {
  if (value === undefined || value === null || value === '') return undefined;
  return requireDid(homey, value);
}

function toInteger(value, min, max) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function optionalMapId(homey, value) {
  if (value === undefined || value === null || value === '') return null;
  const mapId = toInteger(value, 0, Number.MAX_SAFE_INTEGER);
  if (mapId === null) throw fail(homey, 'invalidFloor');
  return mapId;
}

function requireMapId(homey, value) {
  const mapId = optionalMapId(homey, value);
  if (mapId === null) throw fail(homey, 'invalidFloor');
  return mapId;
}

function parseRoomId(homey, value) {
  const id = toInteger(value, 1, 9999);
  if (id === null) throw fail(homey, 'invalidRoom');
  return id;
}

function parseRoomIds(homey, value) {
  if (!Array.isArray(value) || value.length === 0) throw fail(homey, 'noRoomsSelected');
  if (value.length > MAX_ROOMS_PER_CLEAN) throw fail(homey, 'invalidRoom');
  return [...new Set(value.map((v) => parseRoomId(homey, v)))];
}

function parseEnum(homey, value, allowed, fallback, errorKey) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!allowed.includes(value)) throw fail(homey, errorKey);
  return value;
}

// Strip control characters and collapse whitespace.
function cleanText(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseName(homey, value) {
  const name = typeof value === 'string' ? cleanText(value) : '';
  if (!name || name.length > NAME_MAX) throw fail(homey, 'invalidName', { max: NAME_MAX });
  return name;
}

// Room alias: '' (or null) clears it.
function parseAlias(homey, value) {
  if (value === null) return '';
  if (typeof value !== 'string') throw fail(homey, 'invalidName', { max: NAME_MAX });
  const alias = cleanText(value);
  if (alias.length > NAME_MAX) throw fail(homey, 'invalidName', { max: NAME_MAX });
  return alias;
}

function parseBool(homey, value) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw fail(homey, 'invalidSetting');
}

function parseRepeats(homey, value) {
  if (value === undefined || value === null || value === '') return null;
  const repeats = toInteger(value, REPEATS[0], REPEATS[REPEATS.length - 1]);
  if (repeats === null) throw fail(homey, 'invalidSetting');
  return repeats;
}

// Full defaults object: missing keys mean "use current setting" (null).
function parseDefaults(homey, value) {
  if (value === null) return { mode: null, suction: null, water: null, repeats: null };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(homey, 'invalidSetting');
  return {
    mode: parseEnum(homey, value.mode, CLEANING_MODES, null, 'invalidSetting'),
    suction: parseEnum(homey, value.suction, SUCTION_LEVELS, null, 'invalidSetting'),
    water: parseEnum(homey, value.water, WATER_LEVELS, null, 'invalidSetting'),
    repeats: parseRepeats(homey, value.repeats),
  };
}

function parseNumbers(value, count, min, max) {
  if (!Array.isArray(value) || value.length !== count) return null;
  const out = [];
  for (const v of value) {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return null;
    out.push(Math.round(n));
  }
  return out;
}

function newId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

// Whitelisted zone: { id, name, coords: [x0, y0, x1, y1], pixelCoords? }. The id is always generated here.
function parseZone(homey, zone) {
  if (!zone || typeof zone !== 'object' || Array.isArray(zone)) throw fail(homey, 'invalidZone');
  const name = parseName(homey, zone.name);
  const c = parseNumbers(zone.coords, 4, -COORD_LIMIT, COORD_LIMIT);
  if (!c) throw fail(homey, 'invalidZone');
  const coords = [Math.min(c[0], c[2]), Math.min(c[1], c[3]), Math.max(c[0], c[2]), Math.max(c[1], c[3])];
  if (coords[0] === coords[2] || coords[1] === coords[3]) throw fail(homey, 'invalidZone');
  const out = { id: newId('zone'), name, coords };
  if (zone.pixelCoords !== undefined && zone.pixelCoords !== null) {
    const p = parseNumbers(zone.pixelCoords, 4, 0, PIXEL_LIMIT);
    if (!p) throw fail(homey, 'invalidZone');
    out.pixelCoords = [Math.min(p[0], p[2]), Math.min(p[1], p[3]), Math.max(p[0], p[2]), Math.max(p[1], p[3])];
  }
  return out;
}

// Whitelisted waypoint: { id, name, coords: [x, y], pixelCoords? }. The id is always generated here.
function parseWaypoint(homey, wp) {
  if (!wp || typeof wp !== 'object' || Array.isArray(wp)) throw fail(homey, 'invalidWaypoint');
  const name = parseName(homey, wp.name);
  const coords = parseNumbers(wp.coords, 2, -COORD_LIMIT, COORD_LIMIT);
  if (!coords) throw fail(homey, 'invalidWaypoint');
  const out = { id: newId('wp'), name, coords };
  if (wp.pixelCoords !== undefined && wp.pixelCoords !== null) {
    const p = parseNumbers(wp.pixelCoords, 2, 0, PIXEL_LIMIT);
    if (!p) throw fail(homey, 'invalidWaypoint');
    out.pixelCoords = p;
  }
  return out;
}

function parseItemId(homey, value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw fail(homey, 'invalidRequest');
  return value;
}

function normalizeColorScheme(value) {
  if (typeof value !== 'string') return DEFAULT_COLOR_SCHEME;
  // Accepts contract ids ('dreame_dark') and the map widget's legacy setting values ('Dreame Dark').
  const id = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return COLOR_SCHEMES.includes(id) ? id : DEFAULT_COLOR_SCHEME;
}

// ── Devices ──────────────────────────────────────────────────────────────────

async function findDevice(homey, did) {
  const device = await homey.app._findVacuumDevice(did);
  if (!device) throw fail(homey, 'deviceNotFound');
  return device;
}

function isMultiFloor(device) {
  return typeof device.isMultiFloor === 'function' && device.isMultiFloor();
}

// Zones and waypoints are stored for the robot's active floor only.
function assertActiveFloor(homey, device, mapId) {
  if (mapId === null || !isMultiFloor(device)) return;
  const current = typeof device.getCurrentMapId === 'function' ? device.getCurrentMapId() : null;
  if (current !== null && mapId !== current) throw fail(homey, 'notActiveFloor');
}

// ── VacuumData compatibility ─────────────────────────────────────────────────
// Fills Contract A fields from raw capability values when the backend does not provide them,
// so the UI never has to guess. Fields the backend does provide are passed through unchanged.

const LEGACY_CONSUMABLES = [
  ['main_brush', 'dreame_main_brush_left', 'Main brush'],
  ['side_brush', 'dreame_side_brush_left', 'Side brush'],
  ['filter', 'dreame_filter_left', 'Filter'],
  ['mop_pad', 'dreame_mop_pad_left', 'Mop pad'],
  ['sensor', 'dreame_sensor_dirty_left', 'Sensors'],
];

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stateFromCapabilities(caps) {
  const error = caps.dreame_error;
  return {
    vacuum: caps.vacuumcleaner_state || null,
    operational: null,
    operationalLabel: null,
    battery: numberOrNull(caps.measure_battery),
    charging: caps.vacuumcleaner_state === 'charging',
    error: typeof error === 'string' && error && error !== 'None' ? error : null,
    warning: null,
    currentRoomId: null,
    currentRoom: typeof caps.dreame_current_room === 'string' && caps.dreame_current_room ? caps.dreame_current_room : null,
    cleanedArea: numberOrNull(caps.dreame_cleaned_area),
    cleaningTime: numberOrNull(caps.dreame_cleaning_time),
    progress: numberOrNull(caps.dreame_cleaning_progress),
    paused: false,
  };
}

function supportsFromCapabilities(caps) {
  const hasMode = caps.dreame_cleaning_mode !== undefined;
  const hasWater = caps.dreame_water_volume !== undefined;
  return {
    mop: hasMode || hasWater,
    cleaningModes: hasMode ? CLEANING_MODES.slice() : ['sweeping'],
    suctionLevels: caps.dreame_suction_level !== undefined ? SUCTION_LEVELS.slice() : [],
    waterLevels: hasWater ? WATER_LEVELS.slice() : [],
    maxSuction: false,
    perRoomSettings: true,
    resume: true,
  };
}

function consumablesFromCapabilities(caps) {
  return LEGACY_CONSUMABLES
    .filter(([, cap]) => numberOrNull(caps[cap]) !== null)
    .map(([key, cap, name]) => ({
      key, name, percent: caps[cap], hoursLeft: null, low: caps[cap] <= 10,
    }));
}

function normalizeRoom(room, mapId) {
  const defaults = room.defaults || {};
  return {
    ...room,
    mapId: room.mapId !== undefined ? room.mapId : mapId,
    name: room.name != null ? String(room.name) : String(room.id),
    originalName: room.originalName != null ? String(room.originalName) : (room.name != null ? String(room.name) : ''),
    hidden: !!room.hidden,
    defaults: {
      mode: defaults.mode || null,
      suction: defaults.suction || null,
      water: defaults.water || null,
      repeats: defaults.repeats || null,
    },
  };
}

function normalizeVacuumData(data) {
  if (!data || typeof data !== 'object') return data;
  const caps = data.capabilities || {};
  const multiFloor = !!data.isMultiFloor;
  const currentMapId = data.currentMapId !== undefined ? data.currentMapId : null;
  const supports = { ...supportsFromCapabilities(caps), ...(data.supports || {}) };
  if (!Array.isArray(supports.cleaningModes)) supports.cleaningModes = [];
  if (!Array.isArray(supports.suctionLevels)) supports.suctionLevels = [];
  if (!Array.isArray(supports.waterLevels)) supports.waterLevels = [];
  return {
    ...data,
    capabilities: caps,
    state: { ...stateFromCapabilities(caps), ...(data.state || {}) },
    supports,
    consumables: Array.isArray(data.consumables) ? data.consumables : consumablesFromCapabilities(caps),
    isMultiFloor: multiFloor,
    currentMapId,
    rooms: (Array.isArray(data.rooms) ? data.rooms : []).map((r) => normalizeRoom(r, multiFloor ? currentMapId : null)),
    floors: multiFloor && Array.isArray(data.floors)
      ? data.floors.map((f) => ({
        ...f,
        current: f.current !== undefined ? !!f.current : f.mapId === currentMapId,
        rooms: (Array.isArray(f.rooms) ? f.rooms : []).map((r) => normalizeRoom(r, f.mapId)),
      }))
      : [],
    shortcuts: Array.isArray(data.shortcuts) ? data.shortcuts : [],
  };
}

function isTaskActive(state) {
  return !!state && (ACTIVE_STATES.includes(state.vacuum) || state.paused === true);
}

// ── Short-lived cache for map renders and robot positions ───────────────────
// Every open widget and settings page polls these; each call costs a full map decode on Homey (07a F15).
// Concurrent and closely spaced requests share one result.

const RENDER_TTL_MS = 10000;
const POSITION_TTL_MS = 2000;
const CACHE_MAX_ENTRIES = 12;
const cache = new Map();

function dropEntry(key, entry) {
  if (cache.get(key) !== entry) return;
  clearTimeout(entry.timer);
  cache.delete(key);
}

function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit) return hit.promise;
  const entry = { promise: Promise.resolve().then(producer), timer: null };
  cache.set(key, entry);
  // Entries remove themselves, so a rendered map (~1 MB) is not kept after its TTL.
  entry.timer = setTimeout(() => dropEntry(key, entry), ttl);
  if (typeof entry.timer.unref === 'function') entry.timer.unref();
  entry.promise.catch(() => dropEntry(key, entry)); // never cache failures
  if (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    dropEntry(oldest, cache.get(oldest));
  }
  return entry.promise;
}

function invalidateCache() {
  for (const [key, entry] of cache) dropEntry(key, entry);
}

// Runs an app action, logs failures and passes the user-readable error on.
async function runAction(homey, label, fn) {
  try {
    const result = await fn();
    return result === undefined || result === null ? { ok: true } : result;
  } catch (err) {
    homey.app.log(`[API] ${label} failed: ${err && err.message}`);
    throw err;
  }
}

// ── Handlers ─────────────────────────────────────────────────────────────────

module.exports = {
  async getVacuumData({ homey }) {
    const list = await homey.app.getVacuumData();
    return Array.isArray(list) ? list.map(normalizeVacuumData) : [];
  },

  // One vacuum (settings polling and widgets). Widgets pass { nullIfMissing: true } as the second argument
  // and get null for a vacuum that was removed, so they can ask the user to select it again.
  async getDevice({ homey, query }, { nullIfMissing = false } = {}) {
    const did = optionalDid(homey, query && query.did);
    const device = await homey.app._findVacuumDevice(did);
    if (!device) {
      if (nullIfMissing) return null;
      throw fail(homey, 'deviceNotFound');
    }
    return normalizeVacuumData(await homey.app.getVacuumDataForDevice(device));
  },

  // View-only: renders the cached map of mapId (or the active floor). Never switches the robot's map.
  async getRenderedMap({ homey, query }) {
    const q = query || {};
    const did = optionalDid(homey, q.did);
    const colorScheme = normalizeColorScheme(q.colorScheme);
    const mapId = optionalMapId(homey, q.mapId);
    const key = `map|${did || ''}|${colorScheme}|${mapId === null ? '' : mapId}`;
    return cached(key, RENDER_TTL_MS, () => homey.app.getRenderedMap(did, colorScheme, mapId));
  },

  async getRobotPosition({ homey, query }) {
    const did = optionalDid(homey, query && query.did);
    return cached(`pos|${did || ''}`, POSITION_TTL_MS, () => homey.app.getRobotPosition(did));
  },

  async getRooms({ homey, query }) {
    const device = await homey.app._findVacuumDevice(optionalDid(homey, query && query.did));
    if (!device) return [];
    return device.getRooms();
  },

  async getZones({ homey, query }) {
    const q = query || {};
    const device = await homey.app._findVacuumDevice(optionalDid(homey, q.did));
    if (!device) return [];
    const mapId = optionalMapId(homey, q.mapId);
    if (mapId !== null && isMultiFloor(device)) return device.getFloorZones(mapId);
    return device.getZones();
  },

  async saveZone({ homey, body }) {
    const b = requireBody(homey, body);
    const device = await findDevice(homey, requireDid(homey, b.did));
    assertActiveFloor(homey, device, optionalMapId(homey, b.mapId));
    const zone = parseZone(homey, b.zone);
    return runAction(homey, 'saveZone', () => device.saveZone(zone));
  },

  async deleteZone({ homey, query }) {
    const q = query || {};
    const device = await findDevice(homey, requireDid(homey, q.did));
    assertActiveFloor(homey, device, optionalMapId(homey, q.mapId));
    const zoneId = parseItemId(homey, q.zoneId);
    await runAction(homey, 'deleteZone', () => device.deleteZone(zoneId));
    return { ok: true };
  },

  // GET variant of deleteZone (the settings page cannot send DELETE reliably).
  async deleteZoneGet(args) {
    return module.exports.deleteZone(args);
  },

  async getWaypoints({ homey, query }) {
    const q = query || {};
    const device = await homey.app._findVacuumDevice(optionalDid(homey, q.did));
    if (!device) return [];
    const mapId = optionalMapId(homey, q.mapId);
    if (mapId !== null && isMultiFloor(device)) return device.getFloorWaypoints(mapId);
    return device.getWaypoints();
  },

  async saveWaypoint({ homey, body }) {
    const b = requireBody(homey, body);
    const device = await findDevice(homey, requireDid(homey, b.did));
    assertActiveFloor(homey, device, optionalMapId(homey, b.mapId));
    const waypoint = parseWaypoint(homey, b.waypoint);
    return runAction(homey, 'saveWaypoint', () => device.saveWaypoint(waypoint));
  },

  async deleteWaypointGet({ homey, query }) {
    const q = query || {};
    const device = await findDevice(homey, requireDid(homey, q.did));
    assertActiveFloor(homey, device, optionalMapId(homey, q.mapId));
    const wpId = parseItemId(homey, q.wpId);
    await runAction(homey, 'deleteWaypoint', () => device.deleteWaypoint(wpId));
    return { ok: true };
  },

  async getFloors({ homey, query }) {
    const device = await homey.app._findVacuumDevice(optionalDid(homey, query && query.did));
    if (!device || !isMultiFloor(device)) return [];
    return device.getFloorList();
  },

  // Explicit "Make active floor": switches the robot's map. Refused while a task runs.
  async switchFloor({ homey, query }) {
    const q = query || {};
    const did = requireDid(homey, q.did);
    const mapId = requireMapId(homey, q.mapId);
    const device = await findDevice(homey, did);
    const data = normalizeVacuumData(await homey.app.getVacuumDataForDevice(device));
    if (isTaskActive(data.state)) throw fail(homey, 'busyCleaning');
    await runAction(homey, 'switchFloor', () => device.switchFloor(mapId));
    invalidateCache();
    return { ok: true };
  },

  // ── Actions (Contract A) ──

  async clean({ homey, body }) {
    const b = requireBody(homey, body);
    const did = requireDid(homey, b.did);
    const options = {
      roomIds: parseRoomIds(homey, b.roomIds),
      mode: parseEnum(homey, b.mode, ROOM_CLEAN_MODES, 'room_default', 'invalidMode'),
      mapId: optionalMapId(homey, b.mapId),
    };
    return runAction(homey, 'clean', () => homey.app.cleanRooms(did, options));
  },

  async cleanHome({ homey, body }) {
    const b = requireBody(homey, body);
    const did = requireDid(homey, b.did);
    const mode = parseEnum(homey, b.mode, HOME_CLEAN_MODES, 'current', 'invalidMode');
    return runAction(homey, 'cleanHome', () => homey.app.cleanWholeHome(did, { mode }));
  },

  async command({ homey, body }) {
    const b = requireBody(homey, body);
    const did = requireDid(homey, b.did);
    if (!COMMANDS.includes(b.action)) throw fail(homey, 'invalidCommand');
    return runAction(homey, `command ${b.action}`, () => homey.app.vacuumCommand(did, b.action));
  },

  async resetConsumable({ homey, body }) {
    const b = requireBody(homey, body);
    const did = requireDid(homey, b.did);
    if (typeof b.key !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(b.key)) throw fail(homey, 'invalidConsumable');
    return runAction(homey, `resetConsumable ${b.key}`, () => homey.app.resetConsumable(did, b.key));
  },

  async refreshMap({ homey, body }) {
    const b = requireBody(homey, body);
    const did = requireDid(homey, b.did);
    const result = await runAction(homey, 'refreshMap', () => homey.app.refreshMap(did));
    invalidateCache();
    return result;
  },

  // Fields left out are not changed; `defaults`, when sent, replaces all four defaults.
  async setRoomSettings({ homey, body }) {
    const b = requireBody(homey, body);
    const did = requireDid(homey, b.did);
    const settings = {
      mapId: optionalMapId(homey, b.mapId),
      roomId: parseRoomId(homey, b.roomId),
    };
    if (b.alias !== undefined) settings.alias = parseAlias(homey, b.alias);
    if (b.hidden !== undefined) settings.hidden = parseBool(homey, b.hidden);
    if (b.defaults !== undefined) settings.defaults = parseDefaults(homey, b.defaults);
    const room = await runAction(homey, 'setRoomSettings', () => homey.app.setRoomSettings(did, settings));
    invalidateCache(); // map labels use room names
    return room && room.ok === undefined ? normalizeRoom(room, settings.mapId) : room;
  },
};
