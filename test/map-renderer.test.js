'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const MapCodec = require('../lib/MapCodec');
const MapRenderer = require('../lib/MapRenderer');
const B = require('./fixtures/map/builder');

const { PALETTES, resolvePalette } = MapRenderer;
const LIGHT = PALETTES.dreame_light;
const TRANSPARENT = [0, 0, 0, 0];

const twoRooms = () => ({
  seg_inf: {
    1: { type: 4, name: B.b64('Keuken'), nei_id: [2] },
    2: { type: 1, nei_id: [1] },
  },
});

/** RGBA of image pixel (x, y). */
function pixelAt(result, x, y) {
  const buf = Buffer.from(result.pixels, 'base64');
  const o = (y * result.width + x) * 4;
  return [buf[o], buf[o + 1], buf[o + 2], buf[o + 3]];
}

/** RGBA of the image pixel showing data pixel (x, y) (rows are flipped). */
function dataPixel(result, x, y) {
  return pixelAt(result, x, result.height - 1 - y);
}

const decode = (buf, opts) => MapCodec.decode(B.encodeMap(buf), opts);

describe('PALETTES', () => {
  test('contains the five Tasshack colour schemes', () => {
    assert.deepEqual(Object.keys(PALETTES), ['dreame_light', 'dreame_dark', 'mijia_light', 'mijia_dark', 'grayscale']);
    assert.deepEqual(Object.values(PALETTES).map((p) => p.name),
      ['Dreame Light', 'Dreame Dark', 'Mijia Light', 'Mijia Dark', 'Grayscale']);
    assert.deepEqual(Object.values(PALETTES).map((p) => p.dark), [false, true, false, true, true]);
    for (const [key, p] of Object.entries(PALETTES)) {
      assert.equal(p.key, key);
      assert.equal(p.segment.length, 4);
      for (const pair of p.segment) assert.equal(pair.length, 2);
      assert.ok(Object.isFrozen(p) && Object.isFrozen(p.wall) && Object.isFrozen(p.segment[0][0]), key);
    }
  });

  test('uses Tasshack colour values (types.py MapRendererColorScheme)', () => {
    assert.deepEqual(LIGHT.wall, [159, 159, 159, 255]);
    assert.deepEqual(LIGHT.floor, [221, 221, 221, 255]);
    assert.deepEqual(LIGHT.newSegment, [153, 191, 255, 255]);
    assert.deepEqual(LIGHT.outside, TRANSPARENT);
    assert.deepEqual(LIGHT.segment[0][0], [171, 199, 248, 255]);
    assert.deepEqual(LIGHT.segment[3][1], [150, 217, 141, 255]);
    assert.deepEqual(PALETTES.dreame_dark.floor, [110, 110, 110, 255]);
    assert.deepEqual(PALETTES.dreame_dark.segment[2][1], [15, 152, 242, 255]);
    assert.deepEqual(PALETTES.mijia_light.newSegment, [131, 178, 255, 255]);
    assert.deepEqual(PALETTES.mijia_light.wall, [159, 159, 159, 255]); // inherited default
    assert.deepEqual(PALETTES.mijia_dark.wall, [119, 133, 153, 255]);
    assert.deepEqual(PALETTES.grayscale.segment[1][0], [80, 80, 80, 255]);
    assert.deepEqual(PALETTES.grayscale.text, [0, 0, 0, 255]);
    assert.equal(PALETTES.grayscale.invert, true);
  });

  test('resolvePalette accepts keys, widget scheme names and palette objects', () => {
    assert.equal(resolvePalette('dreame_dark'), PALETTES.dreame_dark);
    assert.equal(resolvePalette('Dreame Dark'), PALETTES.dreame_dark);
    assert.equal(resolvePalette('MIJIA-LIGHT'), PALETTES.mijia_light);
    assert.equal(resolvePalette('Mijia Dark'), PALETTES.mijia_dark);
    assert.equal(resolvePalette('Grayscale'), PALETTES.grayscale);
    assert.equal(resolvePalette('unknown scheme'), LIGHT);
    assert.equal(resolvePalette(undefined), LIGHT);
    const custom = resolvePalette({ wall: [1, 2, 3, 255] });
    assert.deepEqual(custom.wall, [1, 2, 3, 255]);
    assert.deepEqual(custom.floor, LIGHT.floor);
  });

  test('custom palettes may use flat segment colours', () => {
    const palette = { segment: [[10, 20, 30, 255], [40, 50, 60, 255]] };
    const r = MapRenderer.render(MapCodec.decode(B.encodeMap(B.legacyHouse(twoRooms()))), { palette });
    assert.deepEqual(dataPixel(r, 10, 14), [10, 20, 30, 255]);
    assert.deepEqual(dataPixel(r, 30, 14), [40, 50, 60, 255]);
  });
});

describe('render', () => {
  test('returns the app.js output shape plus dark, with rows flipped vertically', () => {
    const c = new B.Canvas(4, 3);
    c.fill(0, 0, 3, 0, B.legacy.wall); // data row 0
    c.fill(0, 1, 3, 1, B.legacy.room(1)); // data row 1
    const r = MapRenderer.render(decode(B.buildMap({ canvas: c })));
    assert.deepEqual(Object.keys(r), ['width', 'height', 'pixels', 'roomLabels', 'robotPos', 'chargerPos', 'mapMeta', 'dark']);
    assert.equal(r.width, 4);
    assert.equal(r.height, 3);
    assert.equal(Buffer.from(r.pixels, 'base64').length, 4 * 3 * 4);
    assert.deepEqual(pixelAt(r, 0, 2), LIGHT.wall); // image row 2 = data row 0
    assert.deepEqual(pixelAt(r, 0, 1), LIGHT.segment[0][0]);
    assert.deepEqual(pixelAt(r, 0, 0), TRANSPARENT);
    assert.equal(r.dark, false);
  });

  test('legacy saved map: walls and room borders use the wall colour, rooms the neighbour colouring', () => {
    const r = MapRenderer.render(decode(B.legacyHouse(twoRooms())));
    assert.deepEqual(dataPixel(r, 0, 14), LIGHT.wall); // outer wall
    assert.deepEqual(dataPixel(r, 1, 14), LIGHT.wall); // border of room 1 (bit 7)
    assert.deepEqual(dataPixel(r, 10, 14), LIGHT.segment[0][0]);
    assert.deepEqual(dataPixel(r, 30, 14), LIGHT.segment[1][0]);
  });

  test('frame map: floor, unknown, new segment and wall colours', () => {
    const r = MapRenderer.render(decode(B.frameHouse()));
    assert.deepEqual(dataPixel(r, 0, 5), LIGHT.wall);
    assert.deepEqual(dataPixel(r, 25, 22), LIGHT.floor);
    assert.deepEqual(dataPixel(r, 25, 25), LIGHT.floor); // unknown
    assert.deepEqual(dataPixel(r, 25, 27), LIGHT.newSegment);
    assert.deepEqual(dataPixel(r, 5, 5), LIGHT.segment[0][0]); // no seg_inf: (id - 1) % 4
    assert.deepEqual(dataPixel(r, 4, 4), LIGHT.segment[0][0]); // carpet low bits
    assert.deepEqual(dataPixel(r, 25, 10), LIGHT.segment[1][0]);
  });

  test('v3 map: wall-3 pixels are transparent, floor and edges drawn, colour index remapped [0,2,3,1]', () => {
    const r = MapRenderer.render(decode(B.v3House(twoRooms()), { mapVersion: 3 }));
    assert.deepEqual(dataPixel(r, 5, 5), TRANSPARENT);
    assert.deepEqual(dataPixel(r, 44, 14), LIGHT.floor);
    assert.deepEqual(dataPixel(r, 0, 14), LIGHT.wall);
    assert.deepEqual(dataPixel(r, 1, 14), LIGHT.wall); // wall-1 edge of room 1
    assert.deepEqual(dataPixel(r, 10, 14), LIGHT.segment[0][0]); // colour 0 -> 0
    assert.deepEqual(dataPixel(r, 30, 14), LIGHT.segment[2][0]); // colour 1 -> 2
    assert.deepEqual(dataPixel(r, 27, 7), LIGHT.segment[2][0]); // carpet pixel of room 2
  });

  test('neighbour colouring: the room with most neighbours first, least-used free colour next', () => {
    const c = new B.Canvas(31, 12);
    c.fill(1, 1, 9, 10, B.legacy.room(1));
    c.fill(11, 1, 19, 10, B.legacy.room(3));
    c.fill(21, 1, 29, 10, B.legacy.room(2));
    const json = { seg_inf: { 1: { nei_id: [3] }, 2: { nei_id: [3] }, 3: { nei_id: [1, 2] } } };
    const r = MapRenderer.render(decode(B.buildMap({ canvas: c, json })));
    assert.deepEqual(dataPixel(r, 15, 5), LIGHT.segment[0][0]); // room 3
    assert.deepEqual(dataPixel(r, 5, 5), LIGHT.segment[1][0]); // room 1
    assert.deepEqual(dataPixel(r, 25, 5), LIGHT.segment[2][0]); // room 2
  });

  test('v3 colouring starts with the largest room from walls_info (nested walls_info too)', () => {
    const square = (s) => [{ beg_pt_x: 0, beg_pt_y: 0 }, { beg_pt_x: s, beg_pt_y: 0 }, { beg_pt_x: s, beg_pt_y: s }, { beg_pt_x: 0, beg_pt_y: s }];
    const wallsInfo = { storeys: [{ rooms: [{ room_id: 1, walls: square(100) }, { room_id: 2, walls: square(1000) }] }] };
    for (const walls of [wallsInfo, { walls_info: wallsInfo }]) {
      const r = MapRenderer.render(decode(B.v3House({ ...twoRooms(), walls_info: walls }), { mapVersion: 3 }));
      assert.deepEqual(dataPixel(r, 30, 14), LIGHT.segment[0][0]); // room 2: largest, colour 0
      assert.deepEqual(dataPixel(r, 10, 14), LIGHT.segment[2][0]); // room 1: colour 1 -> 2
    }
  });

  test('maps without seg_inf keep the old colouring (position in rooms, else (id - 1) % 4)', () => {
    const d = decode(B.legacyHouse({}));
    const byRooms = MapRenderer.render(d, { rooms: [{ id: 2, name: 'B' }, { id: 1, name: 'A' }] });
    assert.deepEqual(dataPixel(byRooms, 30, 14), LIGHT.segment[0][0]);
    assert.deepEqual(dataPixel(byRooms, 10, 14), LIGHT.segment[1][0]);
    const byId = MapRenderer.render(d);
    assert.deepEqual(dataPixel(byId, 10, 14), LIGHT.segment[0][0]);
    assert.deepEqual(dataPixel(byId, 30, 14), LIGHT.segment[1][0]);
  });

  test('a room missing from seg_inf uses the new-segment colour (Tasshack)', () => {
    const r = MapRenderer.render(decode(B.legacyHouse({ seg_inf: { 1: { type: 4 } } })));
    assert.deepEqual(dataPixel(r, 10, 14), LIGHT.segment[0][0]);
    assert.deepEqual(dataPixel(r, 30, 14), LIGHT.newSegment);
  });

  test('hidden rooms (delsr) and rooms outside activeSegments', () => {
    const hidden = MapRenderer.render(decode(B.legacyHouse({ ...twoRooms(), delsr: [2] })));
    assert.deepEqual(dataPixel(hidden, 30, 14), LIGHT.hiddenSegment);
    assert.deepEqual(dataPixel(hidden, 20, 14), LIGHT.hiddenSegment); // its border too
    assert.deepEqual(dataPixel(hidden, 10, 14), LIGHT.segment[0][0]);

    const active = MapRenderer.render(decode(B.legacyHouse(twoRooms())), { activeSegments: [1] });
    assert.deepEqual(dataPixel(active, 10, 14), LIGHT.segment[0][0]);
    assert.deepEqual(dataPixel(active, 30, 14), LIGHT.passiveSegment);
  });

  test('palette selection changes colours and the dark flag', () => {
    const d = decode(B.legacyHouse(twoRooms()));
    for (const key of Object.keys(PALETTES)) {
      const r = MapRenderer.render(d, { palette: key });
      assert.equal(r.dark, PALETTES[key].dark, key);
      assert.deepEqual(dataPixel(r, 0, 14), PALETTES[key].wall, key);
      assert.deepEqual(dataPixel(r, 10, 14), PALETTES[key].segment[0][0], key);
    }
    assert.equal(MapRenderer.render(d, { palette: 'Dreame Dark' }).dark, true);
  });

  test('room labels: names from opts.rooms, placed inside the room', () => {
    const d = decode(B.legacyHouse(twoRooms()));
    const rooms = MapCodec.extractRooms(d, { lang: 'nl' }).concat([{ id: 9, name: 'Not on map' }]);
    const r = MapRenderer.render(d, { rooms });
    assert.deepEqual(r.roomLabels.map((l) => [l.id, l.name]), [[1, 'Keuken'], [2, 'Woonkamer']]);
    for (const label of r.roomLabels) {
      const dataY = r.height - 1 - label.y;
      assert.equal(MapCodec.segmentAtWorld(d, d.left + label.x * 50, d.top + dataY * 50), label.id);
    }
  });

  test('labels use the Tasshack centre, so they stay inside L-shaped rooms', () => {
    const c = new B.Canvas(32, 32);
    c.fill(1, 1, 30, 8, B.legacy.room(1)); // L: horizontal bar
    c.fill(1, 1, 8, 30, B.legacy.room(1)); // L: vertical bar
    c.fill(12, 12, 30, 30, B.legacy.room(2)); // fills the bounding-box centre of room 1
    const d = decode(B.buildMap({ canvas: c, json: { seg_inf: { 1: {}, 2: {} } } }));
    const r = MapRenderer.render(d, { rooms: [{ id: 1, name: 'L' }, { id: 2, name: 'Square' }] });
    const label = r.roomLabels.find((l) => l.id === 1);
    assert.deepEqual([label.x, label.y], [5, 31 - 16]);
    assert.equal(c.get(label.x, r.height - 1 - label.y), B.legacy.room(1));
  });

  test('rooms with 10 pixels or fewer get no label', () => {
    const c = new B.Canvas(20, 20);
    c.fill(1, 1, 18, 9, B.legacy.room(1));
    c.fill(1, 12, 10, 12, B.legacy.room(2)); // 10 px
    const r = MapRenderer.render(decode(B.buildMap({ canvas: c })), { rooms: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] });
    assert.deepEqual(r.roomLabels.map((l) => l.id), [1]);
  });

  test('renders the saved map (rism) and converts the live robot/charger to its pixels', () => {
    const saved = B.legacyHouse(twoRooms(), { robot: { x: 800, y: 0, a: 0 }, charger: { x: 900, y: 100, a: 0 } });
    const outerBuf = (json) => {
      const c = new B.Canvas(20, 20);
      c.fill(0, 0, 19, 19, B.frame.room(9));
      return B.buildMap({
        canvas: c, left: -500, top: -500, gridSize: 50, robot: { x: -500, y: -50, a: 0 }, charger: { x: 0, y: 0, a: 0 },
        json: { fsm: 1, rism: B.encodeMap(saved), ...json },
      });
    };
    const r = MapRenderer.render(decode(outerBuf({ nc: 1 })));
    assert.equal(r.width, 40);
    assert.equal(r.height, 30);
    assert.deepEqual(r.mapMeta, { gridSize: 50, left: -1000, top: -750 });
    assert.deepEqual(r.robotPos, { x: 10, y: 29 - 14 }); // outer robot (-500, -50) on the saved map
    assert.deepEqual(r.chargerPos, { x: 38, y: 29 - 17 }); // outer charger n/a -> saved charger (900, 100)
    assert.deepEqual(dataPixel(r, 10, 14), LIGHT.segment[0][0]); // pixels of the saved map

    const noRobot = MapRenderer.render(decode(outerBuf({ nr: 1 })));
    assert.equal(noRobot.robotPos, null); // never the stale robot from the saved map header
    assert.deepEqual(noRobot.chargerPos, { x: 20, y: 29 - 15 }); // outer charger (0, 0)
  });

  test('falls back to the outer map when the saved map is 2x2 or smaller', () => {
    const tiny = B.encodeMap(B.buildMap({ canvas: new B.Canvas(2, 2) }));
    const r = MapRenderer.render(decode(B.legacyHouse({ rism: tiny })));
    assert.equal(r.width, 40);
    assert.equal(r.height, 30);
  });

  test('worldToImage maps world mm to rendered-image pixels like getRobotPosition', () => {
    const d = decode(B.legacyHouse(twoRooms(), { robot: { x: -500, y: -50, a: 0 } }));
    const r = MapRenderer.render(d);
    assert.deepEqual(MapRenderer.worldToImage(d, -500, -50), r.robotPos);
    assert.equal(MapRenderer.worldToImage(d, -5000, 0), null);
    assert.equal(MapRenderer.worldToImage(null, 0, 0), null);
  });

  test('mapMeta, robotPos and chargerPos are null without a grid size', () => {
    const r = MapRenderer.render(decode(B.legacyHouse({}, { gridSize: 0, robot: { x: 1, y: 1, a: 0 } })));
    assert.equal(r.mapMeta, null);
    assert.equal(r.robotPos, null);
    assert.equal(r.chargerPos, null);
  });

  test('P frames render fully transparent; null input renders null', () => {
    const r = MapRenderer.render(decode(B.legacyHouse({}, { frameType: 'P' })));
    assert.ok(Buffer.from(r.pixels, 'base64').every((v) => v === 0));
    assert.equal(MapRenderer.render(null), null);
    assert.equal(MapRenderer.render({}), null);
  });

  test('refuses maps above MapCodec.MAX_PIXELS before allocating the bitmap', () => {
    // A hand-made decoded map (MapCodec itself never returns one this big).
    const huge = {
      buf: Buffer.alloc(27), width: 4000, height: 4000, gridSize: 50, left: 0, top: 0, json: {}, pixelsOffset: 27, frameType: 73, version: 1,
    };
    const start = process.hrtime.bigint();
    assert.equal(MapRenderer.render(huge), null);
    assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 100);
  });

  test('renders a large map quickly (lookup tables, no per-pixel allocation)', () => {
    const c = new B.Canvas(800, 800);
    c.frame(B.legacy.wall);
    for (let i = 0; i < 8; i++) c.room(1 + i * 99, 1, 98 + i * 99, 798, B.legacy.room(i + 1), B.legacy.border(i + 1));
    const d = decode(B.buildMap({ canvas: c }));
    const start = process.hrtime.bigint();
    const r = MapRenderer.render(d, { rooms: MapCodec.extractRooms(d) });
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.equal(r.roomLabels.length, 8);
    assert.ok(ms < 3000, `render took ${ms.toFixed(0)} ms`);
  });
});
