'use strict';

/**
 * Synthetic Dreame map builder for tests.
 *
 * A map is: 27-byte header + width*height pixel bytes + UTF-8 JSON, zlib-deflated, then
 * (optionally) AES-256-CBC encrypted with key = sha256(key).hex()[0:32] and a UTF-8 IV, then
 * base64 (optionally URL-safe), optionally followed by ",<key>".
 *
 * Pixel rows are in data order: row y covers world Y = top + y * gridSize (no flip).
 */

const zlib = require('zlib');
const crypto = require('crypto');

const FRAME = { I: 73, P: 80, W: 87 };
const DEFAULT_IV = 'NRwnBj5FsNPgBNbT';
const NA = 32767;

/** Pixel encoders per format. */
const legacy = {
  room: (seg, carpet = false) => (seg & 0x3f) | (carpet ? 0x40 : 0),
  border: (seg) => 0x80 | (seg & 0x3f),
  wall: 0x80,
};
const v3 = {
  // seg 1..30, wall bits 0..3, carpet bit 7
  pixel: (seg, wall = 0, carpet = false) => (seg & 0x1f) | ((wall & 3) << 5) | (carpet ? 0x80 : 0),
  room: (seg, carpet = false) => (seg & 0x1f) | (carpet ? 0x80 : 0),
  edge: (seg, wall = 1) => (seg & 0x1f) | ((wall & 3) << 5),
  floor: 31,
  wall: 31 | (1 << 5), // 63
  wall2: 31 | (2 << 5), // 95
};
const frame = {
  room: (seg, low = 0) => ((seg & 0x3f) << 2) | (low & 3),
  wall: 63 << 2, // 252
  floor: 62 << 2, // 248
  unknown: 61 << 2, // 244
};

class Canvas {
  constructor(width, height, fillValue = 0) {
    this.width = width;
    this.height = height;
    this.px = new Uint8Array(width * height).fill(fillValue);
  }

  set(x, y, v) {
    if (x >= 0 && x < this.width && y >= 0 && y < this.height) this.px[y * this.width + x] = v;
    return this;
  }

  get(x, y) {
    return this.px[y * this.width + x];
  }

  /** Fill the inclusive rectangle [x0..x1] x [y0..y1] with value v (or fn(x, y)). */
  fill(x0, y0, x1, y1, v) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) this.set(x, y, typeof v === 'function' ? v(x, y) : v);
    }
    return this;
  }

  /** Room rectangle: interior `inner`, 1-px ring `ring` (defaults to inner). */
  room(x0, y0, x1, y1, inner, ring = inner) {
    this.fill(x0, y0, x1, y1, ring);
    if (x1 - x0 >= 2 && y1 - y0 >= 2) this.fill(x0 + 1, y0 + 1, x1 - 1, y1 - 1, inner);
    return this;
  }

  /** 1-px frame around the whole canvas. */
  frame(v) {
    this.fill(0, 0, this.width - 1, 0, v).fill(0, this.height - 1, this.width - 1, this.height - 1, v);
    this.fill(0, 0, 0, this.height - 1, v).fill(this.width - 1, 0, this.width - 1, this.height - 1, v);
    return this;
  }
}

/**
 * Build the inflated map buffer.
 * @param {object} o
 * @param {number} [o.mapId=1]
 * @param {number} [o.frameId=0]
 * @param {'I'|'P'|'W'|number} [o.frameType='I']
 * @param {{x,y,a}} [o.robot] header robot (default x/y 0, a 0)
 * @param {{x,y,a}} [o.charger] header charger
 * @param {number} [o.gridSize=50]
 * @param {Canvas|{width,height,px}} [o.canvas]
 * @param {number} [o.left=0]
 * @param {number} [o.top=0]
 * @param {object|null} [o.json={}] null = no JSON after the pixels
 */
function buildMap(o = {}) {
  const canvas = o.canvas || new Canvas(o.width || 0, o.height || 0);
  const header = Buffer.alloc(27);
  const robot = o.robot || { x: 0, y: 0, a: 0 };
  const charger = o.charger || { x: 0, y: 0, a: 0 };
  header.writeInt16LE(o.mapId !== undefined ? o.mapId : 1, 0);
  header.writeInt16LE(o.frameId || 0, 2);
  header.writeInt8(typeof o.frameType === 'number' ? o.frameType : FRAME[o.frameType || 'I'], 4);
  header.writeInt16LE(robot.x, 5);
  header.writeInt16LE(robot.y, 7);
  header.writeInt16LE(robot.a || 0, 9);
  header.writeInt16LE(charger.x, 11);
  header.writeInt16LE(charger.y, 13);
  header.writeInt16LE(charger.a || 0, 15);
  header.writeInt16LE(o.gridSize !== undefined ? o.gridSize : 50, 17);
  header.writeInt16LE(canvas.width, 19);
  header.writeInt16LE(canvas.height, 21);
  header.writeInt16LE(o.left || 0, 23);
  header.writeInt16LE(o.top || 0, 25);
  const json = o.json === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(o.json || {}), 'utf8');
  return Buffer.concat([header, Buffer.from(canvas.px), json]);
}

function aesKey(key) {
  return Buffer.from(crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32), 'utf8');
}

function encrypt(data, key, iv = DEFAULT_IV, { padding = 'pkcs7' } = {}) {
  const cipher = crypto.createCipheriv('aes-256-cbc', aesKey(key), Buffer.from(iv, 'utf8'));
  if (padding === 'zero') {
    cipher.setAutoPadding(false);
    const padded = Buffer.alloc(Math.ceil(data.length / 16) * 16);
    data.copy(padded);
    return Buffer.concat([cipher.update(padded), cipher.final()]);
  }
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

/**
 * Encode an inflated map buffer like the robot / cloud does.
 * @param {Buffer} buf
 * @param {object} [o]
 * @param {string} [o.key] AES key; also appended as ",key" unless appendKey is false
 * @param {boolean} [o.encrypt] default: true when a key is given
 * @param {string} [o.iv] IV used to encrypt (default DEFAULT_IV)
 * @param {boolean} [o.appendKey] default: true when a key is given
 * @param {boolean} [o.urlSafe=false] use the URL-safe alphabet (-, _)
 * @param {boolean} [o.rawDeflate=false] raw deflate instead of zlib
 * @param {'pkcs7'|'zero'} [o.padding='pkcs7']
 */
function encodeMap(buf, o = {}) {
  let data = o.rawDeflate ? zlib.deflateRawSync(buf) : zlib.deflateSync(buf);
  const doEncrypt = o.encrypt !== undefined ? o.encrypt : !!o.key;
  if (doEncrypt) data = encrypt(data, o.key, o.iv || DEFAULT_IV, { padding: o.padding });
  let s = data.toString('base64');
  if (o.urlSafe) s = s.replace(/\//g, '_').replace(/\+/g, '-');
  const append = o.appendKey !== undefined ? o.appendKey : !!o.key;
  if (append && o.key) s += `,${o.key}`;
  return s;
}

/** base64 of a UTF-8 room name, as in seg_inf. */
function b64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

/**
 * A two-room legacy saved map, 40x30 at 50 mm, left -1000, top -750:
 *   room 1: x 1..19, y 1..28 (border ring 0x80|1)
 *   room 2: x 20..38, y 1..28 (border ring 0x80|2)
 *   outer frame: wall 0x80
 */
function legacyHouse(json = {}, extra = {}) {
  const c = new Canvas(40, 30);
  c.room(1, 1, 19, 28, legacy.room(1), legacy.border(1));
  c.room(20, 1, 38, 28, legacy.room(2), legacy.border(2));
  c.frame(legacy.wall);
  return buildMap({ canvas: c, left: -1000, top: -750, gridSize: 50, json, ...extra });
}

/**
 * A version-3 (MAP_V2) map, 50x30 at 50 mm, left -1000, top -750:
 *   room 1: x 1..19, y 1..28, interior 1, ring = wall-1 edge (33), 2x2 wall-3 block at (5,5) (97)
 *   room 2: x 20..38, y 1..28, interior 2, ring = wall-2 edge (66), carpet block (130)
 *   unsegmented floor (31): x 39..48
 *   outer frame: v3 wall (63)
 * Read as legacy, the same bytes give phantom ids 31, 33 and 63.
 */
function v3House(json = {}, extra = {}) {
  const c = new Canvas(50, 30);
  c.frame(v3.wall);
  c.room(1, 1, 19, 28, v3.room(1), v3.edge(1, 1));
  c.fill(5, 5, 6, 6, v3.pixel(1, 3));
  c.room(20, 1, 38, 28, v3.room(2), v3.edge(2, 2));
  c.fill(25, 5, 30, 10, v3.room(2, true));
  c.fill(39, 1, 48, 28, v3.floor);
  return buildMap({ canvas: c, left: -1000, top: -750, gridSize: 50, json, ...extra });
}

/**
 * A legacy frame map (fsm = 1), 40x30 at 50 mm, left -1000, top -750:
 *   room 1: x 1..19, y 1..28 (px = 1 << 2), carpet block (low bits 3)
 *   room 2: x 20..38, y 1..20 (low bits 1)
 *   floor y 21..24, unknown y 25..26, new-segment pixels (1, 3) y 27..28, frame wall 252
 */
function frameHouse(json = {}, extra = {}) {
  const c = new Canvas(40, 30);
  c.frame(frame.wall);
  c.fill(1, 1, 19, 28, frame.room(1));
  c.fill(3, 3, 8, 8, frame.room(1, 3));
  c.fill(20, 1, 38, 20, frame.room(2, 1));
  c.fill(20, 21, 38, 24, frame.floor);
  c.fill(20, 25, 38, 26, frame.unknown);
  c.fill(20, 27, 38, 28, (x) => (x % 2 ? 1 : 3));
  return buildMap({ canvas: c, left: -1000, top: -750, gridSize: 50, json: { fsm: 1, ...json }, ...extra });
}

/**
 * Forum issue 2 (X60): a version-3 frame map (fsm = 1) with rooms 1..7. Each room has interior k,
 * a wall-1 ring (32 + k), one wall-2 (64 + k) and one wall-3 (96 + k) edge pixel. Floor (31)
 * separates the rooms, and a v3 wall (63) frames the map. Read as a legacy frame map (px >> 2),
 * these bytes give exactly the reported ids 1, 7, 8, 9, 15, 16, 17, 24, 25.
 */
function x60FrameMap(json = {}, extra = {}) {
  const c = new Canvas(57, 12);
  c.frame(v3.wall);
  for (let k = 1; k <= 7; k++) {
    const x0 = 1 + (k - 1) * 8;
    const x1 = x0 + 6;
    c.room(x0, 1, x1, 10, v3.room(k), v3.edge(k, 1));
    c.set(x0 + 1, 1, v3.edge(k, 2));
    c.set(x0 + 2, 1, v3.edge(k, 3));
    if (k < 7) c.fill(x1 + 1, 1, x1 + 1, 10, v3.floor);
  }
  const segInf = {};
  for (let k = 1; k <= 7; k++) segInf[k] = { type: k === 1 ? 1 : 0, index: 0 };
  return buildMap({ canvas: c, left: 0, top: 0, gridSize: 50, json: { fsm: 1, seg_inf: segInf, ...json }, ...extra });
}

module.exports = {
  FRAME,
  DEFAULT_IV,
  NA,
  legacy,
  v3,
  frame,
  Canvas,
  buildMap,
  encodeMap,
  encrypt,
  b64,
  legacyHouse,
  v3House,
  frameHouse,
  x60FrameMap,
};
