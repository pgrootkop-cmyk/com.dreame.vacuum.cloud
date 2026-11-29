'use strict';

/**
 * MapRenderer: turns a MapCodec DecodedMap into an RGBA bitmap for the widget and settings page.
 *
 * Output shape (unchanged from app.js _renderMapPixels, plus `dark`):
 *   { width, height, pixels: base64 RGBA, roomLabels: [{id, name, x, y}],
 *     robotPos: {x, y} | null, chargerPos: {x, y} | null, mapMeta: {gridSize, left, top} | null, dark }
 *
 * Image rows are flipped vertically (image row = height - 1 - data row), as before. All positions
 * (labels, robot, charger) are in image pixels of the rendered map.
 *
 * Colours follow Tasshack v2.0.3 (types.py MapRendererColorScheme, map.py render loop):
 *   - walls, room edges (100 + id) and unknown codes 101..199 use `wall`;
 *   - floor and unknown use `floor`; new segments use `newSegment`;
 *   - v3 pixels with wall bits == 3 (201..231) and outside pixels are transparent;
 *   - each room uses `segment[colorIndex][0]`, with colorIndex from the Dreame app's neighbour
 *     colouring (seg_inf nei_id). Rooms without a seg_inf entry get `newSegment`. Maps without any
 *     seg_inf keep the old colouring (position in `rooms`, else (id - 1) % 4);
 *   - hidden rooms (json.delsr) use `hiddenSegment`. With opts.activeSegments, rooms outside the
 *     job use `passiveSegment`.
 */

const MapCodec = require('./MapCodec');

const { PIXEL_TYPE } = MapCodec;
const OBSTACLE_WALL = 251;

function deepFreeze(obj) {
  for (const v of Object.values(obj)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(obj);
}

// Tasshack MapRendererColorScheme defaults ("Dreame Light"), RGBA, keys in camelCase.
const DREAME_LIGHT = {
  floor: [221, 221, 221, 255],
  outside: [0, 0, 0, 0],
  wall: [159, 159, 159, 255],
  passiveSegment: [200, 200, 200, 255],
  hiddenSegment: [226, 226, 226, 255],
  newSegment: [153, 191, 255, 255],
  dirtyArea: [123, 148, 172, 255],
  cleanArea: [156, 202, 250, 255],
  secondCleanArea: [64, 149, 241, 255],
  blockedSegment: [255, 159, 10, 110],
  noGo: [177, 0, 0, 50],
  noGoOutline: [199, 0, 0, 200],
  noMop: [170, 47, 255, 50],
  noMopOutline: [153, 0, 210, 200],
  virtualWall: [199, 0, 0, 200],
  virtualThreshold: [50, 215, 75, 255],
  passableThresholdOutline: [50, 215, 75, 255],
  passableThreshold: [50, 215, 75, 50],
  impassableThresholdOutline: [199, 0, 0, 255],
  impassableThreshold: [199, 0, 0, 50],
  curtain: [247, 123, 46, 255],
  ramp: [255, 255, 255, 50],
  rampOutline: [10, 132, 255, 255],
  lowLyingArea: [157, 211, 246, 40],
  autoLowLyingAreaOutline: [121, 203, 255, 255],
  manualLowLyingAreaOutline: [100, 181, 232, 255],
  activeArea: [255, 255, 255, 80],
  activeAreaOutline: [34, 109, 242, 255],
  activePoint: [255, 255, 255, 80],
  activePointOutline: [34, 109, 242, 255],
  path: [255, 255, 255, 255],
  mopPath: [255, 255, 255, 100],
  // [normal, selected] per colour index
  segment: [
    [[171, 199, 248, 255], [121, 170, 255, 255]],
    [[249, 224, 125, 255], [255, 211, 38, 255]],
    [[184, 227, 255, 255], [141, 210, 255, 255]],
    [[184, 217, 141, 255], [150, 217, 141, 255]],
  ],
  obstacleBg: [34, 109, 242, 255],
  iconBackground: [0, 0, 0, 100],
  settingsBackground: [255, 255, 255, 175],
  settingsIconBackground: [255, 255, 255, 205],
  materialColor: [0, 0, 0, 20],
  carpetColorDetected: [0, 0, 0, 35],
  carpetColor: [0, 0, 0, 80],
  text: [255, 255, 255, 255],
  order: [255, 255, 255, 255],
  textStroke: [240, 240, 240, 200],
  invert: false,
  dark: false,
};

const SCHEMES = {
  dreame_light: { name: 'Dreame Light' },
  dreame_dark: {
    name: 'Dreame Dark',
    floor: [110, 110, 110, 255],
    wall: [64, 64, 64, 255],
    passiveSegment: [100, 100, 100, 255],
    hiddenSegment: [116, 116, 116, 255],
    newSegment: [22, 104, 242, 255],
    noGo: [133, 0, 0, 128],
    noGoOutline: [149, 0, 0, 200],
    noMop: [134, 0, 226, 128],
    noMopOutline: [115, 0, 157, 200],
    virtualWall: [133, 0, 0, 200],
    virtualThreshold: [36, 163, 55, 255],
    passableThresholdOutline: [36, 163, 55, 255],
    passableThreshold: [36, 163, 55, 50],
    impassableThresholdOutline: [133, 0, 0, 200],
    impassableThreshold: [133, 0, 0, 200],
    curtain: [173, 85, 29, 255],
    rampOutline: [16, 95, 186, 255],
    activeArea: [200, 200, 200, 70],
    activeAreaOutline: [28, 81, 176, 255],
    activePoint: [200, 200, 200, 80],
    activePointOutline: [28, 81, 176, 255],
    path: [200, 200, 200, 255],
    mopPath: [200, 200, 200, 100],
    segment: [
      [[46, 81, 142, 255], [12, 92, 232, 255]],
      [[130, 111, 38, 255], [180, 146, 9, 255]],
      [[39, 111, 158, 255], [15, 152, 242, 255]],
      [[83, 104, 56, 255], [76, 168, 63, 255]],
    ],
    obstacleBg: [28, 81, 176, 255],
    materialColor: [255, 255, 255, 20],
    carpetColorDetected: [255, 255, 255, 35],
    carpetColor: [255, 255, 255, 80],
    settingsIconBackground: [255, 255, 255, 195],
    dark: true,
  },
  mijia_light: {
    name: 'Mijia Light',
    newSegment: [131, 178, 255, 255],
    virtualWall: [255, 45, 45, 200],
    noGo: [230, 30, 30, 128],
    noGoOutline: [255, 45, 45, 200],
    segment: [
      [[131, 178, 255, 255], [105, 142, 204, 255]],
      [[245, 201, 66, 255], [196, 161, 53, 255]],
      [[103, 207, 229, 255], [82, 165, 182, 255]],
      [[255, 155, 101, 255], [204, 124, 81, 255]],
    ],
    obstacleBg: [131, 178, 255, 255],
  },
  mijia_dark: {
    name: 'Mijia Dark',
    floor: [150, 150, 150, 255],
    wall: [119, 133, 153, 255],
    newSegment: [99, 148, 230, 255],
    passiveSegment: [100, 100, 100, 255],
    hiddenSegment: [116, 116, 116, 255],
    noGo: [133, 0, 0, 128],
    noGoOutline: [149, 0, 0, 200],
    noMop: [134, 0, 226, 128],
    noMopOutline: [115, 0, 157, 200],
    virtualWall: [133, 0, 0, 200],
    activeArea: [200, 200, 200, 70],
    activeAreaOutline: [9, 54, 129, 200],
    activePoint: [200, 200, 200, 80],
    activePointOutline: [9, 54, 129, 200],
    path: [200, 200, 200, 255],
    mopPath: [200, 200, 200, 100],
    segment: [
      [[108, 141, 195, 255], [76, 99, 137, 255]],
      [[188, 157, 62, 255], [133, 111, 44, 255]],
      [[88, 161, 176, 255], [62, 113, 123, 255]],
      [[195, 125, 87, 255], [138, 89, 62, 255]],
    ],
    obstacleBg: [108, 141, 195, 255],
    materialColor: [255, 255, 255, 35],
    carpetColorDetected: [255, 255, 255, 50],
    carpetColor: [255, 255, 255, 90],
    settingsIconBackground: [255, 255, 255, 195],
    dark: true,
  },
  grayscale: {
    name: 'Grayscale',
    floor: [100, 100, 100, 255],
    wall: [40, 40, 40, 255],
    passiveSegment: [50, 50, 50, 255],
    hiddenSegment: [55, 55, 55, 255],
    newSegment: [80, 80, 80, 255],
    noGo: [133, 0, 0, 128],
    noGoOutline: [149, 0, 0, 200],
    noMop: [134, 0, 226, 128],
    noMopOutline: [115, 0, 157, 200],
    virtualWall: [133, 0, 0, 200],
    virtualThreshold: [36, 163, 55, 255],
    passableThresholdOutline: [36, 163, 55, 255],
    passableThreshold: [36, 163, 55, 50],
    impassableThresholdOutline: [133, 0, 0, 200],
    impassableThreshold: [133, 0, 0, 200],
    curtain: [173, 85, 29, 255],
    rampOutline: [16, 95, 186, 255],
    activeArea: [221, 221, 221, 60],
    activeAreaOutline: [22, 103, 238, 200],
    activePoint: [221, 221, 221, 80],
    activePointOutline: [22, 103, 238, 200],
    path: [200, 200, 200, 255],
    mopPath: [200, 200, 200, 100],
    segment: [
      [[90, 90, 90, 255], [95, 95, 95, 255]],
      [[80, 80, 80, 255], [85, 85, 85, 255]],
      [[70, 70, 70, 255], [75, 75, 75, 255]],
      [[60, 60, 60, 255], [65, 65, 65, 255]],
    ],
    obstacleBg: [90, 90, 90, 255],
    materialColor: [255, 255, 255, 20],
    carpetColorDetected: [255, 255, 255, 35],
    carpetColor: [255, 255, 255, 80],
    iconBackground: [200, 200, 200, 200],
    settingsIconBackground: [255, 255, 255, 205],
    text: [0, 0, 0, 255],
    textStroke: [0, 0, 0, 100],
    invert: true,
    dark: true,
  },
};

/** The five Tasshack colour schemes, keyed dreame_light, dreame_dark, mijia_light, mijia_dark, grayscale. */
const PALETTES = deepFreeze(Object.fromEntries(Object.entries(SCHEMES)
  .map(([key, overrides]) => [key, { key, ...JSON.parse(JSON.stringify(DREAME_LIGHT)), ...overrides }])));

/**
 * Resolve a palette: a key ('dreame_dark'), a Tasshack/widget name ('Dreame Dark'), or a palette
 * object (missing fields fall back to Dreame Light). Unknown names give Dreame Light.
 */
function resolvePalette(palette) {
  if (palette && typeof palette === 'object') return { ...PALETTES.dreame_light, ...palette };
  const key = String(palette || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return PALETTES[key] || PALETTES.dreame_light;
}

/** The map that render() draws: the nested saved map (rism) when it is usable, else the map itself. */
function renderSource(decoded) {
  const saved = MapCodec.decodeSaved(decoded);
  if (saved && saved.width > 2 && saved.height > 2) return saved;
  return decoded;
}

/**
 * World mm -> rendered-image pixel (flipped), or null outside the rendered map.
 * Replaces device.js _getRenderedMapHeader + the conversion in getRobotPosition.
 */
function worldToImage(decoded, x, y) {
  if (!decoded) return null;
  const src = renderSource(decoded);
  const p = MapCodec.worldToPixel(src, x, y);
  return p ? { x: p.x, y: src.height - 1 - p.y } : null;
}

function idList(value) {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (_) { return []; }
  }
  if (!Array.isArray(v)) return [];
  return v.map((n) => Number(Array.isArray(n) ? n[0] : n)).filter((n) => Number.isInteger(n) && n > 0);
}

function polygonArea(walls) {
  let area = 0;
  const n = walls.length;
  for (let i = 0; i < n; i++) {
    const a = walls[i] || {};
    const b = walls[(i + 1) % n] || {};
    area += (Number(a.beg_pt_x) * Number(b.beg_pt_y)) - (Number(b.beg_pt_x) * Number(a.beg_pt_y));
  }
  return Number.isFinite(area) ? Math.abs(area / 2) : 0;
}

/**
 * Colour index per segment id (Int8Array(64), -1 = none).
 * With seg_inf: Tasshack set_segment_color_index ("as implemented on the app"): the largest room
 * first on v3, then rooms by neighbour count desc and id, each taking the least-used colour that no
 * neighbour already has. On v3 the index is remapped through [0, 2, 3, 1].
 * Without seg_inf: the old app.js colouring (position in `rooms`, else (id - 1) % 4).
 */
function segmentColorIndexes(src, rooms, stats) {
  const result = new Int8Array(64).fill(-1);
  const segInf = src.json && src.json.seg_inf;
  const hasSegInf = segInf && typeof segInf === 'object' && !Array.isArray(segInf) && Object.keys(segInf).length > 0;

  if (!hasSegInf) {
    const order = new Map();
    rooms.forEach((r, i) => {
      const id = Number(r && r.id);
      if (!order.has(id)) order.set(id, i % 4);
    });
    for (const id of stats.ids) result[id] = order.has(id) ? order.get(id) : (id - 1) % 4;
    return result;
  }
  if (stats.ids.length === 0) return result;

  const info = []; // [id, neighbours | null, area]
  for (const k of Object.keys(segInf)) {
    const id = Number(k);
    if (!Number.isInteger(id)) continue;
    const v = segInf[k] && typeof segInf[k] === 'object' ? segInf[k] : {};
    info.push([id, Array.isArray(v.nei_id) ? v.nei_id.map(Number) : null, 0]);
  }
  if (info.length === 0) return result;

  const neighbourKey = (e) => (e[1] && e[1].length ? -e[1].length : 0);
  const byNeighbours = (a, b) => (neighbourKey(a) - neighbourKey(b)) || (a[0] - b[0]);
  let sorted;
  if (src.version === 3) {
    let walls = src.json.walls_info;
    if (walls && typeof walls === 'object' && walls.walls_info) walls = walls.walls_info;
    const storeys = walls && walls.storeys;
    const wallRooms = Array.isArray(storeys) && storeys[0] ? storeys[0].rooms : null;
    if (Array.isArray(wallRooms)) {
      for (const room of wallRooms) {
        if (!room || !Array.isArray(room.walls) || room.walls.length === 0) continue;
        const entry = info.find((e) => e[0] === Number(room.room_id));
        if (entry) entry[2] = polygonArea(room.walls);
      }
    }
    info.sort((a, b) => a[0] - b[0]);
    let largest = info[0];
    for (const e of info) if (e[2] > largest[2]) largest = e;
    sorted = [largest, ...info.filter((e) => e[0] !== largest[0]).sort(byNeighbours)];
  } else {
    sorted = info.slice().sort(byNeighbours);
  }

  const assigned = new Map();
  for (const [id, neighbours] of sorted) {
    const used = [];
    if (neighbours) for (const n of neighbours) if (assigned.has(n)) used.push(assigned.get(n));
    const usage = [[0, 0], [1, 0], [2, 0], [3, 0]];
    for (const c of assigned.values()) usage[c][1]++;
    usage.sort((a, b) => (a[1] - b[1]) || (a[0] - b[0]));
    const free = usage.find(([c]) => !used.includes(c));
    assigned.set(id, free ? free[0] : 0);
  }

  const v3Map = [0, 2, 3, 1];
  for (const [id, c] of assigned) {
    if (id >= 1 && id < 64 && stats.count[id] > 0) result[id] = src.version === 3 ? v3Map[c] : c;
  }
  return result;
}

function colorTable(src, decoded, palette, rooms, stats, activeSegments) {
  const table = new Uint8Array(256 * 4);
  const put = (code, c) => {
    const o = code * 4;
    table[o] = c[0];
    table[o + 1] = c[1];
    table[o + 2] = c[2];
    table[o + 3] = c.length > 3 ? c[3] : 255;
  };

  put(PIXEL_TYPE.OUTSIDE, palette.outside);
  // Tasshack fallback for codes without a colour: 101..199 -> wall, anything else -> new segment.
  for (let code = 1; code < 256; code++) put(code, code > 100 && code < 200 ? palette.wall : palette.newSegment);
  for (let code = 201; code < 232; code++) put(code, [0, 0, 0, 0]); // v3 wall bits == 3: not drawn
  put(PIXEL_TYPE.WALL, palette.wall);
  put(PIXEL_TYPE.FLOOR, palette.floor);
  put(PIXEL_TYPE.NEW_SEGMENT, palette.newSegment);
  put(PIXEL_TYPE.UNKNOWN, palette.floor);
  put(OBSTACLE_WALL, palette.wall);

  const colorIndex = segmentColorIndexes(src, rooms, stats);
  const hiddenList = idList(src.json.delsr);
  const hidden = new Set(hiddenList.length ? hiddenList : idList(decoded.json && decoded.json.delsr));
  const active = new Set(idList(activeSegments));
  const segmentColors = Array.isArray(palette.segment) && palette.segment.length ? palette.segment : PALETTES.dreame_light.segment;
  for (let id = 1; id < 64; id++) {
    if (hidden.has(id)) {
      put(id, palette.hiddenSegment);
      put(100 + id, palette.hiddenSegment);
    } else if (active.size && !active.has(id)) {
      put(id, palette.passiveSegment);
    } else if (colorIndex[id] >= 0) {
      const entry = segmentColors[colorIndex[id] % segmentColors.length];
      put(id, Array.isArray(entry[0]) ? entry[0] : entry); // [normal, selected] pair or a flat colour
    }
  }
  return table;
}

/**
 * Render a decoded map (the nested saved map when present, as before).
 *
 * @param {object} decoded MapCodec DecodedMap (normally the stored 6-3 map)
 * @param {object} [opts]
 * @param {Array<{id:number, name:string}>} [opts.rooms] rooms to label (display names)
 * @param {string|object} [opts.palette] PALETTES key, scheme name ('Dreame Dark') or palette object
 * @param {number[]} [opts.activeSegments] when set, rooms not in this list use passiveSegment
 * @returns {{width, height, pixels, roomLabels, robotPos, chargerPos, mapMeta, dark}|null}
 */
function render(decoded, opts) {
  try {
    if (!decoded || !Buffer.isBuffer(decoded.buf)) return null;
    const o = opts || {};
    const palette = resolvePalette(o.palette);
    const rooms = Array.isArray(o.rooms) ? o.rooms : [];
    const src = renderSource(decoded);
    const { width, height } = src;
    if (!(width > 0) || !(height > 0)) return null;
    if (width * height > MapCodec.MAX_PIXELS) return null; // before allocating 4 bytes per pixel

    const lut = MapCodec.pixelLut(src);
    const stats = MapCodec.segmentStats(src);
    const colors = colorTable(src, decoded, palette, rooms, stats, o.activeSegments);

    const rgba = Buffer.alloc(width * height * 4);
    const buf = src.buf;
    const off = src.pixelsOffset;
    const rows = Math.max(0, Math.min(height, Math.floor((buf.length - off) / width)));
    for (let y = 0; y < rows; y++) {
      const row = off + y * width;
      let out = (height - 1 - y) * width * 4;
      for (let x = 0; x < width; x++, out += 4) {
        const c = lut[buf[row + x]] << 2;
        const alpha = colors[c + 3];
        if (alpha === 0) continue;
        rgba[out] = colors[c];
        rgba[out + 1] = colors[c + 1];
        rgba[out + 2] = colors[c + 2];
        rgba[out + 3] = alpha;
      }
    }

    const roomLabels = [];
    for (const room of rooms) {
      if (!room) continue;
      const id = Number(room.id);
      if (!(id >= 1 && id < 64) || stats.count[id] <= 10) continue;
      const center = MapCodec.segmentCenter(src, id);
      if (!center) continue;
      // The room's map colour, so other views can tint the same room's badge
      const c = id << 2;
      const color = colors[c + 3] > 0 ? [colors[c], colors[c + 1], colors[c + 2]] : null;
      roomLabels.push({
        id: room.id, name: room.name, x: center.x, y: height - 1 - center.y, color,
      });
    }

    const grid = src.gridSize;
    const toImage = (p) => (p && grid > 0
      ? { x: Math.round((p.x - src.left) / grid), y: height - 1 - Math.round((p.y - src.top) / grid) }
      : null);

    return {
      width,
      height,
      pixels: rgba.toString('base64'),
      roomLabels,
      // The live robot/charger come from the outer map. The saved map's header is a snapshot.
      robotPos: toImage(decoded.robot),
      chargerPos: toImage(decoded.charger || src.charger),
      mapMeta: grid > 0 ? { gridSize: grid, left: src.left, top: src.top } : null,
      dark: !!palette.dark,
    };
  } catch (_) {
    return null;
  }
}

/**
 * Map colours of rooms without rendering pixels, so other views can tint a room's badge the way the
 * map paints it. Returns { [roomId]: [r, g, b] }; rooms without a colour are left out.
 * @param {object} decoded MapCodec DecodedMap
 * @param {{rooms?: Array<{id:number}>, palette?: string|object}} [opts]
 */
function roomColors(decoded, opts) {
  try {
    if (!decoded || !Buffer.isBuffer(decoded.buf)) return {};
    const o = opts || {};
    const rooms = Array.isArray(o.rooms) ? o.rooms : [];
    const src = renderSource(decoded);
    if (!(src.width > 0) || !(src.height > 0) || src.width * src.height > MapCodec.MAX_PIXELS) return {};
    const colors = colorTable(src, decoded, resolvePalette(o.palette), rooms, MapCodec.segmentStats(src));
    const out = {};
    for (const room of rooms) {
      const id = Number(room && room.id);
      if (!(id >= 1 && id < 64)) continue;
      const c = id << 2;
      if (colors[c + 3] > 0) out[id] = [colors[c], colors[c + 1], colors[c + 2]];
    }
    return out;
  } catch (err) {
    return {};
  }
}

module.exports = {
  render,
  roomColors,
  PALETTES,
  resolvePalette,
  renderSource,
  worldToImage,
};
