/*
 * Mock app backend for the preview harness.
 *
 * Implements every route of api.js (app API) and the widget APIs on top of the Contract A fixtures,
 * with the same validation messages (api.errors.* from locales/en.json), realistic latency, a
 * simulated clean (position, progress, battery) and optional failure injection. One backend is shared
 * by every frame, so a reset in one view shows up in the others on their next poll.
 */
(function (global) {
  'use strict';

  var ACTIVE = ['cleaning', 'spot_cleaning'];
  var CLEANING_MODES = ['sweeping', 'mopping', 'sweeping_and_mopping', 'mopping_after_sweeping'];
  var ROOM_MODES = ['room_default', 'current'].concat(CLEANING_MODES);
  var HOME_MODES = ['current'].concat(CLEANING_MODES);
  var COMMANDS = ['pause', 'resume', 'stop', 'dock', 'locate'];
  var SCHEMES = ['dreame_light', 'dreame_dark', 'mijia_light', 'mijia_dark', 'grayscale'];
  var PART_HOURS = { main_brush: 300, side_brush: 200, filter: 150, mop_pad: 80, sensor: 30, squeegee: 100, dirty_water_channel: 300 };
  var MODE_LABEL = { sweeping: 'Sweeping', mopping: 'Mopping', sweeping_and_mopping: 'Sweeping and mopping', mopping_after_sweeping: 'Sweeping and mopping' };

  // Which routes each surface declares (widget.compose.json / app.json). Anything else still works
  // in the harness but is logged as "needs a new route".
  var DECLARED = {
    settings: ['GET /vacuumData', 'GET /renderedMap', 'GET /robotPosition', 'GET /rooms', 'GET /zones', 'PUT /zones', 'DELETE /zones', 'GET /deleteZone',
      'GET /waypoints', 'PUT /waypoints', 'GET /deleteWaypoint', 'GET /floors', 'GET /switchFloor', 'GET /device', 'POST /clean', 'POST /cleanHome',
      'POST /command', 'POST /resetConsumable', 'POST /refreshMap', 'PUT /roomSettings'],
    'vacuum-map': ['GET /data', 'GET /map', 'GET /robot-pos'],
    consumables: ['GET /data', 'POST /resetConsumable'],
    rooms: ['GET /data', 'POST /clean', 'POST /cleanHome', 'POST /command'],
  };

  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function parseQuery(path) {
    var i = path.indexOf('?');
    var route = i === -1 ? path : path.slice(0, i);
    var q = {};
    if (i !== -1) {
      path.slice(i + 1).split('&').forEach(function (kv) {
        if (!kv) return;
        var j = kv.indexOf('=');
        var k = decodeURIComponent(j === -1 ? kv : kv.slice(0, j));
        q[k] = j === -1 ? '' : decodeURIComponent(kv.slice(j + 1).replace(/\+/g, ' '));
      });
    }
    return { route: route, query: q };
  }

  function Backend(scenarioId, opts) {
    var o = opts || {};
    this.strings = o.strings || {};
    this.latency = o.latency || 'normal'; // 'fast' | 'normal' | 'slow'
    this.failAll = false;
    this.listeners = [];
    this.log = [];
    this.load(scenarioId);
    var self = this;
    this.timer = setInterval(function () { self.tick(); }, 1000);
  }

  Backend.prototype.load = function (scenarioId) {
    var sc = global.DreameFixtures.get(scenarioId);
    var built = sc.build();
    this.scenario = sc;
    this.devices = built.devices.map(function (d) {
      d.sim = { path: [], i: 0, trail: [], queue: [], ticks: 0, returnAt: 0, locate: 0 };
      assignColourIndices(d);
      return d;
    });
    if (built.sim && built.sim.roomQueue) {
      var dev = this.devices[0];
      this.startRooms(dev, built.sim.roomQueue, true);
      // Start mid-room so the trail and position look lived-in.
      dev.sim.i = Math.floor(dev.sim.path.length * 0.4);
      dev.sim.trail = dev.sim.path.slice(0, dev.sim.i + 1);
    }
    this.devices.forEach(this.syncCaps, this);
    this.emit();
  };

  Backend.prototype.destroy = function () { clearInterval(this.timer); this.listeners = []; };

  Backend.prototype.onChange = function (fn) { this.listeners.push(fn); };
  Backend.prototype.emit = function (entry) {
    var self = this;
    this.listeners.forEach(function (fn) { try { fn(self, entry); } catch (e) { console.error(e); } });
  };

  Backend.prototype.t = function (key, tokens) {
    var parts = key.split('.'), node = this.strings;
    for (var i = 0; i < parts.length && node != null; i++) node = node[parts[i]];
    var s = typeof node === 'string' ? node : key;
    Object.keys(tokens || {}).forEach(function (k) { s = s.split('__' + k + '__').join(String(tokens[k])); });
    return s;
  };
  Backend.prototype.fail = function (key, tokens) {
    var msg = this.t('api.errors.' + key, tokens);
    return new Error(msg.indexOf('api.errors.') === 0 ? key : msg);
  };

  // ── Device lookup and state helpers ──────────────────────────────────────────────────────────

  Backend.prototype.find = function (did) {
    if (did === undefined || did === null || did === '') return this.devices[0] || null;
    return this.devices.filter(function (d) { return d.vacuumData.id === String(did) || d.vacuumData.homeyId === String(did); })[0] || null;
  };
  Backend.prototype.require = function (did) {
    var d = this.find(did);
    if (!d) throw this.fail('deviceNotFound');
    return d;
  };
  function floorKey(dev, mapId) {
    var v = dev.vacuumData;
    if (!v.isMultiFloor) return 'single';
    return String(mapId == null ? v.currentMapId : mapId);
  }
  function roomsOf(dev, mapId) {
    var v = dev.vacuumData;
    if (!v.isMultiFloor) return v.rooms;
    var f = v.floors.filter(function (x) { return x.mapId === (mapId == null ? v.currentMapId : mapId); })[0];
    return f ? f.rooms : [];
  }
  function planOf(dev, mapId) {
    return dev.plans[floorKey(dev, mapId)] || null;
  }
  function isTask(state) { return ACTIVE.indexOf(state.vacuum) !== -1 || state.paused === true; }

  // Proposed Contract A addition: Room.colorIndex = the room's map colour.
  function assignColourIndices(dev) {
    var v = dev.vacuumData;
    Object.keys(dev.plans || {}).forEach(function (key) {
      var idx = global.DreameMapGen.colourIndices(dev.plans[key]);
      var lists = key === 'single' ? [v.rooms] : v.floors.filter(function (f) { return String(f.mapId) === key; }).map(function (f) { return f.rooms; });
      if (key !== 'single' && String(v.currentMapId) === key) lists.push(v.rooms);
      lists.forEach(function (list) {
        var schemes = global.DreameMapGen.SCHEMES;
        (list || []).forEach(function (r) {
          if (idx[r.id] === undefined) return;
          r.colorIndex = idx[r.id];
          // Same shape as the app's VacuumData rooms: the room's map colour per palette
          r.colors = {
            light: schemes.dreame_light.segment[idx[r.id] % 4][0].slice(0, 3),
            dark: (schemes.dreame_dark || schemes.dreame_light).segment[idx[r.id] % 4][0].slice(0, 3),
          };
        });
      });
    });
  }

  Backend.prototype.syncCaps = function (dev) {
    var s = dev.vacuumData.state, c = dev.vacuumData.capabilities;
    c.vacuumcleaner_state = s.vacuum;
    c.measure_battery = s.battery;
    c.dreame_error = s.error || 'None';
    c.dreame_current_room = s.currentRoom || '';
    c.dreame_cleaned_area = s.cleanedArea;
    c.dreame_cleaning_time = s.cleaningTime;
    c.dreame_cleaning_progress = s.progress;
  };

  Backend.prototype.robotPos = function (dev) {
    var plan = planOf(dev, null);
    if (!plan) return null;
    var s = dev.vacuumData.state;
    var p;
    if (dev.sim.path.length && (isTask(s) || s.operational === 'error')) {
      var pt = dev.sim.path[Math.min(dev.sim.i, dev.sim.path.length - 1)];
      var nx = dev.sim.path[Math.min(dev.sim.i + 1, dev.sim.path.length - 1)];
      p = { x: pt[0], y: pt[1], angle: Math.round(Math.atan2(nx[1] - pt[1], nx[0] - pt[0]) * 180 / Math.PI) };
    } else if (plan.charger) {
      p = { x: plan.charger.x - 4, y: plan.charger.y, angle: 180 };
    } else {
      p = { x: Math.round(plan.width / 2), y: Math.round(plan.height / 2), angle: 0 };
    }
    var room = global.DreameMapGen.roomAt(plan, p.x, p.y);
    if (room) {
      var r = roomsOf(dev, null).filter(function (x) { return x.id === room.id; })[0];
      p.roomId = room.id;
      p.roomName = r ? r.name : null;
    }
    return p;
  };

  Backend.prototype.startRooms = function (dev, roomIds, keepState) {
    var s = dev.vacuumData.state;
    dev.sim.queue = roomIds.slice(1);
    dev.sim.path = global.DreameMapGen.coveragePath(planOf(dev, null) || { rooms: [] }, roomIds[0], 5);
    dev.sim.i = 0;
    dev.sim.trail = [];
    var room = roomsOf(dev, null).filter(function (r) { return r.id === roomIds[0]; })[0];
    if (!keepState) {
      s.vacuum = 'cleaning';
      s.paused = false;
      s.progress = 0;
      s.cleanedArea = 0;
      s.cleaningTime = 0;
      s.error = null;
    }
    s.currentRoomId = room ? room.id : null;
    s.currentRoom = room ? room.name : null;
  };

  Backend.prototype.tick = function () {
    var self = this, changed = false;
    this.devices.forEach(function (dev) {
      var s = dev.vacuumData.state, sim = dev.sim;
      sim.ticks++;
      if (ACTIVE.indexOf(s.vacuum) !== -1 && !s.paused) {
        changed = true;
        if (sim.i < sim.path.length - 1) {
          sim.i++;
          sim.trail.push(sim.path[sim.i]);
        } else if (sim.queue.length) {
          self.startRooms(dev, sim.queue, true);
        } else {
          s.vacuum = 'stopped'; s.operational = 'returning'; s.operationalLabel = 'Returning to dock';
          s.currentRoom = null; s.currentRoomId = null; s.progress = 100;
          sim.path = []; sim.returnAt = sim.ticks + 4;
        }
        s.progress = Math.min(99, (s.progress || 0) + 1);
        s.cleanedArea = Math.round(((s.cleanedArea || 0) + 0.4) * 10) / 10;
        if (sim.ticks % 6 === 0) s.cleaningTime = (s.cleaningTime || 0) + 1;
        if (sim.ticks % 9 === 0) s.battery = Math.max(5, s.battery - 1);
      } else if (s.operational === 'returning' && sim.returnAt && sim.ticks >= sim.returnAt) {
        s.vacuum = 'charging'; s.charging = true; s.operational = 'charging'; s.operationalLabel = 'Charging';
        s.progress = null; sim.returnAt = 0; sim.trail = []; changed = true;
      } else if (s.vacuum === 'charging' && sim.ticks % 3 === 0) {
        s.battery = Math.min(100, s.battery + 1);
        if (s.battery >= 100) { s.vacuum = 'docked'; s.charging = false; s.operational = 'idle'; s.operationalLabel = 'Idle'; }
        changed = true;
      }
      if (changed) self.syncCaps(dev);
    });
    if (changed) this.emit();
  };

  // ── Request entry point ──────────────────────────────────────────────────────────────────────

  /**
   * surface: 'settings' | 'vacuum-map' | 'consumables' | 'rooms' (for logging which routes a view
   * needs), method/path/body as passed to Homey.api.
   */
  Backend.prototype.request = function (surface, method, path, body) {
    var self = this;
    var m = String(method || 'GET').toUpperCase();
    var pq = parseQuery(String(path || '/'));
    var key = m + ' ' + pq.route;
    var declared = (DECLARED[surface] || []).indexOf(key) !== -1;
    var entry = { at: Date.now(), surface: surface, method: m, path: path, body: clone(body), declared: declared };
    this.log.push(entry);
    if (this.log.length > 200) this.log.shift();
    var delay = this.latency === 'fast' ? 60 : this.latency === 'slow' ? 1400 + Math.random() * 1600 : 140 + Math.random() * 360;
    return wait(delay).then(function () {
      if (self.failAll) throw new Error('Could not reach the vacuum. Check that Homey is online and try again.');
      return self.route(surface, m, pq.route, pq.query, body || {});
    }).then(function (result) {
      entry.ok = true;
      entry.ms = Date.now() - entry.at;
      self.emit(entry);
      return clone(result);
    }, function (err) {
      entry.ok = false;
      entry.error = err && err.message;
      entry.ms = Date.now() - entry.at;
      self.emit(entry);
      throw err;
    });
  };

  Backend.prototype.route = function (surface, m, route, q, b) {
    var widget = surface !== 'settings';
    // Widget aliases → app handlers.
    if (widget && route === '/data') route = '/device';
    if (widget && route === '/map') route = '/renderedMap';
    if (widget && route === '/robot-pos') route = '/robotPosition';

    switch (m + ' ' + route) {
      case 'GET /vacuumData': return this.devices.map(function (d) { return d.vacuumData; });
      case 'GET /device': return this.require(q.did).vacuumData;
      case 'GET /renderedMap': return this.renderedMap(q);
      case 'GET /robotPosition': {
        var dev = this.require(q.did);
        return this.robotPos(dev);
      }
      case 'GET /rooms': return roomsOf(this.require(q.did), null);
      case 'GET /floors': {
        var d1 = this.require(q.did);
        return d1.vacuumData.isMultiFloor ? d1.vacuumData.floors.map(function (f) { return { mapId: f.mapId, name: f.name, current: f.current }; }) : [];
      }
      case 'GET /switchFloor': return this.switchFloor(q);
      case 'GET /zones': return this.items(q, 'zones');
      case 'PUT /zones': return this.saveItem(b, 'zones');
      case 'DELETE /zones':
      case 'GET /deleteZone': return this.deleteItem(q, 'zones', q.zoneId);
      case 'GET /waypoints': return this.items(q, 'waypoints');
      case 'PUT /waypoints': return this.saveItem(b, 'waypoints');
      case 'GET /deleteWaypoint': return this.deleteItem(q, 'waypoints', q.wpId);
      case 'POST /clean': return this.clean(b);
      case 'POST /cleanHome': return this.cleanHome(b);
      case 'POST /command': return this.command(b);
      case 'POST /resetConsumable': return this.resetConsumable(b);
      case 'POST /refreshMap': return this.refreshMap(b);
      case 'PUT /roomSettings': return this.roomSettings(b);
      default: throw new Error('Mock backend: no route for ' + m + ' ' + route);
    }
  };

  Backend.prototype.renderedMap = function (q) {
    var dev = this.require(q.did);
    var v = dev.vacuumData;
    var scheme = String(q.colorScheme || 'dreame_light').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (SCHEMES.indexOf(scheme) === -1) scheme = 'dreame_light';
    var mapId = q.mapId === undefined || q.mapId === '' ? null : Number(q.mapId);
    if (mapId !== null && v.isMultiFloor && !v.floors.some(function (f) { return f.mapId === mapId; })) throw this.fail('invalidFloor');
    var plan = planOf(dev, mapId);
    if (!plan) return null;
    var names = {};
    roomsOf(dev, mapId).forEach(function (r) { names[r.id] = r.name; });
    var activeFloor = !v.isMultiFloor || mapId === null || mapId === v.currentMapId;
    return global.DreameMapGen.render(plan, names, {
      colorScheme: scheme,
      robotPos: activeFloor ? this.robotPos(dev) : null,
      path: activeFloor ? dev.sim.trail : null,
    });
  };

  Backend.prototype.switchFloor = function (q) {
    var dev = this.require(q.did);
    var v = dev.vacuumData;
    var mapId = Number(q.mapId);
    if (!v.isMultiFloor || !v.floors.some(function (f) { return f.mapId === mapId; })) throw this.fail('invalidFloor');
    if (isTask(v.state)) throw this.fail('busyCleaning');
    v.currentMapId = mapId;
    v.floors.forEach(function (f) { f.current = f.mapId === mapId; });
    v.rooms = roomsOf(dev, mapId);
    this.emit();
    return { ok: true };
  };

  function activeFloorCheck(self, dev, mapId) {
    var v = dev.vacuumData;
    if (mapId === null || mapId === undefined || mapId === '' || !v.isMultiFloor) return;
    if (Number(mapId) !== v.currentMapId) throw self.fail('notActiveFloor');
  }

  Backend.prototype.items = function (q, kind) {
    var dev = this.find(q.did);
    if (!dev) return [];
    var mapId = q.mapId === undefined || q.mapId === '' ? null : Number(q.mapId);
    return dev[kind][floorKey(dev, mapId)] || [];
  };

  Backend.prototype.saveItem = function (b, kind) {
    var dev = this.require(b.did);
    activeFloorCheck(this, dev, b.mapId);
    var item = kind === 'zones' ? b.zone : b.waypoint;
    var name = item && typeof item.name === 'string' ? item.name.replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > 40) throw this.fail('invalidName', { max: 40 });
    var need = kind === 'zones' ? 4 : 2;
    if (!item || !Array.isArray(item.coords) || item.coords.length !== need) throw this.fail(kind === 'zones' ? 'invalidZone' : 'invalidWaypoint');
    if (kind === 'zones' && (item.coords[0] === item.coords[2] || item.coords[1] === item.coords[3])) throw this.fail('invalidZone');
    var saved = { id: (kind === 'zones' ? 'zone_' : 'wp_') + Date.now() + '_' + Math.random().toString(16).slice(2, 8), name: name, coords: item.coords.slice() };
    if (item.pixelCoords) saved.pixelCoords = item.pixelCoords.slice();
    var k = floorKey(dev, null);
    dev[kind][k] = (dev[kind][k] || []).concat([saved]);
    this.emit();
    return saved;
  };

  Backend.prototype.deleteItem = function (q, kind, id) {
    var dev = this.require(q.did);
    activeFloorCheck(this, dev, q.mapId);
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw this.fail('invalidRequest');
    var k = floorKey(dev, null);
    dev[kind][k] = (dev[kind][k] || []).filter(function (x) { return x.id !== id; });
    this.emit();
    return { ok: true };
  };

  Backend.prototype.clean = function (b) {
    var dev = this.require(b.did);
    var v = dev.vacuumData;
    if (!Array.isArray(b.roomIds) || !b.roomIds.length) throw this.fail('noRoomsSelected');
    var mode = b.mode == null || b.mode === '' ? 'room_default' : b.mode;
    if (ROOM_MODES.indexOf(mode) === -1) throw this.fail('invalidMode');
    var mapId = b.mapId === undefined || b.mapId === null || b.mapId === '' ? null : Number(b.mapId);
    if (mapId !== null && v.isMultiFloor && mapId !== v.currentMapId) {
      if (isTask(v.state)) throw this.fail('busyCleaning');
      this.switchFloor({ did: b.did, mapId: mapId });
    }
    var known = roomsOf(dev, null).map(function (r) { return r.id; });
    var ids = b.roomIds.map(Number).filter(function (id) { return known.indexOf(id) !== -1; });
    if (!ids.length) throw this.fail('invalidRoom');
    this.startRooms(dev, ids, false);
    var s = v.state;
    var effective = mode === 'room_default' || mode === 'current' ? (v.capabilities.dreame_cleaning_mode || 'sweeping') : mode;
    s.operational = effective === 'mopping_after_sweeping' ? 'sweeping' : effective;
    s.operationalLabel = MODE_LABEL[effective] || 'Sweeping';
    s.charging = false;
    this.syncCaps(dev);
    this.emit();
    return { ok: true };
  };

  Backend.prototype.cleanHome = function (b) {
    var dev = this.require(b.did);
    var mode = b.mode == null || b.mode === '' ? 'current' : b.mode;
    if (HOME_MODES.indexOf(mode) === -1) throw this.fail('invalidMode');
    var ids = roomsOf(dev, null).filter(function (r) { return !r.hidden; }).map(function (r) { return r.id; });
    if (!ids.length) throw new Error('No map yet. Start a clean from the Dreame app first.');
    return this.clean({ did: b.did, roomIds: ids, mode: mode === 'current' ? 'current' : mode });
  };

  Backend.prototype.command = function (b) {
    var dev = this.require(b.did);
    if (COMMANDS.indexOf(b.action) === -1) throw this.fail('invalidCommand');
    var s = dev.vacuumData.state;
    switch (b.action) {
      case 'pause':
        if (ACTIVE.indexOf(s.vacuum) === -1) throw new Error('The robot is not cleaning.');
        s.vacuum = 'stopped'; s.paused = true; s.operational = 'paused'; s.operationalLabel = 'Paused';
        break;
      case 'resume':
        if (!s.paused) throw new Error('There is no paused clean to resume.');
        s.vacuum = 'cleaning'; s.paused = false; s.operational = 'sweeping'; s.operationalLabel = 'Sweeping';
        if (!dev.sim.path.length && s.currentRoomId) this.startRooms(dev, [s.currentRoomId], true);
        break;
      case 'stop':
        s.vacuum = 'stopped'; s.paused = false; s.operational = 'idle'; s.operationalLabel = 'Idle';
        s.currentRoom = null; s.currentRoomId = null; dev.sim.path = []; dev.sim.queue = [];
        break;
      case 'dock':
        s.vacuum = 'stopped'; s.paused = false; s.operational = 'returning'; s.operationalLabel = 'Returning to dock';
        s.currentRoom = null; s.currentRoomId = null; s.error = null; dev.sim.path = []; dev.sim.queue = [];
        dev.sim.returnAt = dev.sim.ticks + 4;
        break;
      case 'locate':
        dev.sim.locate = Date.now();
        break;
    }
    this.syncCaps(dev);
    this.emit({ toast: b.action === 'locate' ? dev.vacuumData.name + ' plays its locate sound.' : null });
    return { ok: true };
  };

  Backend.prototype.resetConsumable = function (b) {
    var dev = this.require(b.did);
    if (typeof b.key !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(b.key)) throw this.fail('invalidConsumable');
    var c = dev.vacuumData.consumables.filter(function (x) { return x.key === b.key; })[0];
    if (!c) throw this.fail('invalidConsumable');
    c.percent = 100;
    c.hoursLeft = PART_HOURS[c.key] || (c.hoursLeft == null ? null : 100);
    c.low = false;
    this.emit();
    return { ok: true };
  };

  Backend.prototype.refreshMap = function (b) {
    var dev = this.require(b.did);
    var self = this;
    // "New robot" scenario: the map and rooms arrive a few seconds later, as on a real robot.
    if (!Object.keys(dev.plans).length) {
      setTimeout(function () {
        dev.plans = { single: global.DreameFixtures.plans.GROUND };
        var fresh = global.DreameFixtures.get('docked').build().devices[0];
        dev.vacuumData.rooms = fresh.vacuumData.rooms.map(function (r) {
          return { id: r.id, mapId: null, name: r.originalName, originalName: r.originalName, hidden: false, defaults: { mode: null, suction: null, water: null, repeats: null } };
        });
        assignColourIndices(dev);
        self.emit();
      }, 3500);
    }
    return { ok: true };
  };

  Backend.prototype.roomSettings = function (b) {
    var dev = this.require(b.did);
    var v = dev.vacuumData;
    var mapId = b.mapId === undefined || b.mapId === null || b.mapId === '' ? null : Number(b.mapId);
    var roomId = Number(b.roomId);
    var lists = [v.rooms].concat(v.floors.filter(function (f) { return mapId === null || f.mapId === mapId; }).map(function (f) { return f.rooms; }));
    var target = null;
    var self = this;
    lists.forEach(function (list) {
      list.forEach(function (r) {
        if (r.id !== roomId) return;
        if (b.alias !== undefined) {
          var alias = b.alias === null ? '' : String(b.alias).replace(/\s+/g, ' ').trim();
          if (alias.length > 40) throw self.fail('invalidName', { max: 40 });
          r.name = alias || r.originalName;
        }
        if (b.hidden !== undefined) r.hidden = b.hidden === true || b.hidden === 'true';
        if (b.defaults !== undefined) {
          var d = b.defaults || {};
          r.defaults = { mode: d.mode || null, suction: d.suction || null, water: d.water || null, repeats: d.repeats ? Number(d.repeats) : null };
        }
        target = r;
      });
    });
    if (!target) throw this.fail('invalidRoom');
    this.emit();
    return target;
  };

  global.DreameBackend = { Backend: Backend, DECLARED: DECLARED, parseQuery: parseQuery };
})(typeof window !== 'undefined' ? window : this);
