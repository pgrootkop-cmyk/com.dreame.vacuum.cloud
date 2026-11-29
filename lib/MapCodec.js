'use strict';

/**
 * MapCodec: the single decoder for every Dreame map payload.
 *
 * Accepted input (`raw`):
 *   - the 6-3 map file content (base64 or URL-safe base64), optionally followed by ",<key>" where
 *     the key is the part after the comma in the 6-3 object name;
 *   - a 6-1 frame value (same format, the key may be inline);
 *   - a saved map (MAP_LIST "mapstr[].map" or a nested "rism");
 *   - a Buffer holding either that base64 text or the raw zlib stream.
 *
 * Reference: Tasshack/dreame-vacuum v2.0.3, custom_components/dreame_vacuum/dreame/map.py
 * (DreameVacuumMapDecoder):
 *   decode_map_partial                         -> decode()
 *   decode_map_data_from_partial (I-frame loop) -> pixelLut(), segmentStats()
 *   get_segments + seg_inf handling            -> extractRooms()
 *   _get_segment_center                        -> segmentCenter()
 *   _split_combined_areas                      -> progress()
 *
 * The module is pure: no Homey APIs, no I/O, and it never throws (it returns null or [] instead).
 *
 * Performance: decode() only base64-decodes, decrypts, inflates and parses the header and JSON.
 * Pixel work is lazy. Every pixel is classified through a shared 256-entry lookup table, so there
 * is no per-pixel allocation. Results (pixel statistics, the decoded saved map) are cached on the
 * decoded object under a non-enumerable symbol. Repeated room lookups cost O(1) after the first call.
 */

const zlib = require('zlib');
const crypto = require('crypto');

/** Size of the binary map header that precedes the pixel data. */
const HEADER_SIZE = 27;

/** IV used by most encrypted models (Tasshack DEVICE_INFO default). */
const DEFAULT_IV = 'NRwnBj5FsNPgBNbT';

/** Header byte 4 (Tasshack MapFrameType). */
const FRAME_TYPE = Object.freeze({ I: 73, P: 80, W: 87 });

/**
 * Pixel-type codes produced by pixelLut() (Tasshack MapPixelType plus segment codes):
 *   0             outside
 *   1..63         segment (room) id
 *   101..163      segment edge pixel (100 + id): legacy border bit 7, v3 wall bits 1-2
 *   201..231      v3 pixel with wall bits == 3 (200 + id): never a room, not drawn
 *   252..255      unknown, new segment, floor, wall
 */
const PIXEL_TYPE = Object.freeze({
  OUTSIDE: 0,
  UNKNOWN: 252,
  NEW_SEGMENT: 253,
  FLOOR: 254,
  WALL: 255,
});

/** Header coordinate value meaning "not available". */
const NOT_AVAILABLE = 32767;

/** Largest accepted map dimension (sanity check against garbage headers). */
const MAX_DIMENSION = 4000;

/**
 * Largest accepted map area in pixels: 2048 x 2048, i.e. about 100 m x 100 m at the usual 50 mm
 * grid. It bounds the renderer's RGBA buffer (4 bytes per pixel) for garbage or hostile headers.
 */
const MAX_PIXELS = 2048 * 2048;

/** Largest accepted inflated map (zlib maxOutputLength): stops decompression bombs. */
const MAX_INFLATED_BYTES = 32 * 1024 * 1024;

/**
 * Minimum interior area for a pixel-only segment (one that has no seg_inf entry) to count as a room.
 * 0.1 m² is 40 pixels at the usual 50 mm grid.
 */
const MIN_ROOM_CORE_AREA_MM2 = 100000;

/** Segment value 31 of version-3 maps: floor (wall bits 0) or wall (1-2), never a room. */
const V3_FLOOR_ID = 31;

/** Maximum nesting depth followed for rism-in-rism. */
const MAX_SAVED_DEPTH = 3;

/** Room type names (Dreame segment "type" codes), localised. */
const SEGMENT_TYPE_NAMES = Object.freeze({
  en: Object.freeze({
    0: 'Room', 1: 'Living Room', 2: 'Primary Bedroom', 3: 'Study',
    4: 'Kitchen', 5: 'Dining Hall', 6: 'Bathroom', 7: 'Balcony',
    8: 'Corridor', 9: 'Utility Room', 10: 'Closet', 11: 'Meeting Room',
    12: 'Office', 13: 'Fitness Area', 14: 'Recreation Area', 15: 'Secondary Bedroom',
  }),
  nl: Object.freeze({
    0: 'Kamer', 1: 'Woonkamer', 2: 'Slaapkamer', 3: 'Studeerkamer',
    4: 'Keuken', 5: 'Eetkamer', 6: 'Badkamer', 7: 'Balkon',
    8: 'Gang', 9: 'Bijkeuken', 10: 'Kast', 11: 'Vergaderruimte',
    12: 'Kantoor', 13: 'Fitnessruimte', 14: 'Recreatieruimte', 15: 'Tweede slaapkamer',
  }),
  de: Object.freeze({
    0: 'Raum', 1: 'Wohnzimmer', 2: 'Schlafzimmer', 3: 'Arbeitszimmer',
    4: 'Küche', 5: 'Esszimmer', 6: 'Badezimmer', 7: 'Balkon',
    8: 'Flur', 9: 'Hauswirtschaftsraum', 10: 'Abstellraum', 11: 'Besprechungsraum',
    12: 'Büro', 13: 'Fitnessraum', 14: 'Freizeitraum', 15: 'Zweites Schlafzimmer',
  }),
  // Tasshack's French has "Bureau" for both Study (3) and Office (12); 12 gets its own name here.
  fr: Object.freeze({
    0: 'Pièce', 1: 'Salon', 2: 'Chambre principale', 3: 'Bureau',
    4: 'Cuisine', 5: 'Salle à manger', 6: 'Salle de bain', 7: 'Balcon',
    8: 'Couloir', 9: 'Buanderie', 10: 'Placard', 11: 'Salle de réunion',
    12: 'Espace de travail', 13: 'Salle de sport', 14: 'Salle de loisirs', 15: 'Chambre secondaire',
  }),
});

// ── Pixel classification ─────────────────────────────────────────────────────

// Pixel formats, in Tasshack's I-frame dispatch order (decode_map_data_from_partial).
const KIND = Object.freeze({
  NONE: 'none', // P and W frames: P pixels are diffs against the previous frame, W is a Wi-Fi map
  V3: 'v3', // map version 3 (MAP_V2): seg = px & 0x1F, wall bits (px >> 5) & 3, carpet bit 7
  V3_NEW: 'v3_new', // version 3 while a new map is being built (ris 0/1): floor shows as new segment
  FRAME: 'frame', // frame map (fsm == 1): seg = px >> 2; 61/62/63 = unknown/floor/wall
  RIS01: 'ris01', // ris 0/1 (new map being built): only new-segment and wall pixels
  NEWSEG: 'newseg', // ris 2 cleaning overlay, or version 0 live map: only new-segment and wall
  LEGACY: 'legacy', // saved map / plain I-frame: seg = px & 0x3F, bit 7 = border, bit 6 = carpet
});

function classifyPixel(kind, p) {
  if (p === 0) return PIXEL_TYPE.OUTSIDE;
  switch (kind) {
    case KIND.V3:
    case KIND.V3_NEW: {
      const seg = p & 0x1f;
      if (seg === 0) return PIXEL_TYPE.OUTSIDE;
      const wall = (p >> 5) & 0x03;
      if (wall === 3) return 200 + seg;
      if (seg === 31) {
        if (wall > 0) return PIXEL_TYPE.WALL;
        return kind === KIND.V3_NEW ? PIXEL_TYPE.NEW_SEGMENT : PIXEL_TYPE.FLOOR;
      }
      return wall > 0 ? 100 + seg : seg;
    }
    case KIND.FRAME: {
      const seg = p >> 2;
      if (seg > 0) {
        if (seg === 63) return PIXEL_TYPE.WALL;
        if (seg === 62) return PIXEL_TYPE.FLOOR;
        if (seg === 61) return PIXEL_TYPE.UNKNOWN;
        return seg;
      }
      const low = p & 0x3f;
      if (low === 1 || low === 3) return PIXEL_TYPE.NEW_SEGMENT;
      if (low === 2) return PIXEL_TYPE.WALL;
      return PIXEL_TYPE.OUTSIDE;
    }
    case KIND.RIS01: {
      const seg = p & 0x3f;
      if (seg === 1 || seg === 3) return PIXEL_TYPE.NEW_SEGMENT;
      if (seg === 2) return PIXEL_TYPE.WALL;
      return PIXEL_TYPE.OUTSIDE;
    }
    case KIND.NEWSEG: {
      const seg = p & 0x3f;
      if (seg === 0) return PIXEL_TYPE.OUTSIDE;
      return seg === 2 ? PIXEL_TYPE.WALL : PIXEL_TYPE.NEW_SEGMENT;
    }
    case KIND.LEGACY: {
      const seg = p & 0x3f;
      if (p >> 7) return seg ? 100 + seg : PIXEL_TYPE.WALL;
      return seg > 0 ? seg : PIXEL_TYPE.OUTSIDE;
    }
    default:
      return PIXEL_TYPE.OUTSIDE;
  }
}

const LUTS = (() => {
  const luts = {};
  for (const kind of Object.values(KIND)) {
    const lut = new Uint8Array(256);
    for (let p = 0; p < 256; p++) lut[p] = classifyPixel(kind, p);
    luts[kind] = lut;
  }
  return Object.freeze(luts);
})();

/** Segment id of a pixel-type code (edges count as their segment), 0 when not a room pixel. */
function segmentOfType(t) {
  if (t > 0 && t < 64) return t;
  if (t > 100 && t < 164) return t - 100;
  return 0;
}

// ── Small helpers ────────────────────────────────────────────────────────────

const CACHE = Symbol('MapCodec.cache');

function cacheOf(d) {
  if (!d[CACHE]) {
    try {
      Object.defineProperty(d, CACHE, { value: {}, enumerable: false, configurable: true });
    } catch (_) {
      return {}; // frozen object: work without a cache
    }
  }
  return d[CACHE];
}

function isOne(v) {
  return v === 1 || v === true;
}

function toInt(v, fallback) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isInteger(n) ? n : fallback;
}

function validVersion(v) {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
}

function normaliseLang(lang) {
  const l = String(lang || 'en').toLowerCase().slice(0, 2);
  return SEGMENT_TYPE_NAMES[l] ? l : 'en';
}

/** Localised name of a Dreame room type code, or undefined for unknown codes. */
function getSegmentTypeName(type, lang) {
  const names = SEGMENT_TYPE_NAMES[normaliseLang(lang)];
  return names[type] || SEGMENT_TYPE_NAMES.en[type];
}

function isDecoded(v) {
  return !!v && typeof v === 'object' && !Buffer.isBuffer(v) && !(v instanceof Uint8Array)
    && Buffer.isBuffer(v.buf) && typeof v.width === 'number';
}

// ── Decoding ─────────────────────────────────────────────────────────────────

function looksLikeZlib(b) {
  return b.length >= 2 && b[0] === 0x78 && (b[1] === 0x01 || b[1] === 0x5e || b[1] === 0x9c || b[1] === 0xda);
}

/** Split input into raw bytes and an optional key. Returns null for unusable input. */
function readInput(raw) {
  let text;
  if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    const b = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    if (looksLikeZlib(b)) return { bytes: b, key: null };
    text = b.toString('utf8');
  } else if (typeof raw === 'string') {
    text = raw;
  } else {
    return null;
  }
  text = text.trim();
  let key = null;
  const comma = text.indexOf(',');
  if (comma !== -1) {
    // The key is taken verbatim (split before the URL-safe translation, like Tasshack does for
    // downloaded maps where the key comes from the object name).
    key = text.slice(comma + 1).split(',')[0].trim() || null;
    text = text.slice(0, comma);
  }
  if (text.length < 3) return null;
  const bytes = Buffer.from(text.replace(/_/g, '/').replace(/-/g, '+'), 'base64');
  return bytes.length ? { bytes, key } : null;
}

/**
 * AES-256-CBC as in Tasshack: key = sha256(key).hex()[0:32] as UTF-8, IV as UTF-8, no unpadding.
 * Any PKCS#7 padding is left in place; inflate stops at the end of the zlib stream and ignores it.
 */
function aesDecrypt(bytes, key, iv) {
  try {
    if (bytes.length === 0 || bytes.length % 16 !== 0) return null;
    const ivBuf = Buffer.from(String(iv), 'utf8');
    if (ivBuf.length !== 16) return null;
    const keyBuf = Buffer.from(crypto.createHash('sha256').update(String(key), 'utf8').digest('hex').slice(0, 32), 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-cbc', keyBuf, ivBuf);
    decipher.setAutoPadding(false);
    return Buffer.concat([decipher.update(bytes), decipher.final()]);
  } catch (_) {
    return null;
  }
}

function inflateZlib(buf) {
  try { return zlib.inflateSync(buf, { maxOutputLength: MAX_INFLATED_BYTES }); } catch (_) { return null; }
}

function inflateRaw(buf) {
  try { return zlib.inflateRawSync(buf, { maxOutputLength: MAX_INFLATED_BYTES }); } catch (_) { return null; }
}

/**
 * Pixel format version of a map. The caller's version wins: known models pass Tasshack's
 * map_version (0..3). For an unknown model (mapVersion null or undefined) the map JSON decides:
 * only version-3 maps carry saveMapId (Tasshack reads it on version-3 maps only, map.py:5023), so it
 * selects version 3, anything else is version 1. No other key is used: Tasshack's JSON-key switch
 * (saveMapId/cover/diff/curtain in decode_map_partial) is dead code, and curtains also occur on
 * legacy-format models (CURTAINS capability, e.g. r2449a).
 */
function mapVersionOf(requested, json) {
  const version = validVersion(requested);
  if (version !== undefined) return version;
  if (requested === null || requested === undefined) return 'saveMapId' in json ? 3 : 1;
  return 1;
}

function parseMap(buf, opts, decrypted) {
  if (!buf || buf.length < HEADER_SIZE) return null;

  const mapId = buf.readInt16LE(0);
  const frameId = buf.readInt16LE(2);
  const frameType = buf.readInt8(4);
  const rx = buf.readInt16LE(5);
  const ry = buf.readInt16LE(7);
  const ra = buf.readInt16LE(9);
  const cx = buf.readInt16LE(11);
  const cy = buf.readInt16LE(13);
  const ca = buf.readInt16LE(15);
  const gridSize = buf.readInt16LE(17);
  const width = buf.readInt16LE(19);
  const height = buf.readInt16LE(21);
  let left = buf.readInt16LE(23);
  let top = buf.readInt16LE(25);
  if (width < 0 || height < 0 || width > MAX_DIMENSION || height > MAX_DIMENSION) return null;
  if (width * height > MAX_PIXELS) return null;

  // Truncated pixel data is rejected, like Tasshack, whose I- and P-frame loops read every pixel.
  const imageSize = HEADER_SIZE + width * height;
  if (buf.length < imageSize) return null;
  let json = {};
  if (buf.length > imageSize) {
    try {
      const parsed = JSON.parse(buf.toString('utf8', imageSize).replace(/\0+$/, ''));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) json = parsed;
    } catch (_) { /* no JSON */ }
  }

  if (Array.isArray(json.origin) && json.origin.length > 1) {
    const ox = Number(json.origin[0]);
    const oy = Number(json.origin[1]);
    if (Number.isFinite(ox) && Number.isFinite(oy)) {
      left = ox;
      top = oy;
    }
  }

  const isWifi = frameType === FRAME_TYPE.W;
  const frameMap = !isWifi && isOne(json.fsm);
  let savedMapStatus = -1;
  if (!isWifi && 'ris' in json) {
    if (typeof json.ris === 'number') savedMapStatus = json.ris;
    else if (typeof json.ris === 'boolean') savedMapStatus = json.ris ? 1 : 0;
    else savedMapStatus = -2; // present but not a number (Tasshack: not -1, matches no status branch)
  }
  const restoredMap = !isWifi && isOne(json.rpur);
  const cleanLog = !isWifi && json.iscleanlog === true;
  const recoveryMap = !isWifi && isOne(json.us);
  const docked = !isWifi && !!json.oc;
  const savedMap = frameType === FRAME_TYPE.I && !restoredMap && !frameMap && savedMapStatus === -1 && !cleanLog;

  const version = mapVersionOf(opts.mapVersion, json);

  let robot = { x: rx, y: ry, a: ra };
  let charger = { x: cx, y: cy, a: ca };
  if (json.nc || ca === NOT_AVAILABLE || (cx === NOT_AVAILABLE && cy === NOT_AVAILABLE)) charger = null;
  if (isWifi || json.nr || ra === NOT_AVAILABLE || (rx === NOT_AVAILABLE && ry === NOT_AVAILABLE)) robot = null;
  // Tasshack: a docked robot without its own position sits on the charger (live maps only).
  if (!savedMap && !robot && docked && charger) robot = { x: charger.x, y: charger.y, a: charger.a };

  const decoded = {
    width,
    height,
    gridSize,
    left,
    top,
    frameType,
    frameId,
    mapId,
    version,
    robot,
    charger,
    json,
    pixelsOffset: HEADER_SIZE,
    buf,
    frameMap,
    savedMapStatus,
    savedMap,
    restoredMap,
    recoveryMap,
    cleanLog,
    docked,
    decrypted,
  };
  return decoded;
}

/**
 * Decode a map payload.
 *
 * @param {string|Buffer} raw "<base64 or urlsafe-base64>[,<key>]", a 6-1 frame value, or a Buffer.
 * @param {object} [opts]
 * @param {string|null} [opts.iv] AES IV (UTF-8, 16 chars). null = this model is never encrypted:
 *   skip AES even when a key is present. undefined = default IV 'NRwnBj5FsNPgBNbT'.
 * @param {number|null} [opts.mapVersion] the model's map version (models.js mapVersion): 3 for MAP_V2
 *   models, 1 or 2 for other lidar models, 0 for robots without lidar. A given version is never
 *   changed by the map JSON. null or undefined = unknown model: version 3 when the map JSON has
 *   saveMapId, else 1 (see mapVersionOf). Any other value means 1.
 * @returns {DecodedMap|null}
 *
 * Key handling: decrypt only when there is a key AND an IV. If decryption or inflate fails, retry
 * inflate on the raw base64 bytes (no-IV models carry a key but are not encrypted). Raw deflate is
 * tried last, on the raw bytes only.
 *
 * Limits: inflated data above 32 MB, maps above MAX_PIXELS and maps whose pixel data is shorter
 * than width * height are rejected (null).
 *
 * @typedef {object} DecodedMap
 * @property {number} width, height, gridSize   pixels / mm per pixel
 * @property {number} left, top                 world mm of pixel (0,0); json.origin overrides the header
 * @property {number} frameType                 73 'I', 80 'P', 87 'W'
 * @property {number} frameId, mapId
 * @property {number} version                   pixel format: 3 = MAP_V2, else legacy (0/1/2); 0 = no lidar
 * @property {{x:number,y:number,a:number}|null} robot    world mm, null when n/a (nr, a == 32767, x == y == 32767)
 * @property {{x:number,y:number,a:number}|null} charger  world mm, null when n/a (nc, a == 32767, x == y == 32767)
 * @property {object} json                      map JSON ({} when absent)
 * @property {number} pixelsOffset              offset of the pixel data in buf (27)
 * @property {Buffer} buf                       inflated buffer
 * @property {boolean} frameMap, savedMap, restoredMap, recoveryMap, cleanLog, docked
 * @property {number} savedMapStatus            json.ris, -1 when absent
 * @property {boolean} decrypted                true when AES was applied successfully
 */
function decode(raw, opts) {
  try {
    const o = opts || {};
    const iv = o.iv === undefined ? DEFAULT_IV : o.iv;
    const input = readInput(raw);
    if (!input) return null;

    const candidates = [];
    if (input.key && iv) {
      const plain = aesDecrypt(input.bytes, input.key, iv);
      if (plain) candidates.push(plain);
    }
    candidates.push(input.bytes);

    for (let i = 0; i < candidates.length; i++) {
      const inflated = inflateZlib(candidates[i]);
      if (inflated) {
        const decoded = parseMap(inflated, o, i === 0 && candidates.length === 2);
        if (decoded) return decoded;
      }
    }
    return parseMap(inflateRaw(input.bytes), o, false);
  } catch (_) {
    return null;
  }
}

/**
 * Decode the saved map nested in json.rism, the way Tasshack does: base64 -> zlib with the outer map's
 * version, and never AES-decrypted (decode_saved_map is called without an IV), even when the outer
 * map was encrypted. opts.iv and any ",key" suffix in the rism are ignored.
 * Results, including failures, are cached on the outer decoded map.
 *
 * @param {DecodedMap} decoded
 * @param {object} [opts] only opts.mapVersion is used; it defaults to the outer map's version.
 * @returns {DecodedMap|null}
 */
function decodeSaved(decoded, opts) {
  try {
    if (!isDecoded(decoded) || !decoded.json) return null;
    const rism = decoded.json.rism;
    if (typeof rism !== 'string' || rism.length < 3) return null;

    const requested = validVersion(opts && opts.mapVersion);
    const mapVersion = requested === undefined ? decoded.version : requested;
    const cache = cacheOf(decoded);
    if (cache.savedVersion === mapVersion) return cache.saved;
    const saved = decode(rism, { iv: null, mapVersion });
    cache.savedVersion = mapVersion;
    cache.saved = saved;
    return saved;
  } catch (_) {
    return null;
  }
}

// ── Pixel statistics ─────────────────────────────────────────────────────────

function pixelKind(d) {
  if (d.frameType !== FRAME_TYPE.I) return KIND.NONE;
  if (d.version === 3) return d.savedMapStatus === 0 || d.savedMapStatus === 1 ? KIND.V3_NEW : KIND.V3;
  if (d.frameMap) return KIND.FRAME;
  if (d.savedMapStatus === 0 || d.savedMapStatus === 1) return KIND.RIS01;
  if ((d.version === 0 && !d.savedMap && !d.recoveryMap) || d.savedMapStatus === 2) return KIND.NEWSEG;
  return KIND.LEGACY;
}

/**
 * 256-entry table mapping a raw pixel byte of this map to its pixel-type code (see PIXEL_TYPE).
 * Shared per format; do not modify.
 */
function pixelLut(decoded) {
  if (!isDecoded(decoded)) return LUTS[KIND.NONE];
  return LUTS[pixelKind(decoded)];
}

/** Number of complete pixel rows present in the buffer (guards against truncated maps). */
function availableRows(d) {
  if (!(d.width > 0) || !(d.height > 0)) return 0;
  return Math.max(0, Math.min(d.height, Math.floor((d.buf.length - d.pixelsOffset) / d.width)));
}

/**
 * Per-segment pixel statistics, computed once per decoded map (Tasshack get_segments semantics:
 * edge pixels 100+id count for their segment).
 * @returns {{count: Uint32Array, core: Uint32Array, minX: Int16Array, minY: Int16Array,
 *            maxX: Int16Array, maxY: Int16Array, ids: number[]}}
 *   Arrays are indexed by segment id (1..63). core = interior pixels whose 4 neighbours have the
 *   same pixel type. ids = segment ids that have pixels.
 */
function segmentStats(decoded) {
  const empty = () => ({
    count: new Uint32Array(64),
    core: new Uint32Array(64),
    minX: new Int16Array(64).fill(32767),
    minY: new Int16Array(64).fill(32767),
    maxX: new Int16Array(64).fill(-1),
    maxY: new Int16Array(64).fill(-1),
    ids: [],
  });
  if (!isDecoded(decoded)) return empty();
  const cache = cacheOf(decoded);
  if (cache.stats) return cache.stats;

  const stats = empty();
  const lut = pixelLut(decoded);
  if (lut !== LUTS[KIND.NONE]) {
    const { count, core, minX, minY, maxX, maxY } = stats;
    const w = decoded.width;
    const rows = availableRows(decoded);
    const buf = decoded.buf;
    const off = decoded.pixelsOffset;
    for (let y = 0; y < rows; y++) {
      const row = off + y * w;
      const inner = y > 0 && y < rows - 1;
      for (let x = 0; x < w; x++) {
        const t = lut[buf[row + x]];
        let id;
        if (t > 0 && t < 64) id = t;
        else if (t > 100 && t < 164) id = t - 100;
        else continue;
        count[id]++;
        if (x < minX[id]) minX[id] = x;
        if (x > maxX[id]) maxX[id] = x;
        if (y < minY[id]) minY[id] = y;
        if (y > maxY[id]) maxY[id] = y;
        if (t === id && inner && x > 0 && x < w - 1
          && lut[buf[row + x - 1]] === t && lut[buf[row + x + 1]] === t
          && lut[buf[row - w + x]] === t && lut[buf[row + w + x]] === t) {
          core[id]++;
        }
      }
    }
    for (let id = 1; id < 64; id++) if (count[id] > 0) stats.ids.push(id);
  }
  cache.stats = stats;
  return stats;
}

// Tasshack _get_segment_center: longest run of `id` along one row (vertical=false) or column.
function centerLine(d, id, center, vertical) {
  const w = d.width;
  const rows = availableRows(d);
  const buf = d.buf;
  const off = d.pixelsOffset;
  const v3 = d.version === 3;
  const limit = vertical ? rows : w;
  let zeroPixels = -1;
  let segmentPixel = 0;
  let start = -1;
  let bestStart = -1;
  let bestEnd = -1;
  const closeLine = () => {
    if (bestStart === -1 || segmentPixel - start > bestEnd - bestStart) {
      bestStart = start;
      bestEnd = segmentPixel;
    }
    start = -1;
  };
  for (let k = 0; k < limit; k++) {
    const p = buf[off + (vertical ? k * w + center : center * w + k)];
    let segment;
    if (v3) {
      segment = p & 0x1f;
      if (segment === 31 || ((p >> 5) & 0x03) === 3) segment = 0;
    } else {
      segment = p & 0x3f;
    }
    if (segment === id) {
      segmentPixel = k;
      zeroPixels = 0;
      if (start === -1) start = segmentPixel;
    } else if (segment === 0) {
      if (zeroPixels >= 0) {
        zeroPixels++;
        if (zeroPixels >= 4 && start !== -1) closeLine();
      }
    } else if (start !== -1) {
      closeLine();
    }
  }
  if (start !== -1) closeLine();
  if (bestStart === -1) return null;
  return Math.ceil((bestEnd - bestStart) / 2 + bestStart);
}

// Tasshack get_segments on version-0 saved maps: when the box centre is not the room itself, the
// middle of the first run of the room's pixels (edges excluded) on that row.
function firstRunMiddle(d, id, x, y) {
  const lut = pixelLut(d);
  const w = d.width;
  const row = d.pixelsOffset + y * w;
  if (lut[d.buf[row + x]] === id) return x;
  let start = -1;
  for (let i = 0; i < w; i++) {
    const t = lut[d.buf[row + i]];
    if (start === -1) {
      if (t === id) start = i;
    } else if (t !== id || i === w - 1) {
      return Math.floor((i - 1 - start) / 2) + start;
    }
  }
  return x;
}

/**
 * Label point of a segment in pixel coordinates (data rows, not flipped), as Tasshack computes it:
 * the bounding-box centre, refined on saved and v3 maps to the middle of the longest horizontal run
 * and then of the longest vertical run through it (keeps labels inside L-shaped rooms). Version-0
 * saved maps only move off-room centres along their row (firstRunMiddle).
 * @returns {{x:number, y:number}|null}
 */
function segmentCenter(decoded, id) {
  const stats = segmentStats(decoded);
  if (!(id >= 1 && id < 64) || stats.count[id] === 0) return null;
  let x = Math.ceil((stats.maxX[id] - stats.minX[id]) / 2 + stats.minX[id]);
  let y = Math.ceil((stats.maxY[id] - stats.minY[id]) / 2 + stats.minY[id]);
  if (decoded.version === 0) {
    if (decoded.savedMap) x = firstRunMiddle(decoded, id, x, y);
  } else if (decoded.savedMap || decoded.version === 3) {
    const centerX = centerLine(decoded, id, y, false);
    if (centerX !== null) {
      const centerY = centerLine(decoded, id, centerX, true);
      if (centerY !== null) {
        x = centerX;
        y = centerY;
      }
    }
  }
  return { x, y };
}

// ── Rooms ────────────────────────────────────────────────────────────────────

function decodeName(name) {
  if (typeof name !== 'string' || name === '') return null;
  try {
    const text = Buffer.from(name, 'base64').toString('utf8');
    // Not base64 after all (replacement characters or control bytes): keep the original string.
    // eslint-disable-next-line no-control-regex
    if (/[�\u0000-\u0008\u000E-\u001F]/.test(text)) return name;
    return text || null;
  } catch (_) {
    return name;
  }
}

function makeRoom(id, info, lang) {
  const type = toInt(info.type, 0);
  const index = toInt(info.index, 0);
  const customName = decodeName(info.name);
  let name;
  if (customName) {
    name = customName;
  } else if (type !== 0 && getSegmentTypeName(type, lang)) {
    name = getSegmentTypeName(type, lang);
    if (index > 0) name = `${name} ${index + 1}`;
  } else {
    name = `${SEGMENT_TYPE_NAMES[lang][0] || 'Room'} ${id}`;
  }
  return { id, name, customName, type, index };
}

function coreThreshold(gridSize) {
  const grid = gridSize > 0 ? gridSize : 50;
  return Math.max(1, Math.ceil(MIN_ROOM_CORE_AREA_MM2 / (grid * grid)));
}

/**
 * Rooms of a decoded map, sorted by id: [{ id, name, customName, type, index }].
 *
 * The map and its nested saved maps (json.rism, up to 3 levels, as parseMapRooms merged them) form
 * one chain. Rules:
 * 1. Pixels are classified exactly like Tasshack's I-frame decoder for each map's version and format:
 *    - v3: seg = px & 0x1F, 31 = floor/wall, wall bits == 3 excluded;
 *    - frame map: px >> 2, where 61/62/63 = unknown/floor/wall;
 *    - saved map: px & 0x3F, with bit 7 = border (still counted for the room);
 *    - ris 0/1 maps and the ris 2 overlay carry no room ids;
 *    - P and W frames carry no room pixels (P pixels are diffs).
 * 2. seg_inf is authoritative for which ids are named rooms and for their names. A seg_inf id with at
 *    least one pixel anywhere in the chain is a room. A seg_inf id without any pixel is "unmapped"
 *    (Tasshack skips it, map.py:4694-4760) and is dropped; the X60 log in forum issue 2 has 5 seg_inf
 *    entries for 4 real rooms. Valid ids: 1..30 on v3, 1..63 otherwise.
 * 3. Pixel-only ids (in no seg_inf) are added as "Room N" only when one map has at least
 *    MIN_ROOM_CORE_AREA_MM2 (0.1 m²) of interior pixels for them, i.e. pixels whose 4 neighbours carry
 *    the same id. Islands of a few pixels have no interior. Neither do the 1-2 px edge and wall lines
 *    that turn into phantom ids under a wrong pixel format. Both are dropped. Id 31 is never a
 *    pixel-only room: it is the floor (and wall-2) value of version-3 maps, which a legacy reading
 *    turns into one large phantom room. (Tasshack keeps every pixel id; this filter is ours.)
 * 4. When no map in the chain has any room pixel (ris 0/1 or ris 2 maps without a usable rism, P
 *    frames), every valid seg_inf entry is a room, like the old seg_inf-only fallback.
 * 5. When several maps name the same id, the best name wins (custom name > room type > generic). The
 *    deeper (saved) map wins ties.
 *
 * Names: base64 seg_inf name, else the localised type name (+ " N" for index > 0), else
 * "Room N" in the requested language (en/nl/de/fr; others fall back to en).
 *
 * @param {DecodedMap} decoded
 * @param {object} [opts]
 * @param {string} [opts.lang='en']
 */
function extractRooms(decoded, opts) {
  try {
    if (!isDecoded(decoded)) return [];
    const lang = normaliseLang(opts && opts.lang);
    const named = new Map(); // id -> { room, quality, depth }
    const pixelIds = new Set(); // ids with at least one pixel in a map of the chain
    const robustIds = new Set(); // ids with enough interior pixels to be a room without seg_inf

    let d = decoded;
    for (let depth = 0; d; depth++) {
      const maxId = d.version === 3 ? 30 : 63;
      const segInf = d.json && d.json.seg_inf;
      if (segInf && typeof segInf === 'object' && !Array.isArray(segInf)) {
        for (const key of Object.keys(segInf)) {
          const id = Number(key);
          if (!Number.isInteger(id) || id < 1 || id > maxId) continue;
          const room = makeRoom(id, segInf[key] && typeof segInf[key] === 'object' ? segInf[key] : {}, lang);
          let quality = 1;
          if (room.customName) quality = 3;
          else if (room.type !== 0) quality = 2;
          const existing = named.get(id);
          if (!existing || quality > existing.quality || (quality === existing.quality && depth > existing.depth)) {
            named.set(id, { room, quality, depth });
          }
        }
      }
      const stats = segmentStats(d);
      const need = coreThreshold(d.gridSize);
      for (const id of stats.ids) {
        if (id > maxId) continue;
        pixelIds.add(id);
        if (stats.core[id] >= need && id !== V3_FLOOR_ID) robustIds.add(id);
      }
      d = depth < MAX_SAVED_DEPTH ? decodeSaved(d) : null;
    }

    const ids = new Set();
    for (const id of named.keys()) if (pixelIds.size === 0 || pixelIds.has(id)) ids.add(id);
    for (const id of robustIds) ids.add(id);
    return [...ids].sort((a, b) => a - b).map((id) => (named.has(id) ? named.get(id).room : makeRoom(id, {}, lang)));
  } catch (_) {
    return [];
  }
}

// ── Job info from the map JSON ───────────────────────────────────────────────

function jsonValue(v) {
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch (_) { return undefined; }
  }
  return v;
}

/** Room ids of the running job (json.sa: [[segId, ...], ...]). */
function activeSegments(decoded) {
  const sa = decoded && decoded.json ? jsonValue(decoded.json.sa) : undefined;
  if (!Array.isArray(sa)) return [];
  const out = [];
  for (const item of sa) {
    const n = Number(Array.isArray(item) ? item[0] : item);
    if (Number.isInteger(n) && n > 0) out.push(n);
  }
  return out;
}

// Tasshack _split_combined_areas, segment part: items [segId]; [x1, y1, x2, y2] zones are skipped.
function combinedSegments(value) {
  const list = jsonValue(value);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (Array.isArray(item) && item.length === 1) {
      const n = Number(item[0]);
      if (Number.isInteger(n)) out.push(n);
    }
  }
  return out;
}

const PROGRESS_KEYS = ['combinecleanedarea', 'combineskipedarea', 'combinenotcleanedarea'];

/**
 * Room progress of the running job (Tasshack v2.0.0+ combine* keys):
 *   completed = combinecleanedarea, skipped = combineskipedarea, pending = combinenotcleanedarea.
 * available is false when the map carries none of these keys (older firmware).
 * @returns {{completed: number[], skipped: number[], pending: number[], available: boolean}}
 */
function progress(decoded) {
  const json = (decoded && decoded.json) || {};
  return {
    completed: combinedSegments(json.combinecleanedarea),
    skipped: combinedSegments(json.combineskipedarea),
    pending: combinedSegments(json.combinenotcleanedarea),
    available: PROGRESS_KEYS.some((k) => json[k] !== undefined && json[k] !== null),
  };
}

// ── Coordinates ──────────────────────────────────────────────────────────────

/**
 * World mm -> pixel (data rows, not flipped), the same way device.js _detectCurrentRoom does:
 * Math.round((v - origin) / gridSize). Returns null outside the map.
 * Tasshack (_find_px_type) truncates instead of rounding. The difference is half a pixel; the
 * axes and the absence of a flip are the same.
 */
function worldToPixel(decoded, x, y) {
  if (!isDecoded(decoded) || !(decoded.gridSize > 0)) return null;
  const wx = Number(x);
  const wy = Number(y);
  if (!Number.isFinite(wx) || !Number.isFinite(wy)) return null;
  const px = Math.round((wx - decoded.left) / decoded.gridSize);
  const py = Math.round((wy - decoded.top) / decoded.gridSize);
  if (px < 0 || px >= decoded.width || py < 0 || py >= decoded.height) return null;
  return { x: px, y: py };
}

/** The map used for room lookups: the nested saved map when it has room pixels, else the map itself. */
function lookupMap(decoded) {
  const saved = decodeSaved(decoded);
  if (saved && saved.width > 2 && saved.height > 2 && segmentStats(saved).ids.length > 0) return saved;
  return decoded;
}

const SEARCH_DIRECTIONS = [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/**
 * Segment (room) id at a world position in mm, or null.
 *
 * Uses the nested saved map (rism) when it has room pixels, else the map itself, like
 * _cacheRismPixels/_detectCurrentRoom did. Edge pixels count for their room. Walls, floor and
 * outside pixels return null, so a caller keeps the previous room.
 *
 * @param {object} [opts]
 * @param {number} [opts.radius=0] when the exact pixel is not a room, search outwards along 8
 *   directions up to this many pixels (Tasshack _find_px_type). Useful for the charger, which often
 *   sits on a wall pixel. Keep 0 for live tracking to avoid flapping in doorways.
 */
function segmentAtWorld(decoded, x, y, opts) {
  try {
    if (!isDecoded(decoded)) return null;
    const target = lookupMap(decoded);
    const p = worldToPixel(target, x, y);
    if (!p) return null;
    const lut = pixelLut(target);
    const w = target.width;
    const rows = availableRows(target);
    const buf = target.buf;
    const off = target.pixelsOffset;
    if (p.y >= rows) return null;
    const exact = segmentOfType(lut[buf[off + p.y * w + p.x]]);
    if (exact) return exact;

    const radius = opts && opts.radius > 0 ? Math.floor(opts.radius) : 0;
    for (let dist = 1; dist <= radius; dist++) {
      for (let i = 0; i < SEARCH_DIRECTIONS.length; i++) {
        const nx = p.x + SEARCH_DIRECTIONS[i][0] * dist;
        const ny = p.y + SEARCH_DIRECTIONS[i][1] * dist;
        if (nx < 0 || nx >= w || ny < 0 || ny >= rows) continue;
        const id = segmentOfType(lut[buf[off + ny * w + nx]]);
        if (id) return id;
      }
    }
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Map id (header int16 at offset 0). Accepts a DecodedMap, or a raw payload that is decoded first
 * with `opts` (handy for MAP_LIST entries).
 */
function extractMapId(input, opts) {
  try {
    const d = isDecoded(input) ? input : decode(input, opts);
    return d ? d.mapId : null;
  } catch (_) {
    return null;
  }
}

/** Compact, log-friendly summary of a decoded map (for diagnostics). */
function describe(decoded) {
  if (!isDecoded(decoded)) return null;
  const stats = segmentStats(decoded);
  const pixelSegments = {};
  for (const id of stats.ids) pixelSegments[id] = stats.count[id];
  const segInf = decoded.json.seg_inf;
  const frameNames = { 73: 'I', 80: 'P', 87: 'W' };
  return {
    mapId: decoded.mapId,
    frameId: decoded.frameId,
    frameType: frameNames[decoded.frameType] || decoded.frameType,
    version: decoded.version,
    pixelFormat: pixelKind(decoded),
    width: decoded.width,
    height: decoded.height,
    gridSize: decoded.gridSize,
    left: decoded.left,
    top: decoded.top,
    decrypted: decoded.decrypted,
    frameMap: decoded.frameMap,
    savedMapStatus: decoded.savedMapStatus,
    savedMap: decoded.savedMap,
    robot: decoded.robot,
    charger: decoded.charger,
    segInfIds: segInf && typeof segInf === 'object' ? Object.keys(segInf).map(Number) : [],
    pixelSegments,
    hasRism: typeof decoded.json.rism === 'string',
    jsonKeys: Object.keys(decoded.json),
  };
}

module.exports = {
  // Contract B
  decode,
  decodeSaved,
  extractRooms,
  activeSegments,
  progress,
  segmentAtWorld,
  extractMapId,
  // Helpers (renderer, integration, diagnostics)
  worldToPixel,
  describe,
  pixelLut,
  segmentStats,
  segmentCenter,
  getSegmentTypeName,
  // Constants
  SEGMENT_TYPE_NAMES,
  DEFAULT_IV,
  HEADER_SIZE,
  FRAME_TYPE,
  PIXEL_TYPE,
  MIN_ROOM_CORE_AREA_MM2,
  MAX_PIXELS,
  MAX_INFLATED_BYTES,
};
