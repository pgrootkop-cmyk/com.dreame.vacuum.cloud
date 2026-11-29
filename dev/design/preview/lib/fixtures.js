/*
 * Contract A fixtures for the preview harness (docs/upgrade-2026-11/09-implementation-plan.md).
 * Every scenario builds a fresh household: one or more vacuums with VacuumData plus the private
 * bits the mock backend needs (floor plans, zones and waypoints per floor, a simulated clean).
 * All names and numbers are synthetic demo data.
 */
(function (global) {
  'use strict';

  // ── Floor plans (1 px = 50 mm, y grows downwards like the rendered map) ─────────────────────

  var GROUND = {
    width: 182, height: 132, gridSize: 50, left: -4550, top: -3300,
    charger: { x: 165, y: 70 },
    rooms: [
      { id: 1, rects: [[10, 10, 80, 62]], material: 'wood', carpet: [24, 24, 58, 46] },
      { id: 2, rects: [[80, 10, 124, 62]], material: 'tile' },
      { id: 6, rects: [[124, 10, 170, 62]], material: 'wood' },
      { id: 5, rects: [[10, 62, 172, 76]], material: 'tile' },
      { id: 4, rects: [[10, 76, 46, 118]], material: 'tile' },
      { id: 3, rects: [[46, 76, 96, 118]], material: 'wood' },
      { id: 7, rects: [[96, 76, 150, 124]], material: 'wood' },
      { id: 8, rects: [[150, 76, 172, 112]], material: 'tile' },
    ],
    doors: [[40, 61, 49, 62], [98, 61, 107, 62], [140, 61, 149, 62], [22, 75, 31, 76], [60, 75, 69, 76], [112, 75, 121, 76], [149, 90, 150, 99], [79, 30, 80, 40]],
  };

  var UPSTAIRS = {
    width: 152, height: 110, gridSize: 50, left: -3800, top: -2700,
    charger: null,
    rooms: [
      { id: 12, rects: [[10, 10, 60, 60]], material: 'wood', carpet: [20, 20, 44, 40] },
      { id: 11, rects: [[60, 30, 96, 96]], material: 'wood' },
      { id: 13, rects: [[96, 10, 142, 56]], material: 'wood' },
      { id: 14, rects: [[10, 60, 60, 96]], material: 'tile' },
      { id: 15, rects: [[96, 56, 142, 96]], material: 'tile' },
    ],
    loose: [[60, 10, 96, 30]],
    doors: [[59, 40, 60, 49], [59, 70, 60, 79], [95, 36, 96, 45], [95, 70, 96, 79]],
  };

  // 14 rooms on a grid: stress test for chips, lists and labels.
  function gridPlan() {
    var rects = [
      [10, 10, 48, 46], [48, 10, 86, 46], [86, 10, 124, 46], [124, 10, 162, 46], [162, 10, 200, 46],
      [10, 46, 200, 56],
      [10, 56, 48, 82], [48, 56, 124, 82], [124, 56, 200, 82],
      [10, 82, 48, 118], [48, 82, 86, 118], [86, 82, 124, 118], [124, 82, 162, 118], [162, 82, 200, 118],
    ];
    var rooms = rects.map(function (r, i) {
      return { id: i + 1, rects: [r], material: i === 5 ? 'tile' : (i % 2 ? 'tile' : 'wood') };
    });
    var doors = [[24, 45, 32, 46], [62, 45, 70, 46], [100, 45, 108, 46], [138, 45, 146, 46], [176, 45, 184, 46],
      [24, 55, 32, 56], [80, 55, 88, 56], [156, 55, 164, 56], [47, 90, 48, 98], [123, 90, 124, 98]];
    return { width: 210, height: 128, gridSize: 50, left: -5000, top: -3000, charger: { x: 196, y: 51 }, rooms: rooms, doors: doors };
  }

  // ── Building blocks ─────────────────────────────────────────────────────────────────────────

  function room(id, originalName, opts) {
    var o = opts || {};
    return {
      id: id,
      mapId: o.mapId === undefined ? null : o.mapId,
      name: o.alias || originalName,
      originalName: originalName,
      hidden: !!o.hidden,
      defaults: {
        mode: o.mode || null,
        suction: o.suction || null,
        water: o.water || null,
        repeats: o.repeats || null,
      },
    };
  }

  var ALL_MODES = ['sweeping', 'mopping', 'sweeping_and_mopping', 'mopping_after_sweeping'];
  var SUCTION = ['quiet', 'standard', 'strong', 'turbo'];
  var WATER = ['low', 'medium', 'high'];

  function mopSupports() {
    return { mop: true, cleaningModes: ALL_MODES.slice(), suctionLevels: SUCTION.slice(), waterLevels: WATER.slice(), maxSuction: true, perRoomSettings: true, resume: true };
  }
  function vacuumOnlySupports() {
    return { mop: false, cleaningModes: ['sweeping'], suctionLevels: SUCTION.slice(), waterLevels: [], maxSuction: false, perRoomSettings: true, resume: true };
  }

  function cons(key, name, percent, hoursLeft) {
    return { key: key, name: name, percent: percent, hoursLeft: hoursLeft, low: typeof percent === 'number' && percent <= 10 };
  }

  function groundRooms(mapId) {
    var m = mapId === undefined ? null : mapId;
    return [
      room(1, 'Living Room', { mapId: m, suction: 'turbo' }),
      room(2, 'Kitchen', { mapId: m, mode: 'sweeping_and_mopping', suction: 'strong', water: 'medium' }),
      room(6, 'Study', { mapId: m, alias: 'Office' }),
      room(5, 'Hallway', { mapId: m, repeats: 2 }),
      room(4, 'Bathroom', { mapId: m, mode: 'mopping', water: 'high', repeats: 2 }),
      room(3, 'Bedroom', { mapId: m, alias: 'Kids’ room', suction: 'quiet' }),
      room(7, 'Primary Bedroom', { mapId: m }),
      room(8, 'Balcony', { mapId: m, hidden: true, mode: 'sweeping', suction: 'turbo' }),
    ];
  }

  function upstairsRooms(mapId) {
    return [
      room(12, 'Bedroom 2', { mapId: mapId }),
      room(11, 'Landing', { mapId: mapId, suction: 'strong' }),
      room(13, 'Bedroom 3', { mapId: mapId, alias: 'Guest room' }),
      room(14, 'Bathroom 2', { mapId: mapId, mode: 'mopping', water: 'high' }),
      room(15, 'Laundry', { mapId: mapId, hidden: true }),
    ];
  }

  function l20Consumables() {
    return [
      cons('main_brush', 'Main brush', 82, 246),
      cons('side_brush', 'Side brush', 64, 128),
      cons('filter', 'Filter', 41, 62),
      cons('mop_pad', 'Mop pad', 7, 6),
      cons('sensor', 'Sensors', 18, 5),
      cons('detergent', 'Detergent', 55, null),
      cons('squeegee', 'Squeegee', 26, 40),
      cons('silver_ion', 'Silver ion', null, null),
      cons('dirty_water_channel', 'Dirty water channel', 96, 288),
    ];
  }

  function x40Consumables() {
    return [
      cons('main_brush', 'Main brush', 91, 273),
      cons('side_brush', 'Side brush', 77, 154),
      cons('filter', 'Filter', 9, 14),
      cons('mop_pad', 'Mop pad', 58, 46),
      cons('sensor', 'Sensors', 100, 30),
      cons('detergent', 'Detergent', 22, null),
      cons('scale_inhibitor', 'Scale inhibitor', 70, null),
    ];
  }

  function baseState(over) {
    var s = {
      vacuum: 'docked', operational: 'idle', operationalLabel: 'Idle', battery: 100, charging: false,
      error: null, warning: null, currentRoomId: null, currentRoom: null,
      cleanedArea: null, cleaningTime: null, progress: null, paused: false,
    };
    Object.keys(over || {}).forEach(function (k) { s[k] = over[k]; });
    return s;
  }

  function capsFor(state, extra) {
    var c = {
      vacuumcleaner_state: state.vacuum,
      measure_battery: state.battery,
      dreame_error: state.error || 'None',
      dreame_current_room: state.currentRoom || '',
      dreame_cleaned_area: state.cleanedArea,
      dreame_cleaning_time: state.cleaningTime,
      dreame_cleaning_progress: state.progress,
      dreame_suction_level: 'strong',
      dreame_cleaning_mode: 'sweeping_and_mopping',
      dreame_water_volume: 'medium',
      dreame_cleangenius: 'off',
    };
    Object.keys(extra || {}).forEach(function (k) { c[k] = extra[k]; });
    return c;
  }

  function l20(id, stateOver, extra) {
    var state = baseState(stateOver);
    var e = extra || {};
    return {
      vacuumData: {
        id: id || '790067509',
        homeyId: 'b6f6d3c2-6d1f-4f4e-9b1b-l20ultra0001',
        name: e.name || 'Dreame L20 Ultra',
        model: 'dreame.vacuum.r2253w',
        state: state,
        capabilities: capsFor(state, e.caps),
        isMultiFloor: false,
        currentMapId: null,
        rooms: groundRooms(null),
        floors: [],
        zones: [], waypoints: [],
        consumables: e.consumables || l20Consumables(),
        shortcuts: [{ id: 1, name: 'After dinner', running: false }, { id: 2, name: 'Deep clean kitchen', running: false }],
        supports: mopSupports(),
        store: { model: 'dreame.vacuum.r2253w', mapObjectName: 'ali_dreame/DEMO/790067509/0' },
      },
      plans: { single: GROUND },
      zones: { single: [{ id: 'zone_demo_1', name: 'Under the dining table', coords: [-3150, -1250, -1550, -150], pixelCoords: [28, 24, 60, 46] }] },
      waypoints: { single: [{ id: 'wp_demo_1', name: 'Kitchen corner', coords: [1150, 2050], pixelCoords: [114, 18] }, { id: 'wp_demo_2', name: 'Front door', coords: [-3850, -650], pixelCoords: [14, 70] }] },
    };
  }

  function x40(stateOver, extra) {
    var state = baseState(stateOver);
    var e = extra || {};
    var ground = groundRooms(1);
    var up = upstairsRooms(2);
    return {
      vacuumData: {
        id: '100000002',
        homeyId: 'c1d2e3f4-0000-4c4c-8e8e-x40ultra0001',
        name: e.name || 'Dreame X40 Ultra',
        model: 'dreame.vacuum.r2449a',
        state: state,
        capabilities: capsFor(state, Object.assign({ dreame_cleangenius: 'routine' }, e.caps || {})),
        isMultiFloor: true,
        currentMapId: 1,
        rooms: ground,
        floors: [
          { mapId: 1, name: 'Ground floor', current: true, rooms: ground },
          { mapId: 2, name: 'Upstairs', current: false, rooms: up },
        ],
        zones: [], waypoints: [],
        consumables: x40Consumables(),
        shortcuts: [{ id: 1, name: 'Quick clean', running: false }],
        supports: mopSupports(),
        store: { model: 'dreame.vacuum.r2449a', mapObjectName: 'ali_dreame/DEMO/100000002/0' },
      },
      plans: { 1: GROUND, 2: UPSTAIRS },
      zones: { 1: [{ id: 'zone_demo_2', name: 'Sofa corner', coords: [-3350, 150, -2250, 1050], pixelCoords: [24, 18, 46, 36] }], 2: [] },
      waypoints: { 1: [{ id: 'wp_demo_3', name: 'Dog bowl', coords: [450, 1650], pixelCoords: [100, 26] }], 2: [{ id: 'wp_demo_4', name: 'Top of the stairs', coords: [-850, 1300], pixelCoords: [78, 26] }] },
    };
  }

  function d10(stateOver) {
    var state = baseState(stateOver);
    var rooms = groundRooms(null).map(function (r) { r.defaults.mode = null; r.defaults.water = null; return r; });
    return {
      vacuumData: {
        id: '100000003',
        homeyId: 'a9b8c7d6-1111-4a4a-9c9c-d10plus00001',
        name: 'Dreame D10 Plus',
        model: 'dreame.vacuum.r2205',
        state: state,
        capabilities: capsFor(state, { dreame_cleaning_mode: undefined, dreame_water_volume: undefined, dreame_cleangenius: undefined }),
        isMultiFloor: false,
        currentMapId: null,
        rooms: rooms,
        floors: [],
        zones: [], waypoints: [],
        consumables: [cons('main_brush', 'Main brush', 47, 140), cons('side_brush', 'Side brush', 12, 24), cons('filter', 'Filter', 63, 95), cons('sensor', 'Sensors', 88, 26)],
        shortcuts: [],
        supports: vacuumOnlySupports(),
        store: { model: 'dreame.vacuum.r2205', mapObjectName: 'ali_dreame/DEMO/100000003/0' },
      },
      plans: { single: GROUND },
      zones: { single: [] },
      waypoints: { single: [] },
    };
  }

  function many() {
    var plan = gridPlan();
    var names = ['Living Room', 'Kitchen', 'Dining Room', 'Primary Bedroom with walk-in wardrobe', 'Hallway', 'Bathroom', 'Children’s playroom', 'Guest bedroom', 'Study', 'Utility room', 'Conservatory', 'Downstairs toilet', 'Boot room', 'Library'];
    var rooms = plan.rooms.map(function (r, i) {
      return room(r.id, names[i] || ('Room ' + r.id), { suction: i % 4 === 0 ? 'turbo' : null, mode: i % 5 === 1 ? 'mopping' : null, hidden: i === 11 });
    });
    var dev = l20('790067510', { battery: 87 }, { name: 'Dreame L20 Ultra (big house)' });
    dev.vacuumData.rooms = rooms;
    dev.plans = { single: plan };
    dev.zones = { single: [] };
    dev.waypoints = { single: [] };
    return dev;
  }

  // ── Scenarios ───────────────────────────────────────────────────────────────────────────────

  var SCENARIOS = [
    {
      id: 'docked', label: 'Docked · single floor',
      note: 'L20 Ultra fully charged on its dock. Aliases, a hidden room, per-room defaults, mixed consumables.',
      build: function () { return { devices: [l20(null, { battery: 100, operational: 'idle', operationalLabel: 'Idle' })] }; },
    },
    {
      id: 'cleaning', label: 'Cleaning · kitchen',
      note: 'Mid-clean in the Kitchen: live position, progress, area and time update every second.',
      build: function () {
        return { devices: [l20(null, {
          vacuum: 'cleaning', operational: 'sweeping_and_mopping', operationalLabel: 'Sweeping and mopping', battery: 64,
          currentRoomId: 2, currentRoom: 'Kitchen', cleanedArea: 18, cleaningTime: 23, progress: 42,
        })], sim: { roomQueue: [2, 1, 5] } };
      },
    },
    {
      id: 'paused', label: 'Paused · living room',
      note: 'A room clean paused in the Living Room. Resume, stop and dock are available.',
      build: function () {
        return { devices: [l20(null, {
          vacuum: 'stopped', operational: 'paused', operationalLabel: 'Paused', paused: true, battery: 71,
          currentRoomId: 1, currentRoom: 'Living Room', cleanedArea: 31, cleaningTime: 38, progress: 67,
        })] };
      },
    },
    {
      id: 'multifloor', label: 'Multi-floor · charging',
      note: 'X40 Ultra with two floors (ground floor active), charging at 38 %, CleanGenius on.',
      build: function () { return { devices: [x40({ vacuum: 'charging', operational: 'charging', operationalLabel: 'Charging', battery: 38, charging: true })] }; },
    },
    {
      id: 'error', label: 'Error · robot stuck',
      note: 'The robot reports an error and a maintenance warning. Battery 51 %.',
      build: function () {
        return { devices: [l20(null, {
          vacuum: 'stopped', operational: 'error', operationalLabel: 'Error', battery: 51,
          error: 'The robot is stuck. Move it to an open area and start again.', warning: 'Empty the dirty water tank.',
          currentRoomId: 7, currentRoom: 'Primary Bedroom', cleanedArea: 9, cleaningTime: 12, progress: 18,
        })] };
      },
    },
    {
      id: 'fresh', label: 'New robot · no map yet',
      note: 'Just paired: no rooms, no map, no consumable data. Empty states everywhere.',
      build: function () {
        var dev = l20(null, { battery: 100 }, { name: 'Dreame L10s Ultra', consumables: [] });
        dev.vacuumData.rooms = [];
        dev.vacuumData.shortcuts = [];
        dev.plans = {};
        dev.zones = { single: [] };
        dev.waypoints = { single: [] };
        return { devices: [dev] };
      },
    },
    {
      id: 'two', label: 'Two vacuums',
      note: 'An X40 Ultra (two floors) and a vacuum-only D10 Plus. The settings page shows the vacuum picker.',
      build: function () { return { devices: [x40({ battery: 100, operational: 'idle', operationalLabel: 'Idle' }), d10({ battery: 92, operational: 'idle', operationalLabel: 'Idle' })] }; },
    },
    {
      id: 'many', label: 'Big house · 14 rooms',
      note: 'Fourteen rooms with long names: wrapping, truncation and label density.',
      build: function () { return { devices: [many()] }; },
    },
  ];

  global.DreameFixtures = {
    SCENARIOS: SCENARIOS,
    get: function (id) { return SCENARIOS.filter(function (s) { return s.id === id; })[0] || SCENARIOS[0]; },
    plans: { GROUND: GROUND, UPSTAIRS: UPSTAIRS },
  };
})(typeof window !== 'undefined' ? window : this);
