'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const MapCodec = require('../lib/MapCodec');
const B = require('./fixtures/map/builder');

const KEY = 'FeOBSpy0kY8vEQOz';
const IV_3F = '3F0ji4ufBMaH1ThM';

const twoRooms = () => ({
  seg_inf: {
    1: { type: 4, index: 0, name: B.b64('Keuken'), nei_id: [2] },
    2: { type: 1, index: 0, nei_id: [1] },
  },
});

const ids = (rooms) => rooms.map((r) => r.id);

/** A plain map whose zlib stream length is a multiple of 16, so a (wrong) AES pass really runs. */
function blockAlignedMap() {
  for (let n = 0; n < 512; n++) {
    const pad = Array.from({ length: n }, (_, i) => String.fromCharCode(33 + ((i * 7919) % 90))).join('');
    const buf = B.legacyHouse({ pad });
    if (zlib.deflateSync(buf).length % 16 === 0) return buf;
  }
  throw new Error('no block-aligned map found');
}

/** device.js _detectCurrentRoom (v1.0.4) on a decoded saved map, as the reference for lookups. */
function oldDetectCurrentRoom(d, rX, rY) {
  const px = Math.round((rX - d.left) / d.gridSize);
  const py = Math.round((rY - d.top) / d.gridSize);
  if (px < 0 || px >= d.width || py < 0 || py >= d.height) return null;
  const segId = d.buf[27 + (py * d.width + px)] & 0x3f;
  return segId > 0 && segId < 61 ? segId : null;
}

describe('decode', () => {
  test('parses the header, JSON and flags of a plain legacy saved map', () => {
    const buf = B.legacyHouse({ seg_inf: {} }, {
      mapId: 7, frameId: 3, robot: { x: -500, y: 100, a: 90 }, charger: { x: 800, y: -200, a: 180 },
    });
    const d = MapCodec.decode(B.encodeMap(buf));
    assert.ok(d);
    assert.equal(d.mapId, 7);
    assert.equal(d.frameId, 3);
    assert.equal(d.frameType, MapCodec.FRAME_TYPE.I);
    assert.equal(d.gridSize, 50);
    assert.equal(d.width, 40);
    assert.equal(d.height, 30);
    assert.equal(d.left, -1000);
    assert.equal(d.top, -750);
    assert.deepEqual(d.robot, { x: -500, y: 100, a: 90 });
    assert.deepEqual(d.charger, { x: 800, y: -200, a: 180 });
    assert.equal(d.version, 1);
    assert.equal(d.savedMap, true);
    assert.equal(d.frameMap, false);
    assert.equal(d.savedMapStatus, -1);
    assert.equal(d.decrypted, false);
    assert.equal(d.pixelsOffset, 27);
    assert.ok(Buffer.isBuffer(d.buf));
    assert.equal(d.buf.compare(buf), 0);
    assert.deepEqual(d.json, { seg_inf: {} });
  });

  test('decodes a map without JSON after the pixels', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse(null)));
    assert.ok(d);
    assert.deepEqual(d.json, {});
    assert.deepEqual(ids(MapCodec.extractRooms(d)), [1, 2]);
  });

  test('returns null for unusable input', () => {
    const junk = [
      null, undefined, '', 'ab', 42, {}, [], 'not base64 at all!!',
      Buffer.alloc(0),
      Buffer.from('this is definitely not a dreame map payload').toString('base64'),
      B.encodeMap(Buffer.alloc(10)), // inflates, but shorter than the header
    ];
    for (const value of junk) assert.equal(MapCodec.decode(value), null, `input ${String(value).slice(0, 20)}`);
  });

  test('rejects headers with impossible dimensions', () => {
    const buf = B.legacyHouse();
    buf.writeInt16LE(-5, 19);
    assert.equal(MapCodec.decode(B.encodeMap(buf)), null);
    buf.writeInt16LE(5000, 19);
    assert.equal(MapCodec.decode(B.encodeMap(buf)), null);
  });

  test('rejects maps whose pixel data is shorter than width x height', () => {
    const full = B.legacyHouse(null);
    assert.ok(MapCodec.decode(B.encodeMap(full)));
    assert.equal(MapCodec.decode(B.encodeMap(full.subarray(0, full.length - 1))), null);
    // A tiny payload that claims a big map is rejected instead of rendering megabytes of nothing.
    const claim = B.buildMap({ width: 0, height: 0 });
    claim.writeInt16LE(2000, 19);
    claim.writeInt16LE(2000, 21);
    assert.equal(MapCodec.decode(B.encodeMap(claim)), null);
  });

  test('caps the map area (MAX_PIXELS) and the inflated size (32 MB)', () => {
    const map = (w, h) => B.buildMap({ canvas: new B.Canvas(w, h), json: null });
    assert.equal(MapCodec.MAX_PIXELS, 2048 * 2048);
    assert.equal(MapCodec.decode(B.encodeMap(map(2048, 2048))).width, 2048);
    assert.equal(MapCodec.decode(B.encodeMap(map(2048, 2049))), null);
    // Decompression bomb: a small stream that inflates to 33 MB (it would decode without the cap).
    const bomb = zlib.deflateSync(Buffer.concat([map(0, 0), Buffer.alloc(33 * 1024 * 1024, 0x20)]));
    assert.ok(bomb.length < 100 * 1024);
    assert.equal(MapCodec.decode(bomb), null);
    assert.equal(MapCodec.decode(bomb.toString('base64')), null);
    const rawBomb = zlib.deflateRawSync(Buffer.alloc(33 * 1024 * 1024)).toString('base64'); // raw-deflate fallback
    assert.equal(MapCodec.decode(rawBomb), null);
    assert.ok(MapCodec.decode(zlib.deflateRawSync(Buffer.alloc(1024)).toString('base64'))); // same, small: decodes
  });

  test('accepts a Buffer with the base64 text, a raw zlib stream, or a Uint8Array', () => {
    const buf = B.legacyHouse(twoRooms());
    assert.equal(MapCodec.decode(Buffer.from(`${B.encodeMap(buf)}\n`, 'utf8')).width, 40);
    assert.equal(MapCodec.decode(zlib.deflateSync(buf)).width, 40);
    assert.equal(MapCodec.decode(new Uint8Array(Buffer.from(B.encodeMap(buf)))).width, 40);
  });

  test('decodes URL-safe base64 (- and _)', () => {
    const buf = B.legacyHouse({ seg_inf: { 1: { name: B.b64('Kamer?>~') } }, filler: 'ÿþ?>'.repeat(40) });
    const plain = B.encodeMap(buf, { urlSafe: true });
    assert.match(plain, /[-_]/);
    assert.doesNotMatch(plain, /[+/]/);
    assert.equal(MapCodec.decode(plain).buf.compare(buf), 0);

    const encrypted = B.encodeMap(buf, { key: KEY, urlSafe: true });
    assert.match(encrypted.split(',')[0], /[-_]/);
    const d = MapCodec.decode(encrypted);
    assert.equal(d.decrypted, true);
    assert.equal(d.buf.compare(buf), 0);
  });

  test('falls back to raw deflate', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse(), { rawDeflate: true }));
    assert.ok(d);
    assert.equal(d.width, 40);
  });

  test('json.origin overrides left/top from the header (Tasshack)', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse({ origin: [-1200, -900] })));
    assert.equal(d.left, -1200);
    assert.equal(d.top, -900);
  });
});

describe('encryption', () => {
  const buf = B.legacyHouse(twoRooms());

  test('decrypts with the default IV when opts.iv is undefined', () => {
    const d = MapCodec.decode(B.encodeMap(buf, { key: KEY }));
    assert.ok(d);
    assert.equal(d.decrypted, true);
    assert.equal(d.buf.compare(buf), 0);
    assert.deepEqual(ids(MapCodec.extractRooms(d)), [1, 2]);
  });

  test('decrypts with a model-specific IV; the wrong IV yields null', () => {
    const s = B.encodeMap(buf, { key: KEY, iv: IV_3F });
    const d = MapCodec.decode(s, { iv: IV_3F });
    assert.ok(d);
    assert.equal(d.decrypted, true);
    // The default IV garbles block 1, so inflate fails and the raw-bytes retry cannot inflate either.
    assert.equal(MapCodec.decode(s), null);
  });

  test('accepts zero-padded ciphertext (no PKCS#7 unpadding, like Tasshack)', () => {
    const d = MapCodec.decode(B.encodeMap(buf, { key: KEY, padding: 'zero' }));
    assert.ok(d);
    assert.equal(d.decrypted, true);
    assert.equal(d.buf.compare(buf), 0);
  });

  test('iv: null skips AES even when a key is present (no-IV models)', () => {
    const s = B.encodeMap(buf, { key: KEY, encrypt: false });
    assert.match(s, /,FeOBSpy0kY8vEQOz$/);
    const d = MapCodec.decode(s, { iv: null });
    assert.ok(d);
    assert.equal(d.decrypted, false);
    assert.deepEqual(ids(MapCodec.extractRooms(d)), [1, 2]);
  });

  test('iv: null on a really encrypted map yields null (never decrypts)', () => {
    assert.equal(MapCodec.decode(B.encodeMap(buf, { key: KEY }), { iv: null }), null);
  });

  test('when decrypting garbles an unencrypted map, inflate is retried on the raw bytes', () => {
    const aligned = blockAlignedMap();
    const s = B.encodeMap(aligned, { key: KEY, encrypt: false });
    const d = MapCodec.decode(s); // default IV: AES runs, produces garbage, raw retry succeeds
    assert.ok(d);
    assert.equal(d.decrypted, false);
    assert.equal(d.buf.compare(aligned), 0);
  });

  test('without a key nothing is decrypted, whatever the IV', () => {
    const d = MapCodec.decode(B.encodeMap(buf), { iv: IV_3F });
    assert.ok(d);
    assert.equal(d.decrypted, false);
  });

  test('the key is used verbatim (not URL-safe translated)', () => {
    const key = 'ab-cd_ef-GH_ij-K';
    const d = MapCodec.decode(B.encodeMap(buf, { key }));
    assert.ok(d);
    assert.equal(d.decrypted, true);
  });

  test('an explicit key argument in the object name form "path,key" is split off the payload', () => {
    // Same format as device.js stores in mapRawBase64: "<file content>,<key from the 6-3 name>".
    const stored = `${B.encodeMap(buf, { key: KEY, appendKey: false })},${KEY}`;
    assert.equal(MapCodec.decode(stored).decrypted, true);
  });
});

describe('map version and pixel formats', () => {
  test('mapVersion 3 decodes MAP_V2 pixels: seg = px & 0x1F, 31 = floor, wall bits 3 excluded', () => {
    const d = MapCodec.decode(B.encodeMap(B.v3House(twoRooms())), { mapVersion: 3 });
    assert.equal(d.version, 3);
    assert.equal(MapCodec.describe(d).pixelFormat, 'v3');
    assert.deepEqual(MapCodec.segmentStats(d).ids, [1, 2]);
    assert.deepEqual(ids(MapCodec.extractRooms(d)), [1, 2]);
    const lut = MapCodec.pixelLut(d);
    assert.equal(lut[B.v3.floor], MapCodec.PIXEL_TYPE.FLOOR);
    assert.equal(lut[B.v3.wall], MapCodec.PIXEL_TYPE.WALL);
    assert.equal(lut[B.v3.wall2], MapCodec.PIXEL_TYPE.WALL);
    assert.equal(lut[B.v3.edge(4, 1)], 104);
    assert.equal(lut[B.v3.pixel(4, 3)], 204);
    assert.equal(lut[B.v3.room(4, true)], 4);
    assert.equal(lut[0x80], MapCodec.PIXEL_TYPE.OUTSIDE); // carpet bit on segment 0
  });

  test('the same v3 bytes read as legacy show phantom ids; none of them becomes a room', () => {
    const raw = B.encodeMap(B.v3House(twoRooms()));
    const legacy = MapCodec.decode(raw, { mapVersion: 1 });
    assert.equal(legacy.version, 1);
    assert.deepEqual(MapCodec.segmentStats(legacy).ids, [1, 2, 31, 33, 63]);
    // 33 (room edge ring) and 63 (wall frame) are 1 px lines without interior pixels. 31 is the
    // v3 floor: a large area, but never a pixel-only room.
    assert.deepEqual(ids(MapCodec.extractRooms(legacy)), [1, 2]);
    assert.deepEqual(ids(MapCodec.extractRooms(MapCodec.decode(raw, { mapVersion: 3 }))), [1, 2]);
  });

  test('a seg_inf room 31 on a legacy map is still a room', () => {
    const c = new B.Canvas(40, 30);
    c.room(1, 1, 38, 28, B.legacy.room(31), B.legacy.border(31));
    const d = MapCodec.decode(B.encodeMap(B.buildMap({ canvas: c, json: { seg_inf: { 31: { type: 4 } } } })));
    assert.deepEqual(MapCodec.extractRooms(d).map((r) => [r.id, r.name]), [[31, 'Kitchen']]);
  });

  test('unknown model (mapVersion null): saveMapId selects version 3', () => {
    const models = require('../lib/models');
    const unknown = models.getModelInfo('dreame.vacuum.r9999z');
    assert.equal(unknown.mapVersion, null);
    const raw = B.encodeMap(B.v3House({ ...twoRooms(), saveMapId: 7 }));
    for (const opts of [{ iv: unknown.mapIv, mapVersion: unknown.mapVersion }, {}, undefined]) {
      const d = MapCodec.decode(raw, opts);
      assert.equal(d.version, 3);
      assert.equal(MapCodec.describe(d).pixelFormat, 'v3');
      assert.deepEqual(MapCodec.extractRooms(d).map((r) => [r.id, r.name]), [[1, 'Keuken'], [2, 'Living Room']]);
    }
    // The nested saved map is decoded with the detected version.
    const outer = MapCodec.decode(B.encodeMap(B.x60FrameMap({ saveMapId: 7, rism: B.encodeMap(B.v3House(twoRooms())) })), { mapVersion: null });
    assert.equal(outer.version, 3);
    assert.equal(MapCodec.decodeSaved(outer).version, 3);
    assert.deepEqual(ids(MapCodec.extractRooms(outer)), [1, 2, 3, 4, 5, 6, 7]);
    // Without saveMapId an unknown model's map is version 1, and still shows no phantom room.
    const plain = MapCodec.decode(B.encodeMap(B.v3House(twoRooms())), { mapVersion: null });
    assert.equal(plain.version, 1);
    assert.deepEqual(ids(MapCodec.extractRooms(plain)), [1, 2]);
  });

  test('forum issue 2: X60 v3 frame map read as a legacy frame map gives the reported phantom ids', () => {
    const segInf = {};
    for (let k = 1; k <= 7; k++) segInf[k] = { type: k === 1 ? 1 : 0 };
    segInf[8] = { type: 2 }; // seg_inf entry without pixels (the X60 log had 5 entries for 4 rooms)
    const raw = B.encodeMap(B.x60FrameMap({ seg_inf: segInf }));
    const wrong = MapCodec.decode(raw);
    assert.equal(MapCodec.describe(wrong).pixelFormat, 'frame');
    assert.deepEqual(MapCodec.segmentStats(wrong).ids, [1, 7, 8, 9, 15, 16, 17, 24, 25]);

    const right = MapCodec.decode(raw, { mapVersion: 3 });
    assert.equal(MapCodec.describe(right).pixelFormat, 'v3');
    assert.deepEqual(MapCodec.segmentStats(right).ids, [1, 2, 3, 4, 5, 6, 7]);
    const rooms = MapCodec.extractRooms(right, { lang: 'nl' });
    assert.deepEqual(ids(rooms), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(rooms[0].name, 'Woonkamer');
    assert.equal(rooms[1].name, 'Kamer 2');
  });

  test('map JSON keys never switch a given version; only saveMapId detects v3 for unknown models', () => {
    const keys = { saveMapId: 3, cover: {}, diff: {}, curtain: { line: [] } };
    const x60 = MapCodec.decode(B.encodeMap(B.x60FrameMap(keys)), { mapVersion: 1 });
    assert.equal(x60.version, 1); // Tasshack: only the model's capabilities select the version
    assert.deepEqual(MapCodec.segmentStats(x60).ids, [1, 7, 8, 9, 15, 16, 17, 24, 25]);
    assert.equal(MapCodec.decode(B.encodeMap(B.x60FrameMap(keys)), { mapVersion: 3 }).version, 3);
    assert.equal(MapCodec.decode(B.encodeMap(B.x60FrameMap({ cover: {}, diff: {}, curtain: {} }))).version, 1);

    // Legacy-format models can have curtains too (CURTAINS capability, e.g. r2449a): rooms stay correct.
    const saved = MapCodec.decode(B.encodeMap(B.legacyHouse({ ...twoRooms(), curtain: { line: [] } })));
    assert.equal(saved.version, 1);
    assert.deepEqual(ids(MapCodec.extractRooms(saved)), [1, 2]);
    const live = MapCodec.decode(B.encodeMap(B.frameHouse({ curtain: { line: [] }, saveMapId: 1 })), { mapVersion: 2 });
    assert.equal(live.version, 2);
    assert.deepEqual(ids(MapCodec.extractRooms(live)), [1, 2]);
  });

  test('mapVersion accepts 0..3; anything else means 1', () => {
    const raw = B.encodeMap(B.legacyHouse());
    assert.equal(MapCodec.decode(raw, { mapVersion: 0 }).version, 0);
    assert.equal(MapCodec.decode(raw, { mapVersion: 2 }).version, 2);
    assert.equal(MapCodec.decode(raw, { mapVersion: 7 }).version, 1);
    assert.equal(MapCodec.decode(raw, { mapVersion: '3' }).version, 1);
  });

  test('frame map: segment = px >> 2; wall, floor, unknown, new-segment pixels and low bits are not rooms', () => {
    const d = MapCodec.decode(B.encodeMap(B.frameHouse()));
    assert.equal(d.frameMap, true);
    assert.equal(d.savedMap, false);
    assert.equal(MapCodec.describe(d).pixelFormat, 'frame');
    assert.deepEqual(MapCodec.segmentStats(d).ids, [1, 2]);
    assert.deepEqual(MapCodec.extractRooms(d).map((r) => r.name), ['Room 1', 'Room 2']);
    const lut = MapCodec.pixelLut(d);
    assert.equal(lut[B.frame.wall], MapCodec.PIXEL_TYPE.WALL);
    assert.equal(lut[B.frame.floor], MapCodec.PIXEL_TYPE.FLOOR);
    assert.equal(lut[B.frame.unknown], MapCodec.PIXEL_TYPE.UNKNOWN);
    assert.equal(lut[1], MapCodec.PIXEL_TYPE.NEW_SEGMENT);
    assert.equal(lut[2], MapCodec.PIXEL_TYPE.WALL);
    assert.equal(lut[3], MapCodec.PIXEL_TYPE.NEW_SEGMENT);
  });

  test('legacy saved map: px & 0x3F, bit 7 = border (100 + id) or wall, bit 6 = carpet', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse()));
    const lut = MapCodec.pixelLut(d);
    assert.equal(lut[B.legacy.room(5)], 5);
    assert.equal(lut[B.legacy.room(5, true)], 5);
    assert.equal(lut[B.legacy.border(5)], 105);
    assert.equal(lut[B.legacy.wall], MapCodec.PIXEL_TYPE.WALL);
  });

  test('ris 0/1, the ris 2 overlay, version 0 live maps and P/W frames carry no segment pixels', () => {
    const cases = [
      [{ ris: 1 }, {}, 'ris01'],
      [{ ris: 0 }, {}, 'ris01'],
      [{ ris: 2 }, {}, 'newseg'],
      [{ rpur: 1 }, { mapVersion: 0 }, 'newseg'], // version 0, not a saved map
      [{}, { frameType: 'P' }, 'none'],
      [{}, { frameType: 'W' }, 'none'],
    ];
    for (const [json, extra, kind] of cases) {
      const { mapVersion, ...build } = extra;
      const d = MapCodec.decode(B.encodeMap(B.legacyHouse({ ...json, seg_inf: { 4: { type: 6 } } }, build)), { mapVersion });
      assert.equal(MapCodec.describe(d).pixelFormat, kind, JSON.stringify(json));
      assert.deepEqual(MapCodec.segmentStats(d).ids, [], kind);
      assert.deepEqual(ids(MapCodec.extractRooms(d)), [4], kind); // seg_inf only
    }
    // A version 0 saved map still uses the legacy segment encoding.
    const savedV0 = MapCodec.decode(B.encodeMap(B.legacyHouse()), { mapVersion: 0 });
    assert.equal(MapCodec.describe(savedV0).pixelFormat, 'legacy');
  });

  test('version 0 (robots without lidar): rooms from the saved map, labels on the first run of the row', () => {
    // Room 1 in two blocks: the bounding-box centre (9, 6) lies in the gap between them.
    const c = new B.Canvas(19, 12);
    c.fill(1, 2, 3, 10, B.legacy.room(1));
    c.fill(10, 2, 17, 10, B.legacy.room(1));
    const savedBuf = B.buildMap({ canvas: c, json: { seg_inf: { 1: { type: 4 } } } });
    const v0 = MapCodec.decode(B.encodeMap(savedBuf), { mapVersion: 0 });
    assert.equal(v0.version, 0);
    assert.equal(v0.savedMap, true);
    // Tasshack get_segments: version 0 takes the middle of the first run on the centre row ...
    assert.deepEqual(MapCodec.segmentCenter(v0, 1), { x: 2, y: 6 });
    // ... other saved maps the middle of the longest run, then of the longest column through it.
    assert.deepEqual(MapCodec.segmentCenter(MapCodec.decode(B.encodeMap(savedBuf), { mapVersion: 1 }), 1), { x: 14, y: 6 });

    // A version 0 live map (restored, rpur) has no room pixels; its rism is decoded as version 0 too.
    const outer = MapCodec.decode(B.encodeMap(B.legacyHouse({ rpur: 1, saveMapId: 9, rism: B.encodeMap(savedBuf) })), { mapVersion: 0 });
    assert.equal(outer.version, 0); // a given version is never switched, saveMapId or not
    assert.equal(MapCodec.describe(outer).pixelFormat, 'newseg');
    assert.equal(MapCodec.decodeSaved(outer).version, 0);
    assert.deepEqual(MapCodec.extractRooms(outer).map((r) => [r.id, r.name]), [[1, 'Kitchen']]);
  });
});

describe('extractRooms', () => {
  /** Legacy saved map with one 7 px wide strip per room id. */
  const strips = (roomIds, json) => {
    const c = new B.Canvas(roomIds.length * 8 + 1, 12);
    c.frame(B.legacy.wall);
    roomIds.forEach((id, i) => c.room(1 + i * 8, 1, 7 + i * 8, 10, B.legacy.room(id), B.legacy.border(id)));
    return B.buildMap({ canvas: c, json });
  };

  test('names: base64 custom name, localised type name with index, "Room N" fallback', () => {
    const json = {
      seg_inf: {
        1: { type: 4, index: 0, name: B.b64('Keuken') },
        2: { type: 1, index: 1 },
        3: { type: 0 },
        4: { type: 99 },
        5: { type: 2, index: 0, name: B.b64('Chambre d\'amis é') },
      },
    };
    const d = MapCodec.decode(B.encodeMap(strips([1, 2, 3, 4, 5], json)));
    const names = (lang) => MapCodec.extractRooms(d, { lang }).map((r) => r.name);
    assert.deepEqual(names('en'), ['Keuken', 'Living Room 2', 'Room 3', 'Room 4', 'Chambre d\'amis é']);
    assert.deepEqual(names('nl'), ['Keuken', 'Woonkamer 2', 'Kamer 3', 'Kamer 4', 'Chambre d\'amis é']);
    assert.deepEqual(names('de'), ['Keuken', 'Wohnzimmer 2', 'Raum 3', 'Raum 4', 'Chambre d\'amis é']);
    assert.deepEqual(names('fr'), ['Keuken', 'Salon 2', 'Pièce 3', 'Pièce 4', 'Chambre d\'amis é']);
    assert.deepEqual(names('nl-NL'), names('nl'));
    assert.deepEqual(names('xx'), names('en'));
    assert.deepEqual(names(undefined), names('en'));

    const rooms = MapCodec.extractRooms(d);
    assert.deepEqual(rooms[0], { id: 1, name: 'Keuken', customName: 'Keuken', type: 4, index: 0 });
    assert.deepEqual(rooms[1], { id: 2, name: 'Living Room 2', customName: null, type: 1, index: 1 });
  });

  test('room type names are distinct in every language (Study and Office differ in French)', () => {
    for (const [lang, names] of Object.entries(MapCodec.SEGMENT_TYPE_NAMES)) {
      const list = Object.values(names);
      assert.equal(new Set(list).size, list.length, lang);
    }
    assert.equal(MapCodec.getSegmentTypeName(3, 'fr'), 'Bureau');
    assert.equal(MapCodec.getSegmentTypeName(12, 'fr'), 'Espace de travail');
  });

  test('seg_inf ids with pixels are rooms, unmapped ones are dropped; big pixel-only areas are added; islands and lines are not', () => {
    const c = new B.Canvas(60, 30);
    c.frame(B.legacy.wall);
    c.room(1, 1, 19, 28, B.legacy.room(1), B.legacy.border(1));
    c.room(20, 1, 38, 28, B.legacy.room(2), B.legacy.border(2));
    c.room(40, 1, 58, 15, B.legacy.room(5), B.legacy.border(5)); // pixel-only, ~0.6 m² interior
    c.fill(5, 5, 6, 5, B.legacy.room(9)); // 2 px island
    c.set(30, 10, B.legacy.room(10)); // single pixel
    c.fill(40, 20, 58, 20, B.legacy.room(12)); // 1 px wide line, 19 px long
    c.fill(40, 22, 44, 26, B.legacy.room(13)); // 5x5 block: 9 interior px (0.02 m²) < 0.1 m²
    const json = { seg_inf: { 1: { type: 4 }, 2: { type: 1 }, 4: { type: 6 }, 9: { type: 7 } } };
    const d = MapCodec.decode(B.encodeMap(B.buildMap({ canvas: c, json })));
    const rooms = MapCodec.extractRooms(d);
    // 4: seg_inf without pixels (unmapped, dropped); 9: seg_inf island (kept); 5: big pixel-only (added)
    assert.deepEqual(ids(rooms), [1, 2, 5, 9]);
    assert.equal(rooms.find((r) => r.id === 5).name, 'Room 5');
    assert.equal(rooms.find((r) => r.id === 9).name, 'Balcony');
  });

  test('without any room pixels in the chain, every seg_inf entry is a room (seg_inf-only fallback)', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse({ ris: 1, seg_inf: { 1: { type: 4 }, 4: { type: 6 } } })));
    assert.deepEqual(MapCodec.extractRooms(d).map((r) => r.name), ['Kitchen', 'Bathroom']);
  });

  test('without seg_inf, rooms come from pixels (islands dropped)', () => {
    const buf = B.legacyHouse({});
    // 3-pixel island of id 7 inside room 1
    buf[27 + 10 * 40 + 10] = 7;
    buf[27 + 10 * 40 + 11] = 7;
    buf[27 + 11 * 40 + 10] = 7;
    const d = MapCodec.decode(B.encodeMap(buf));
    assert.deepEqual(MapCodec.segmentStats(d).ids, [1, 2, 7]);
    assert.deepEqual(MapCodec.extractRooms(d, { lang: 'de' }).map((r) => r.name), ['Raum 1', 'Raum 2']);
  });

  test('island threshold scales with the grid size (0.1 m² of interior)', () => {
    const c = new B.Canvas(30, 30);
    c.fill(2, 2, 7, 7, B.legacy.room(3)); // 6x6 block -> 16 interior pixels
    const map = (gridSize) => MapCodec.decode(B.encodeMap(B.buildMap({ canvas: c, gridSize })));
    assert.deepEqual(ids(MapCodec.extractRooms(map(50))), []); // 16 * 2500 mm² = 0.04 m²
    assert.deepEqual(ids(MapCodec.extractRooms(map(100))), [3]); // 16 * 10000 mm² = 0.16 m²
  });

  test('valid seg_inf ids are 1..30 on v3 and 1..63 otherwise', () => {
    const segInf = { 1: {}, 30: {}, 31: {}, 45: {}, 63: {}, 64: {}, x: {}, 0: {} };
    // P frames carry no room pixels, so the seg_inf-only fallback shows the id range on its own.
    const v3 = MapCodec.decode(B.encodeMap(B.v3House({ seg_inf: segInf }, { frameType: 'P' })), { mapVersion: 3 });
    assert.deepEqual(ids(MapCodec.extractRooms(v3)), [1, 30]);
    const legacy = MapCodec.decode(B.encodeMap(B.legacyHouse({ seg_inf: segInf }, { frameType: 'P' })));
    assert.deepEqual(ids(MapCodec.extractRooms(legacy)), [1, 30, 31, 45, 63]);
  });

  test('a non-base64 name is kept as-is', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse({ seg_inf: { 1: { name: 'Gäste WC!' } } })));
    assert.equal(MapCodec.extractRooms(d)[0].name, 'Gäste WC!');
  });

  test('returns [] for null or a non-decoded value', () => {
    assert.deepEqual(MapCodec.extractRooms(null), []);
    assert.deepEqual(MapCodec.extractRooms({ json: {} }), []);
  });
});

describe('saved map (rism)', () => {
  const savedJson = {
    seg_inf: {
      1: { type: 4, name: B.b64('Keuken') },
      2: { type: 1 },
    },
  };
  const saved = () => B.legacyHouse(savedJson, { mapId: 5, robot: { x: 800, y: 0, a: 0 }, charger: { x: 900, y: 100, a: 0 } });

  const outerWithRism = (rism, extraJson = {}, build = {}) => {
    const c = new B.Canvas(30, 20);
    c.frame(B.frame.wall);
    c.fill(1, 1, 14, 18, B.frame.room(1));
    c.fill(15, 1, 28, 18, B.frame.room(3)); // pixel-only room that is not in the saved map
    return B.buildMap({
      canvas: c, left: -1500, top: -1000, gridSize: 50, json: { fsm: 1, rism, ...extraJson }, ...build,
    });
  };

  test('decodeSaved returns the nested saved map, caches it, and is null without rism', () => {
    const outer = MapCodec.decode(B.encodeMap(outerWithRism(B.encodeMap(saved()))));
    const s1 = MapCodec.decodeSaved(outer);
    assert.ok(s1);
    assert.equal(s1.mapId, 5);
    assert.equal(s1.width, 40);
    assert.equal(s1.savedMap, true);
    assert.equal(MapCodec.decodeSaved(outer), s1);
    assert.equal(MapCodec.decodeSaved(MapCodec.decode(B.encodeMap(saved()))), null);
    assert.equal(MapCodec.decodeSaved(null), null);
  });

  test('decodeSaved caches failures too', () => {
    const outer = MapCodec.decode(B.encodeMap(outerWithRism('bm90IGEgbWFw')));
    assert.equal(MapCodec.decodeSaved(outer), null);
    assert.equal(MapCodec.decodeSaved(outer), null);
  });

  test('the rism of an encrypted outer map is plain (Tasshack never decrypts it)', () => {
    const outer = MapCodec.decode(B.encodeMap(outerWithRism(B.encodeMap(saved())), { key: KEY, iv: IV_3F }), { iv: IV_3F });
    assert.equal(outer.decrypted, true);
    const s = MapCodec.decodeSaved(outer);
    assert.ok(s);
    assert.equal(s.decrypted, false);
  });

  test('decodeSaved never decrypts: opts.iv and a ",key" suffix inside the rism are ignored', () => {
    const withKey = MapCodec.decode(B.encodeMap(outerWithRism(B.encodeMap(saved(), { key: KEY, encrypt: false }))));
    const s = MapCodec.decodeSaved(withKey, { iv: IV_3F });
    assert.ok(s);
    assert.equal(s.decrypted, false);

    const encrypted = MapCodec.decode(B.encodeMap(outerWithRism(B.encodeMap(saved(), { key: KEY }))));
    assert.equal(MapCodec.decodeSaved(encrypted, { iv: B.DEFAULT_IV }), null);
    assert.equal(MapCodec.decodeSaved(encrypted), null);
  });

  test('the rism is decoded with the outer map version', () => {
    const outer = MapCodec.decode(B.encodeMap(B.x60FrameMap({ rism: B.encodeMap(B.v3House(twoRooms())) })), { mapVersion: 3 });
    const s = MapCodec.decodeSaved(outer);
    assert.equal(s.version, 3);
    assert.deepEqual(ids(MapCodec.extractRooms(s)), [1, 2]);
  });

  test('extractRooms merges the outer map and the saved map (saved names win)', () => {
    const outer = MapCodec.decode(B.encodeMap(outerWithRism(B.encodeMap(saved()))));
    const rooms = MapCodec.extractRooms(outer, { lang: 'nl' });
    assert.deepEqual(rooms.map((r) => [r.id, r.name]), [[1, 'Keuken'], [2, 'Woonkamer'], [3, 'Kamer 3']]);
  });

  test('extractRooms follows a rism nested inside a rism', () => {
    const innerCanvas = new B.Canvas(4, 4).fill(0, 0, 3, 3, B.legacy.room(7));
    const inner = B.buildMap({ canvas: innerCanvas, json: { seg_inf: { 7: { name: B.b64('Zolder') } } } });
    const middle = B.legacyHouse({ ...savedJson, rism: B.encodeMap(inner) });
    const outer = MapCodec.decode(B.encodeMap(outerWithRism(B.encodeMap(middle))));
    assert.deepEqual(MapCodec.extractRooms(outer).map((r) => [r.id, r.name]),
      [[1, 'Keuken'], [2, 'Living Room'], [3, 'Room 3'], [7, 'Zolder']]);
  });

  test('stale seg_inf entries of a ris 2 outer map are dropped when the saved map has room pixels', () => {
    const outer = MapCodec.decode(B.encodeMap(B.legacyHouse({
      ris: 2, seg_inf: { 1: {}, 8: { name: B.b64('Oud') } }, rism: B.encodeMap(saved()),
    })));
    assert.equal(MapCodec.describe(outer).pixelFormat, 'newseg');
    assert.deepEqual(MapCodec.extractRooms(outer).map((r) => [r.id, r.name]), [[1, 'Keuken'], [2, 'Living Room']]);
  });
});

describe('job info', () => {
  test('activeSegments reads json.sa', () => {
    const map = (json) => MapCodec.decode(B.encodeMap(B.legacyHouse(json)));
    assert.deepEqual(MapCodec.activeSegments(map({ sa: [[3, 1, 2], [5, 2, 1]] })), [3, 5]);
    assert.deepEqual(MapCodec.activeSegments(map({ sa: '[[4,1]]' })), [4]);
    assert.deepEqual(MapCodec.activeSegments(map({})), []);
    assert.deepEqual(MapCodec.activeSegments(null), []);
  });

  test('progress reads the combine* keys and ignores zone rectangles', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse({
      combinecleanedarea: [[1], [2]],
      combineskipedarea: [[4], [100, 200, 300, 400]],
      combinenotcleanedarea: '[[5],[6]]',
    })));
    assert.deepEqual(MapCodec.progress(d), { completed: [1, 2], skipped: [4], pending: [5, 6], available: true });
    assert.deepEqual(MapCodec.progress(MapCodec.decode(B.encodeMap(B.legacyHouse({})))),
      { completed: [], skipped: [], pending: [], available: false });
    assert.deepEqual(MapCodec.progress(null), { completed: [], skipped: [], pending: [], available: false });
  });
});

describe('robot and charger', () => {
  const decodeWith = (json, robot, charger, build = {}) => MapCodec.decode(B.encodeMap(B.legacyHouse(json, { robot, charger, ...build })));
  const R = { x: -500, y: 0, a: 10 };
  const C = { x: 800, y: 50, a: 20 };

  test('available positions are world coordinates in mm', () => {
    const d = decodeWith({}, R, C);
    assert.deepEqual(d.robot, R);
    assert.deepEqual(d.charger, C);
  });

  test('nr / nc flags mean "not available"', () => {
    assert.equal(decodeWith({ nr: 1 }, R, C).robot, null);
    assert.deepEqual(decodeWith({ nr: 1 }, R, C).charger, C);
    assert.equal(decodeWith({ nc: true }, R, C).charger, null);
  });

  test('a == 32767 means "not available"', () => {
    assert.equal(decodeWith({}, { ...R, a: B.NA }, C).robot, null);
    assert.equal(decodeWith({}, R, { ...C, a: B.NA }).charger, null);
  });

  test('x == y == 32767 means "not available"; a single 32767 coordinate does not (Tasshack)', () => {
    assert.equal(decodeWith({}, { x: B.NA, y: B.NA, a: 0 }, C).robot, null);
    assert.equal(decodeWith({}, R, { x: B.NA, y: B.NA, a: 0 }).charger, null);
    assert.deepEqual(decodeWith({}, { x: B.NA, y: 5, a: 0 }, C).robot, { x: B.NA, y: 5, a: 0 });
  });

  test('a docked robot without its own position sits on the charger (live maps only)', () => {
    const live = decodeWith({ fsm: 1, oc: 1, nr: 1 }, R, C);
    assert.equal(live.docked, true);
    assert.deepEqual(live.robot, C);
    const saved = decodeWith({ oc: 1, nr: 1 }, R, C);
    assert.equal(saved.savedMap, true);
    assert.equal(saved.robot, null);
  });

  test('W (Wi-Fi) frames have no robot', () => {
    assert.equal(decodeWith({}, R, C, { frameType: 'W' }).robot, null);
  });
});

describe('segmentAtWorld', () => {
  // Pixel (x, y) of a map with left L, top T and grid G covers world (L + x*G, T + y*G) +- G/2.
  const house = () => MapCodec.decode(B.encodeMap(B.legacyHouse(twoRooms())));
  const world = (d, x, y) => [d.left + x * d.gridSize, d.top + y * d.gridSize];

  test('returns the room under a world position', () => {
    const d = house();
    assert.equal(MapCodec.segmentAtWorld(d, ...world(d, 10, 14)), 1);
    assert.equal(MapCodec.segmentAtWorld(d, ...world(d, 30, 14)), 2);
    assert.equal(MapCodec.segmentAtWorld(d, ...world(d, 1, 14)), 1, 'border pixels count for their room');
    assert.equal(MapCodec.segmentAtWorld(d, ...world(d, 0, 14)), null, 'wall');
    assert.equal(MapCodec.segmentAtWorld(d, ...world(d, -2, 14)), null, 'left of the map');
    assert.equal(MapCodec.segmentAtWorld(d, ...world(d, 40, 14)), null, 'right of the map');
    assert.equal(MapCodec.segmentAtWorld(d, NaN, 0), null);
    assert.equal(MapCodec.segmentAtWorld(null, 0, 0), null);
  });

  test('uses Math.round like device.js _detectCurrentRoom (x 19.49 -> 19, 19.5 -> 20)', () => {
    const d = house();
    const [, y] = world(d, 0, 14);
    assert.equal(MapCodec.segmentAtWorld(d, d.left + 19.49 * 50, y), 1);
    assert.equal(MapCodec.segmentAtWorld(d, d.left + 19.5 * 50, y), 2);
  });

  test('y is not flipped: world y grows with the data row', () => {
    const c = new B.Canvas(20, 20);
    c.fill(0, 0, 19, 9, B.legacy.room(1)); // data rows 0..9
    c.fill(0, 10, 19, 19, B.legacy.room(2)); // data rows 10..19
    const d = MapCodec.decode(B.encodeMap(B.buildMap({ canvas: c, left: 0, top: 0, gridSize: 50 })));
    assert.equal(MapCodec.segmentAtWorld(d, 100, 100), 1);
    assert.equal(MapCodec.segmentAtWorld(d, 100, 900), 2);
  });

  test('matches the v1.0.4 lookup for every position on a legacy saved map', () => {
    const d = house();
    let checked = 0;
    for (let x = d.left - 120; x <= d.left + d.width * 50 + 120; x += 7) {
      for (let y = d.top - 120; y <= d.top + d.height * 50 + 120; y += 11) {
        assert.equal(MapCodec.segmentAtWorld(d, x, y), oldDetectCurrentRoom(d, x, y), `at ${x},${y}`);
        checked++;
      }
    }
    assert.ok(checked > 1000);
  });

  test('uses the nested saved map when it has room pixels', () => {
    const saved = B.legacyHouse(twoRooms()); // left -1000, top -750
    const c = new B.Canvas(20, 20);
    c.fill(0, 0, 19, 19, B.frame.room(9));
    const outerBuf = (rism) => B.buildMap({ canvas: c, left: -500, top: -500, gridSize: 50, json: { fsm: 1, rism } });

    const outer = MapCodec.decode(B.encodeMap(outerBuf(B.encodeMap(saved))));
    assert.equal(MapCodec.segmentAtWorld(outer, -500, -50), 1); // the saved map, not room 9

    // A saved map without room pixels (ris 1) falls back to the outer map.
    const empty = B.legacyHouse({ ris: 1 });
    const outer2 = MapCodec.decode(B.encodeMap(outerBuf(B.encodeMap(empty))));
    assert.equal(MapCodec.segmentAtWorld(outer2, -500, -50), 9);
  });

  test('radius searches outwards from a wall pixel (charger on a wall)', () => {
    const d = house();
    const [x, y] = world(d, 0, 14);
    assert.equal(MapCodec.segmentAtWorld(d, x, y), null);
    assert.equal(MapCodec.segmentAtWorld(d, x, y, { radius: 3 }), 1);
  });

  test('v3: wall-3 pixels are not a room; edges are', () => {
    const d = MapCodec.decode(B.encodeMap(B.v3House(twoRooms())), { mapVersion: 3 });
    const at = (px, py) => MapCodec.segmentAtWorld(d, d.left + px * 50, d.top + py * 50);
    assert.equal(at(10, 14), 1);
    assert.equal(at(5, 5), null); // wall bits 3
    assert.equal(at(1, 14), 1); // wall-1 edge
    assert.equal(at(20, 14), 2); // wall-2 edge
    assert.equal(at(27, 7), 2); // carpet
    assert.equal(at(44, 14), null); // floor
  });

  test('frame maps: segment = px >> 2', () => {
    const d = MapCodec.decode(B.encodeMap(B.frameHouse()));
    assert.equal(MapCodec.segmentAtWorld(d, d.left + 5 * 50, d.top + 5 * 50), 1);
    assert.equal(MapCodec.segmentAtWorld(d, d.left + 25 * 50, d.top + 10 * 50), 2);
    assert.equal(MapCodec.segmentAtWorld(d, d.left + 25 * 50, d.top + 22 * 50), null);
  });

  test('worldToPixel exposes the same mapping', () => {
    const d = house();
    assert.deepEqual(MapCodec.worldToPixel(d, d.left + 10 * 50 + 20, d.top + 14 * 50 - 20), { x: 10, y: 14 });
    assert.equal(MapCodec.worldToPixel(d, d.left - 100, d.top), null);
  });

  test('lookups are cached: thousands of calls do not re-decode the saved map', () => {
    const c = new B.Canvas(500, 400);
    c.fill(0, 0, 249, 399, B.legacy.room(1));
    c.fill(250, 0, 499, 399, B.legacy.room(2));
    const saved = B.encodeMap(B.buildMap({ canvas: c, left: 0, top: 0, gridSize: 50 }));
    const outer = MapCodec.decode(B.encodeMap(B.buildMap({ canvas: new B.Canvas(10, 10), json: { fsm: 1, rism: saved } })));
    const start = process.hrtime.bigint();
    for (let i = 0; i < 5000; i++) {
      const x = (i * 37) % 24950; // pixel 0..499
      assert.equal(MapCodec.segmentAtWorld(outer, x, 5000), x < 12475 ? 1 : 2);
    }
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 1500, `5000 lookups took ${ms.toFixed(0)} ms`);
  });
});

describe('extractMapId', () => {
  const buf = B.legacyHouse({}, { mapId: 42 });

  test('reads the header map id from a decoded map', () => {
    assert.equal(MapCodec.extractMapId(MapCodec.decode(B.encodeMap(buf))), 42);
  });

  test('decodes a raw payload first (MAP_LIST entries), with the given options', () => {
    assert.equal(MapCodec.extractMapId(B.encodeMap(buf)), 42);
    assert.equal(MapCodec.extractMapId(B.encodeMap(buf, { key: KEY, iv: IV_3F }), { iv: IV_3F }), 42);
    assert.equal(MapCodec.extractMapId(B.encodeMap(B.legacyHouse({}, { mapId: -3 }))), -3);
  });

  test('returns null when there is no map', () => {
    assert.equal(MapCodec.extractMapId(null), null);
    assert.equal(MapCodec.extractMapId('garbage'), null);
  });
});

describe('describe', () => {
  test('summarises a decoded map for logs', () => {
    const d = MapCodec.decode(B.encodeMap(B.legacyHouse(twoRooms()), { key: KEY }));
    const info = MapCodec.describe(d);
    assert.equal(info.frameType, 'I');
    assert.equal(info.pixelFormat, 'legacy');
    assert.equal(info.decrypted, true);
    assert.deepEqual(info.segInfIds, [1, 2]);
    assert.deepEqual(Object.keys(info.pixelSegments), ['1', '2']);
    assert.equal(info.hasRism, false);
    assert.equal(MapCodec.describe(null), null);
  });
});
