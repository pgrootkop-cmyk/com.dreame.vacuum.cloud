'use strict';
// UI API (api.js + widget APIs): validation, whitelisting, floor guard, cache and VacuumData compat.
// Run: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const APP = path.join(__dirname, '..');
const api = require(path.join(APP, 'api.js'));
const roomsWidget = require(path.join(APP, 'widgets/rooms/api.js'));
const mapWidget = require(path.join(APP, 'widgets/vacuum-map/api.js'));
const consWidget = require(path.join(APP, 'widgets/consumables/api.js'));
const en = JSON.parse(fs.readFileSync(path.join(APP, 'locales/en.json'), 'utf8'));

function translate(key, tokens) {
  const s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), en);
  if (typeof s !== 'string') return key;
  return s.replace(/__([a-zA-Z]+)__/g, (m, n) => (tokens && tokens[n] !== undefined ? String(tokens[n]) : m));
}

function makeHomey({ state = 'docked', paused = false, legacy = false, multiFloor = true, currentMapId = 1 } = {}) {
  const calls = [];
  const device = {
    __id: 'uuid-1',
    getData: () => ({ id: '790067509' }),
    isMultiFloor: () => multiFloor,
    getCurrentMapId: () => currentMapId,
    getRooms: () => [{ id: 1, name: 'A' }],
    getZones: () => ['active-zones'],
    getFloorZones: (m) => [`zones-${m}`],
    getWaypoints: () => ['active-wps'],
    getFloorWaypoints: (m) => [`wps-${m}`],
    getFloorList: () => [{ mapId: 1, name: 'F1' }],
    saveZone: async (z) => { calls.push(['saveZone', z]); return z; },
    deleteZone: async (id) => { calls.push(['deleteZone', id]); },
    saveWaypoint: async (w) => { calls.push(['saveWaypoint', w]); return w; },
    deleteWaypoint: async (id) => { calls.push(['deleteWaypoint', id]); },
    switchFloor: async (m) => { calls.push(['switchFloor', m]); },
  };
  const caps = { vacuumcleaner_state: state, measure_battery: 55, dreame_error: 'None', dreame_suction_level: 'standard', dreame_cleaning_mode: 'sweeping', dreame_water_volume: 'low', dreame_main_brush_left: 80, dreame_filter_left: 9 };
  const data = () => (legacy
    ? { id: '790067509', name: 'Robot', capabilities: caps, rooms: [{ id: 1, name: 'Kitchen' }], store: {} }
    : { id: '790067509', homeyId: 'uuid-1', name: 'Robot', capabilities: caps, state: { vacuum: state, paused, battery: 55 }, supports: { mop: false, cleaningModes: ['sweeping'] }, consumables: [{ key: 'filter', name: 'Filter', percent: 9, hoursLeft: 3, low: true }], rooms: [], floors: [{ mapId: 1, name: 'F1', rooms: [{ id: 2, name: 'Hall' }] }], isMultiFloor: multiFloor, currentMapId });
  const app = {
    log: () => {},
    _findVacuumDevice: async (did) => (did === undefined || did === '790067509' || did === 'uuid-1' ? device : null),
    getVacuumData: () => [data()],
    getVacuumDataForDevice: () => data(),
    getRenderedMap: async (...args) => { calls.push(['getRenderedMap', ...args]); return { width: 1, height: 1, pixels: 'AAAA' }; },
    getRobotPosition: async (did) => { calls.push(['getRobotPosition', did]); return { x: 1, y: 2 }; },
    cleanRooms: async (did, o) => { calls.push(['cleanRooms', did, o]); return { ok: true }; },
    cleanWholeHome: async (did, o) => { calls.push(['cleanWholeHome', did, o]); return { ok: true }; },
    vacuumCommand: async (did, a) => { calls.push(['vacuumCommand', did, a]); },
    resetConsumable: async (did, k) => { calls.push(['resetConsumable', did, k]); return { ok: true }; },
    refreshMap: async (did) => { calls.push(['refreshMap', did]); return { ok: true }; },
    setRoomSettings: async (did, s) => { calls.push(['setRoomSettings', did, s]); return { id: s.roomId, name: s.alias || 'Orig', originalName: 'Orig', hidden: !!s.hidden, defaults: s.defaults }; },
  };
  return { homey: { app, __: translate }, calls, device };
}

test('clean: validated and passed through', async () => {
  const { homey, calls } = makeHomey();
  const r = await api.clean({ homey, body: { did: 'uuid-1', roomIds: ['2', 4, 2], mapId: '1' } });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(calls[0], ['cleanRooms', 'uuid-1', { roomIds: [2, 4], mode: 'room_default', mapId: 1 }]);
  await assert.rejects(api.clean({ homey, body: { did: 'uuid-1', roomIds: [] } }), { message: 'Select at least one room.' });
  await assert.rejects(api.clean({ homey, body: { did: 'uuid-1', roomIds: [1.5] } }), { message: 'Unknown room.' });
  await assert.rejects(api.clean({ homey, body: { roomIds: [1] } }), { message: 'No vacuum selected.' });
  await assert.rejects(api.clean({ homey, body: { did: 'uuid-1', roomIds: [1], mode: 'turbo' } }), { message: 'Unknown cleaning mode.' });
  await assert.rejects(api.clean({ homey, body: null }), { message: 'Invalid request.' });
});

test('cleanHome / command / resetConsumable / refreshMap', async () => {
  const { homey, calls } = makeHomey();
  await api.cleanHome({ homey, body: { did: 'uuid-1' } });
  assert.deepEqual(calls.pop(), ['cleanWholeHome', 'uuid-1', { mode: 'current' }]);
  await assert.rejects(api.cleanHome({ homey, body: { did: 'uuid-1', mode: 'room_default' } }), { message: 'Unknown cleaning mode.' });
  assert.deepEqual(await api.command({ homey, body: { did: 'uuid-1', action: 'pause' } }), { ok: true });
  assert.deepEqual(calls.pop(), ['vacuumCommand', 'uuid-1', 'pause']);
  await assert.rejects(api.command({ homey, body: { did: 'uuid-1', action: 'selfDestruct' } }), { message: 'Unknown command.' });
  await api.resetConsumable({ homey, body: { did: 'uuid-1', key: 'main_brush' } });
  assert.deepEqual(calls.pop(), ['resetConsumable', 'uuid-1', 'main_brush']);
  await assert.rejects(api.resetConsumable({ homey, body: { did: 'uuid-1', key: '../x' } }), { message: 'Unknown part.' });
  await api.refreshMap({ homey, body: { did: '790067509' } });
  assert.deepEqual(calls.pop(), ['refreshMap', '790067509']);
});

test('setRoomSettings: whitelist, alias rules, full defaults', async () => {
  const { homey, calls } = makeHomey();
  const room = await api.setRoomSettings({ homey, body: { did: '790067509', mapId: 1, roomId: '3', alias: '  Big\u0007  kitchen ', hidden: 'true', defaults: { suction: 'turbo', repeats: '2' }, evil: 1 } });
  assert.deepEqual(calls.pop(), ['setRoomSettings', '790067509', { mapId: 1, roomId: 3, alias: 'Big kitchen', hidden: true, defaults: { mode: null, suction: 'turbo', water: null, repeats: 2 } }]);
  assert.equal(room.name, 'Big kitchen');
  assert.deepEqual(room.defaults, { mode: null, suction: 'turbo', water: null, repeats: 2 });
  await api.setRoomSettings({ homey, body: { did: '790067509', roomId: 3, alias: null } });
  assert.deepEqual(calls.pop(), ['setRoomSettings', '790067509', { mapId: null, roomId: 3, alias: '' }]);
  await assert.rejects(api.setRoomSettings({ homey, body: { did: '790067509', roomId: 3, alias: 'x'.repeat(41) } }), { message: 'Names must be 1 to 40 characters long.' });
  await assert.rejects(api.setRoomSettings({ homey, body: { did: '790067509', roomId: 3, defaults: { suction: 'max' } } }), { message: 'Invalid room setting.' });
  await assert.rejects(api.setRoomSettings({ homey, body: { did: '790067509', roomId: 3, defaults: { repeats: 4 } } }), { message: 'Invalid room setting.' });
  await assert.rejects(api.setRoomSettings({ homey, body: { did: '790067509', roomId: 3, hidden: 'yes' } }), { message: 'Invalid room setting.' });
  await assert.rejects(api.setRoomSettings({ homey, body: { did: '790067509', roomId: 0 } }), { message: 'Unknown room.' });
});

test('saveZone: server id, whitelisted fields, normalized coords, floor guard (L7)', async () => {
  const { homey, calls } = makeHomey();
  const z = await api.saveZone({ homey, body: { did: '790067509', mapId: 1, zone: { id: 'hacked', name: ' Rug ', coords: [500.4, 300, -200, '-100'], pixelCoords: [10, 20, 5, 8], extra: '<script>' } } });
  const saved = calls.pop()[1];
  assert.match(saved.id, /^zone_\d+_[0-9a-f]{6}$/);
  assert.deepEqual(Object.keys(saved), ['id', 'name', 'coords', 'pixelCoords']);
  assert.deepEqual(saved.coords, [-200, -100, 500, 300]);
  assert.deepEqual(saved.pixelCoords, [5, 8, 10, 20]);
  assert.equal(saved.name, 'Rug');
  assert.equal(z.id, saved.id);
  await assert.rejects(api.saveZone({ homey, body: { did: '790067509', zone: { name: 'x', coords: [0, 0, NaN, 1] } } }), { message: 'This zone is not valid. Draw it again.' });
  await assert.rejects(api.saveZone({ homey, body: { did: '790067509', zone: { name: 'x', coords: [0, 0, 0, 10] } } }), { message: 'This zone is not valid. Draw it again.' });
  await assert.rejects(api.saveZone({ homey, body: { did: '790067509', zone: { name: '', coords: [0, 0, 5, 5] } } }), { message: 'Names must be 1 to 40 characters long.' });
  await assert.rejects(api.saveZone({ homey, body: { did: '790067509', mapId: 2, zone: { name: 'x', coords: [0, 0, 5, 5] } } }), { message: 'Zones and waypoints can only be changed on the active floor.' });
  await assert.rejects(api.saveZone({ homey, body: { did: 'nope', zone: { name: 'x', coords: [0, 0, 5, 5] } } }), { message: 'Vacuum not found.' });
});

test('saveWaypoint and deletes', async () => {
  const { homey, calls } = makeHomey();
  await api.saveWaypoint({ homey, body: { did: '790067509', waypoint: { id: 'x', name: 'Door', coords: [1.6, '2'], pixelCoords: [3, 4], foo: 1 } } });
  const wp = calls.pop()[1];
  assert.match(wp.id, /^wp_\d+_[0-9a-f]{6}$/);
  assert.deepEqual(wp, { id: wp.id, name: 'Door', coords: [2, 2], pixelCoords: [3, 4] });
  await assert.rejects(api.saveWaypoint({ homey, body: { did: '790067509', waypoint: { name: 'Door', coords: [1] } } }), { message: 'This waypoint is not valid. Place it again.' });
  assert.deepEqual(await api.deleteZoneGet({ homey, query: { did: '790067509', zoneId: 'zone_1_abc' } }), { ok: true });
  assert.deepEqual(calls.pop(), ['deleteZone', 'zone_1_abc']);
  await assert.rejects(api.deleteZoneGet({ homey, query: { did: '790067509', zoneId: '<x>' } }), { message: 'Invalid request.' });
  await assert.rejects(api.deleteWaypointGet({ homey, query: { did: '790067509', wpId: 'wp_1', mapId: '2' } }), { message: 'Zones and waypoints can only be changed on the active floor.' });
});

test('switchFloor: refused while a task runs', async () => {
  let h = makeHomey({ state: 'cleaning' });
  await assert.rejects(api.switchFloor({ homey: h.homey, query: { did: '790067509', mapId: '2' } }), { message: 'The robot is cleaning. Try again when it has finished.' });
  h = makeHomey({ state: 'stopped', paused: true });
  await assert.rejects(api.switchFloor({ homey: h.homey, query: { did: '790067509', mapId: '2' } }), { message: 'The robot is cleaning. Try again when it has finished.' });
  h = makeHomey({ state: 'docked' });
  assert.deepEqual(await api.switchFloor({ homey: h.homey, query: { did: '790067509', mapId: '2' } }), { ok: true });
  assert.deepEqual(h.calls.pop(), ['switchFloor', 2]);
  await assert.rejects(api.switchFloor({ homey: h.homey, query: { did: '790067509' } }), { message: 'Unknown floor.' });
});

test('rendered map: color scheme normalized, view-only mapId, short cache', async () => {
  const { homey, calls } = makeHomey();
  await api.refreshMap({ homey, body: { did: '790067509' } }); // clears the module cache
  calls.length = 0;
  await mapWidget.getMapData({ homey, query: { did: 'uuid-1', colorScheme: 'Dreame Dark' } });
  await mapWidget.getMapData({ homey, query: { did: 'uuid-1', colorScheme: 'Dreame Dark' } });
  await api.getRenderedMap({ homey, query: { did: '790067509', colorScheme: 'bogus', mapId: '2' } });
  assert.deepEqual(calls, [['getRenderedMap', 'uuid-1', 'dreame_dark', null], ['getRenderedMap', '790067509', 'dreame_light', 2]]);
  await api.refreshMap({ homey, body: { did: '790067509' } });
  calls.length = 0;
  await mapWidget.getMapData({ homey, query: { did: 'uuid-1', colorScheme: 'Dreame Dark' } });
  assert.equal(calls.length, 1, 'cache invalidated by refreshMap');
  await mapWidget.getRobotPosition({ homey, query: { did: 'uuid-1' } });
  await mapWidget.getRobotPosition({ homey, query: { did: 'uuid-1' } });
  assert.equal(calls.filter((c) => c[0] === 'getRobotPosition').length, 1);
  await assert.rejects(api.getRenderedMap({ homey, query: { did: 'uuid-1', mapId: 'abc' } }), { message: 'Unknown floor.' });
  // legacy widget without a selected device still gets the first vacuum
  await api.refreshMap({ homey, body: { did: '790067509' } });
  calls.length = 0;
  await mapWidget.getMapData({ homey, query: {} });
  assert.deepEqual(calls[0], ['getRenderedMap', undefined, 'dreame_light', null]);
});

test('getDevice normalizes partial (legacy) VacuumData', async () => {
  const { homey } = makeHomey({ legacy: true });
  const d = await roomsWidget.getDeviceData({ homey, query: { did: 'uuid-1' } });
  assert.equal(d.state.vacuum, 'docked');
  assert.equal(d.state.battery, 55);
  assert.equal(d.state.error, null);
  assert.equal(d.supports.mop, true);
  assert.deepEqual(d.supports.suctionLevels, ['quiet', 'standard', 'strong', 'turbo']);
  assert.deepEqual(d.consumables.map((c) => [c.key, c.percent, c.low]), [['main_brush', 80, false], ['filter', 9, true]]);
  assert.deepEqual(d.rooms[0], { id: 1, name: 'Kitchen', mapId: null, originalName: 'Kitchen', hidden: false, defaults: { mode: null, suction: null, water: null, repeats: null } });
  assert.deepEqual(d.floors, []);
  // widgets get null for a removed vacuum; the app API throws a coded, readable error
  assert.equal(await roomsWidget.getDeviceData({ homey, query: { did: 'gone' } }), null);
  assert.equal(await mapWidget.getDeviceData({ homey, query: { did: 'gone' } }), null);
  await assert.rejects(api.getDevice({ homey, query: { did: 'gone' } }), { message: 'Vacuum not found.', code: 'deviceNotFound' });
});

test('getDevice keeps Contract A fields from the backend', async () => {
  const { homey } = makeHomey();
  const d = await consWidget.getDeviceData({ homey, query: { did: 'uuid-1' } });
  assert.equal(d.supports.mop, false);
  assert.deepEqual(d.supports.cleaningModes, ['sweeping']);
  assert.deepEqual(d.consumables, [{ key: 'filter', name: 'Filter', percent: 9, hoursLeft: 3, low: true }]);
  assert.equal(d.floors[0].current, true);
  assert.deepEqual(d.floors[0].rooms[0].mapId, 1);
  const list = await api.getVacuumData({ homey });
  assert.equal(list.length, 1);
  assert.equal(list[0].state.vacuum, 'docked');
});

test('widget routes delegate to the validated handlers', async () => {
  const { homey, calls } = makeHomey();
  await roomsWidget.clean({ homey, body: { did: 'uuid-1', roomIds: [1], mode: 'mopping', mapId: null } });
  assert.deepEqual(calls.pop(), ['cleanRooms', 'uuid-1', { roomIds: [1], mode: 'mopping', mapId: null }]);
  await roomsWidget.cleanHome({ homey, body: { did: 'uuid-1', mode: 'sweeping' } });
  assert.deepEqual(calls.pop(), ['cleanWholeHome', 'uuid-1', { mode: 'sweeping' }]);
  await roomsWidget.command({ homey, body: { did: 'uuid-1', action: 'dock' } });
  assert.deepEqual(calls.pop(), ['vacuumCommand', 'uuid-1', 'dock']);
  await consWidget.resetConsumable({ homey, body: { did: 'uuid-1', key: 'filter' } });
  assert.deepEqual(calls.pop(), ['resetConsumable', 'uuid-1', 'filter']);
  await assert.rejects(roomsWidget.command({ homey, body: { action: 'dock' } }), { message: 'No vacuum selected.' });
});

test('manifest api blocks have handlers', () => {
  const app = JSON.parse(fs.readFileSync(path.join(APP, '.homeycompose/app.json'), 'utf8'));
  for (const key of Object.keys(app.api)) assert.equal(typeof api[key], 'function', `api.js handler ${key}`);
  for (const [id, mod] of [['rooms', roomsWidget], ['vacuum-map', mapWidget], ['consumables', consWidget]]) {
    const w = JSON.parse(fs.readFileSync(path.join(APP, `widgets/${id}/widget.compose.json`), 'utf8'));
    for (const key of Object.keys(w.api)) assert.equal(typeof mod[key], 'function', `${id} handler ${key}`);
  }
});

// ── Page scripts (map widget, settings) in a VM with a minimal DOM ──────────

const vm = require('vm');

/** 2D context that records arc() and fillRect() calls; everything else is a no-op. */
function recordingContext(name, log) {
  return new Proxy({}, {
    get(target, key) {
      if (key === 'arc') return (x, y) => log.push({ op: 'arc', name, x, y });
      if (key === 'fillRect') return (x, y, w, h) => log.push({ op: 'fillRect', name, x, y, w, h });
      if (key === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
      if (key in target) return target[key];
      return () => {};
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
}

/** Runs the inline scripts of a page with stub elements (by id) and intervals that tests fire. */
function loadPage(file) {
  const html = fs.readFileSync(path.join(APP, file), 'utf8');
  const log = [];
  const elements = {};
  const element = (id) => {
    if (!elements[id]) {
      elements[id] = {
        id, style: {}, hidden: false, value: '', textContent: '', disabled: false, firstChild: null,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        firstElementChild: { style: {} },
        getContext: () => recordingContext(id, log),
        appendChild() {},
        addEventListener() {},
        attrs: {},
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
      };
    }
    return elements[id];
  };
  const timers = [];
  const context = vm.createContext({
    console: { log() {}, error() {} },
    Promise,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    document: {
      hidden: false,
      getElementById: element,
      createElement: () => ({ style: {}, getContext: () => recordingContext('offscreen', log) }),
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
    },
    setInterval: (fn, ms) => timers.push({ fn, ms, on: true }),
    clearInterval: (n) => { if (timers[n - 1]) timers[n - 1].on = false; },
  });
  vm.runInContext([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n'), context);
  return {
    context,
    log,
    element,
    fire: ms => timers.filter(t => t.on && t.ms === ms).forEach(t => t.fn()),
    active: ms => timers.some(t => t.on && t.ms === ms),
    flush: () => new Promise(resolve => setTimeout(resolve, 5)),
    dots: name => log.filter(e => e.op === 'arc' && e.name === name).map(({ x, y }) => ({ x, y })),
  };
}

// 40 x 30 map: the widget and the settings page draw it at scale 3
const mapData = robotPos => ({
  width: 40, height: 30, pixels: Buffer.alloc(40 * 30 * 4).toString('base64'), robotPos, mapMeta: { gridSize: 50, left: -1000, top: -750 },
});

function startMapWidget(routes) {
  const page = loadPage('widgets/vacuum-map/public/index.html');
  const calls = [];
  page.context.onHomeyReady({
    getSettings: () => ({}),
    getDeviceIds: () => ['uuid-1'],
    ready() {},
    __: key => key,
    api: (method, url) => {
      const route = url.split('?')[0];
      calls.push(route);
      return Promise.resolve(routes[route]());
    },
  });
  return { ...page, calls, lastDot: () => page.dots('canvas').pop() };
}

test('map widget: when a clean ends, the robot dot moves to the map position (the dock)', async () => {
  let state = 'cleaning';
  let mapPos = { x: 10, y: 10 };
  const w = startMapWidget({
    '/data': () => ({ state: { vacuum: state, battery: 50 } }),
    '/map': () => mapData(mapPos),
    '/robot-pos': () => (state === 'cleaning' ? { x: 20, y: 20 } : { x: 2, y: 28 }),
  });
  await w.flush();
  assert.deepEqual(w.lastDot(), { x: 60, y: 60 }); // live position
  w.fire(30000); // a newer map while cleaning keeps the newer live position
  await w.flush();
  assert.deepEqual(w.lastDot(), { x: 60, y: 60 });

  state = 'docked';
  mapPos = { x: 2, y: 28 };
  w.fire(10000); // status check: stopped, final map
  await w.flush();
  assert.deepEqual(w.lastDot(), { x: 6, y: 84 });
  assert.ok(w.active(60000) && !w.active(5000));
});

test('map widget: the idle check refreshes a robot dot from a stale (cached) map', async () => {
  let pos = null;
  const w = startMapWidget({
    '/data': () => ({ state: { vacuum: 'docked', battery: 50 } }),
    '/map': () => mapData({ x: 20, y: 20 }),
    '/robot-pos': () => pos,
  });
  await w.flush();
  assert.deepEqual(w.lastDot(), { x: 60, y: 60 });
  pos = { x: 2, y: 28 };
  w.fire(60000);
  await w.flush();
  assert.deepEqual(w.lastDot(), { x: 6, y: 84 });
});

test('map widget: while idle the map is retried until one is shown', async () => {
  let map = null;
  const w = startMapWidget({
    '/data': () => ({ state: { vacuum: 'docked', battery: 80 } }),
    '/map': () => map,
    '/robot-pos': () => null,
  });
  await w.flush();
  assert.equal(w.element('canvas').style.display, 'none');
  assert.equal(w.element('noMapText').textContent, 'widgets.map.noMap');
  map = mapData({ x: 2, y: 28 });
  w.fire(60000);
  await w.flush();
  assert.equal(w.element('canvas').style.display, 'block');
  assert.equal(w.element('noMap').style.display, 'none');
  w.calls.length = 0;
  w.fire(60000);
  await w.flush();
  assert.deepEqual(w.calls, ['/data', '/robot-pos']); // a map is shown: no more map requests
});

test('map widget: after "device not found" the idle check finds the vacuum and restores the map', async () => {
  let dev = null;
  const w = startMapWidget({
    '/data': () => dev,
    '/map': () => (dev ? mapData(null) : null),
    '/robot-pos': () => null,
  });
  await w.flush();
  assert.equal(w.element('noMapText').textContent, 'common.deviceNotFound');
  assert.equal(w.element('canvas').style.display, 'none');
  assert.ok(w.active(60000));
  dev = { state: { vacuum: 'docked', battery: 80 } };
  w.fire(60000);
  await w.flush();
  assert.equal(w.element('canvas').style.display, 'block');
  assert.equal(w.element('noMap').style.display, 'none');
});

function startSettings(routes) {
  const page = loadPage('settings/index.html');
  const calls = [];
  page.context.H = {
    __: key => key,
    api: (method, url, body, cb) => {
      const route = url.split('?')[0];
      calls.push([method, route, body]);
      cb(null, routes[route] ? routes[route](body) : null);
    },
    alert() {},
  };
  // Status, rooms and the other sections are not under test.
  for (const fn of ['renderStatus', 'renderConsumables', 'renderFloorSection', 'updateFloorControls', 'updatePolling', 'loadZones', 'loadWaypoints']) {
    page.context[fn] = () => {};
  }
  const S = page.context.S;
  S.did = 'd1';
  return { ...page, calls, S };
}

const settingsDevice = (vacuum, currentMapId = 1) => ({
  id: 'd1', state: { vacuum }, currentMapId, isMultiFloor: false, floors: [],
});

test('settings: when a clean ends the robot dot moves to the map position; a floor change clears it', async () => {
  const s = startSettings({ '/renderedMap': () => mapData({ x: 2, y: 28 }) });
  s.S.device = settingsDevice('cleaning');
  s.S.map.lastRobotPos = { x: 20, y: 20 }; // last polled position while cleaning
  s.context.applyDeviceUpdate(settingsDevice('docked'));
  await s.flush();
  assert.deepEqual(s.S.map.lastRobotPos, { x: 2, y: 28 });
  assert.deepEqual(s.dots('mapCanvas').pop(), { x: 6, y: 84 });

  // While the robot moves, the polled position stays ahead of the map's
  s.S.device = settingsDevice('cleaning');
  s.S.map.lastRobotPos = { x: 20, y: 20 };
  s.context.loadMap({ silent: true });
  await s.flush();
  assert.deepEqual(s.S.map.lastRobotPos, { x: 20, y: 20 });

  s.context.applyDeviceUpdate(settingsDevice('cleaning', 2)); // another floor became active
  assert.equal(s.S.map.lastRobotPos, null);
});

test('settings: zones and waypoints are drawn from world coordinates with the current map', () => {
  const s = startSettings({ '/zones': () => ({ ok: true }) });
  s.S.device = settingsDevice('docked');
  Object.assign(s.S.map, {
    ctx: s.element('mapCanvas').getContext('2d'), scale: 3, width: 40, height: 30, meta: { gridSize: 50, left: -1000, top: -750 },
  });
  s.S.zones = [
    { id: 'z1', name: 'Rug', coords: [-500, -250, 0, 250] }, // made by a flow: world coordinates only
    { id: 'z2', name: 'Old', coords: [-500, -250, 0, 250], pixelCoords: [0, 0, 5, 5] }, // stale pixels
  ];
  s.S.waypoints = [{ id: 'w1', name: 'Door', coords: [0, 0], pixelCoords: [1, 1] }];
  const rects = () => s.log.filter(e => e.op === 'fillRect').map(({ x, y, w, h }) => [x, y, w, h]);
  s.context.drawZonesOverlay();
  s.context.drawWaypointsOverlay();
  // x: (-500 + 1000) / 50 = 10 .. 20; rows flipped: world y 250 -> 29 - 20 = 9, y -250 -> 19
  assert.deepEqual(rects(), [[30, 27, 30, 30], [30, 27, 30, 30]]);
  assert.deepEqual(s.dots('mapCanvas'), [{ x: 60, y: 42 }]);

  // The map grew 10 px to the left: the overlays move with it
  s.S.map.meta = { gridSize: 50, left: -1500, top: -750 };
  s.log.length = 0;
  s.context.drawZonesOverlay();
  assert.deepEqual(rects()[0], [60, 27, 30, 30]);

  // A zone drawn on the canvas is saved in world coordinates and drawn back at the same place
  s.S.draw = { active: true, hasRect: true, startX: 33, startY: 24, endX: 90, endY: 66 };
  s.element('zoneNameInput').value = 'Desk';
  s.context.saveDrawnZone();
  s.S.zones = [s.calls.find(c => c[0] === 'PUT' && c[1] === '/zones')[2].zone];
  s.log.length = 0;
  s.context.drawZonesOverlay();
  const [x, y, w, h] = rects()[0];
  assert.deepEqual([x, y, x + w, y + h], [33, 24, 90, 66]);
});
