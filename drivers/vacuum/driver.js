'use strict';

const Homey = require('homey');
const DreameApi = require('../../lib/DreameApi');
const Rooms = require('../../lib/rooms');

const NONE = '_none';
const FLOOR_SWITCH_SETTLE_MS = 5000; // the robot needs ~5 s after a floor switch (Tasshack)

/** Capability value, or null when this robot does not have the capability. */
function cap(device, id) {
  return device.hasCapability(id) ? device.getCapabilityValue(id) : null;
}

/** Actions without card-specific logic: card id → (device, args) => Promise. */
const SIMPLE_ACTIONS = {
  set_dreame_suction_level: (d, a) => d.setSuctionLevel(a.level),
  set_dreame_cleaning_mode: (d, a) => d.setCleaningMode(a.mode),
  set_dreame_water_volume: (d, a) => d.setWaterVolume(a.volume),
  set_dreame_mopping_type: (d, a) => d.setMoppingType(a.mopping_type),
  set_cleangenius: (d, a) => d.setCleanGenius(a.level),
  set_cleangenius_mode: (d, a) => d.setCleanGeniusMode(a.method),
  set_cleaning_route: (d, a) => d.setCleaningRoute(a.route),
  set_mop_wash_frequency: (d, a) => d.setMopWashFrequency(a.frequency),
  set_carpet_sensitivity: (d, a) => d.setCarpetSensitivity(a.sensitivity),
  set_carpet_cleaning: (d, a) => d.setCarpetCleaning(a.mode),
  set_mop_wash_level: (d, a) => d.setMopWashLevel(a.level),
  set_water_temperature: (d, a) => d.setWaterTemperature(a.temperature),
  set_auto_empty_frequency: (d, a) => d.setAutoEmptyFrequency(a.frequency),
  set_mop_pressure: (d, a) => d.setMopPressure(a.pressure),
  set_drying_time: (d, a) => d.setDryingTime(a.hours),
  set_volume: (d, a) => d.setVolume(a.volume),
  set_auto_drying: (d, a) => d.setAutoDrying(a.state === 'on'),
  set_max_suction: (d, a) => d.setMaxSuction(a.state === 'on'),
  set_off_peak_charging: (d, a) => d.setOffPeakCharging(a.state === 'on'),
  set_off_peak_charging_window: (d, a) => d.setOffPeakChargingWindow(a.start, a.end, true),
  vacuum_locate: d => d.locate(),
  pause_vacuum: d => d.pauseCleaning(),
  resume_cleaning: d => d.resumeCleaning(),
  stop_vacuum: d => d.stopCleaning(),
  start_self_clean: d => d.startSelfClean(),
  start_drying: d => d.startDrying(),
  stop_drying: d => d.stopDrying(),
  start_auto_empty: d => d.startAutoEmpty(),
  start_draining: d => d.startDraining(),
  start_station_cleaning: d => d.startStationCleaning(),
  clear_warning: d => d.clearWarning(),
  refresh_map: d => d.refreshMap(),
  clean_whole_home: (d, a) => d.cleanWholeHome({ mode: a.mode, suction: a.suction, water: a.water }),
  reset_consumable: (d, a) => d.resetConsumableByKey(a.consumable),
  // Deprecated single-part reset cards
  reset_main_brush: d => d.resetConsumableByKey('main_brush'),
  reset_side_brush: d => d.resetConsumableByKey('side_brush'),
  reset_filter: d => d.resetConsumableByKey('filter'),
  reset_mop_pad: d => d.resetConsumableByKey('mop_pad'),
  reset_sensor: d => d.resetConsumableByKey('sensor'),
};

/** Conditions without card-specific logic: card id → (device, args) => boolean. */
const SIMPLE_CONDITIONS = {
  dreame_suction_level_is: (d, a) => cap(d, 'dreame_suction_level') === a.level,
  dreame_cleaning_mode_is: (d, a) => cap(d, 'dreame_cleaning_mode') === a.mode,
  dreame_water_volume_is: (d, a) => cap(d, 'dreame_water_volume') === a.volume,
  dreame_cleangenius_is: (d, a) => cap(d, 'dreame_cleangenius') === a.level,
  dreame_cleaning_route_is: (d, a) => cap(d, 'dreame_cleaning_route') === a.route,
  dreame_mop_wash_frequency_is: (d, a) => cap(d, 'dreame_mop_wash_frequency') === a.frequency,
  carpet_boost_is_on: d => cap(d, 'dreame_carpet_boost') === true,
  dnd_is_on: d => cap(d, 'dreame_dnd') === true,
  is_cleaning: d => ['cleaning', 'spot_cleaning'].includes(cap(d, 'vacuumcleaner_state')),
  is_docked: d => ['docked', 'charging'].includes(cap(d, 'vacuumcleaner_state')),
  is_charging: d => cap(d, 'vacuumcleaner_state') === 'charging',
  battery_level_above: (d, a) => (cap(d, 'measure_battery') || 0) > a.percentage,
  has_error: d => d.hasError(),
  is_stuck: d => d.isStuck(),
  // A low or empty tank is still installed
  water_tank_installed: d => ['installed', 'low_water', 'no_water'].includes(cap(d, 'dreame_water_tank')),
  dust_bag_full: d => ['full', 'check'].includes(cap(d, 'dreame_dust_bag')) || cap(d, 'alarm_bin_full') === true,
  dock_state_is: (d, a) => cap(d, 'dreame_dock_cleaning_status') === a.state,
  operational_state_is: (d, a) => d.getOperationalState() === a.state,
  consumable_needs_replacing: (d, a) => d.consumableNeedsReplacing(a.consumable),
};

/** Multi-room cards: card id → cleaning options taken from the card's arguments. */
const ROOM_SELECTION_ACTIONS = {
  clean_rooms: a => ({
    mode: a.mode, suction: a.suction, water: a.water, repeats: a.repeats,
  }),
  vacuum_rooms: a => ({
    mode: 'sweeping', suction: a.suction, water: 'current', repeats: a.repeats,
  }),
  mop_rooms: a => ({
    mode: 'mopping', suction: 'current', water: a.water, repeats: a.repeats,
  }),
  start_multi_room_cleaning_simple: () => ({}),
  // Deprecated: fixed suction/water and a numeric repeat count
  start_multi_room_cleaning: a => ({
    mode: a.mode || 'current', suction: a.suction, water: a.water, repeats: a.repeats || 1,
  }),
};

class DreameVacuumDriver extends Homey.Driver {

  async onInit() {
    this._registerActions();
    this._registerConditions();
    this._registerTriggers();
  }

  // ════════════════════════════════════════════════════════════════════════
  // Flow cards
  // ════════════════════════════════════════════════════════════════════════

  _registerActions() {
    const flow = this.homey.flow;
    const action = (id, fn) => {
      const card = flow.getActionCard(id);
      card.registerRunListener(async (args) => {
        await fn(args.device, args);
      });
      return card;
    };

    for (const [id, fn] of Object.entries(SIMPLE_ACTIONS)) action(id, fn);

    // Rooms picked from suggestions (typed combinations such as "Kitchen, Hall" work too)
    for (const [id, options] of Object.entries(ROOM_SELECTION_ACTIONS)) {
      action(id, (d, a) => this._cleanSelection(d, a.rooms, options(a)))
        .registerArgumentAutocompleteListener('rooms', (q, a) => this._multiRoomAutocomplete(q, a));
    }

    // Single room from suggestions
    action('start_room_cleaning_simple', (d, a) => this._cleanSelection(d, a.room, {}))
      .registerArgumentAutocompleteListener('room', (q, a) => this._roomAutocomplete(q, a));
    action('start_room_cleaning', (d, a) => this._cleanSelection(d, a.room, { // deprecated
      mode: a.mode || 'current', suction: a.suction, water: a.water, repeats: a.repeats || 1,
    })).registerArgumentAutocompleteListener('room', (q, a) => this._roomAutocomplete(q, a));

    // Rooms by name or id (text arguments, so they accept tags)
    action('clean_rooms_by_name', async (d, a) => {
      const { rooms, mapId } = this._resolveRoomNames(d, a.names);
      await d.cleanRooms({
        roomIds: rooms.map(r => r.id), mapId, mode: a.mode, suction: a.suction, water: a.water, repeats: 'room_default',
      });
    });
    action('start_multi_room_cleaning_by_id_simple', (d, a) => d.cleanRooms({ roomIds: this._parseRoomIdText(a.room_ids) }));
    action('start_multi_room_cleaning_by_id', (d, a) => d.cleanRooms({
      roomIds: this._parseRoomIdText(a.room_ids), mode: a.mode || 'current', suction: a.suction, water: a.water, repeats: a.repeats || 1,
    }));
    action('start_room_cleaning_by_id', (d, a) => d.cleanRooms({
      roomIds: this._parseRoomIdText(a.room_id).slice(0, 1), mode: a.mode || 'current', suction: a.suction, water: a.water, repeats: a.repeats || 1,
    }));

    action('start_shortcut', async (d, a) => {
      if (!a.shortcut || !a.shortcut.id || a.shortcut.id === NONE) throw new Error(this.homey.__('flow.err_no_shortcut'));
      await d.startShortcut(a.shortcut.id);
    }).registerArgumentAutocompleteListener('shortcut', (q, a) => this._shortcutAutocomplete(q, a));

    action('start_zone_cleaning', async (d, a) => {
      if (!a.zone || !a.zone.id || a.zone.id === NONE) throw new Error(this.homey.__('flow.err_no_zone'));
      const { itemId, floorMapId } = this._parseFloorItemArg(a.zone.id);
      await this._ensureFloor(d, floorMapId);
      const zones = d.getZones();
      const coords = String(itemId).split(',')
        .map(zid => zones.find(z => z.id === zid))
        .filter(z => z && z.coords)
        .map(z => z.coords);
      if (coords.length === 0) throw new Error(this.homey.__('flow.err_zone_missing'));
      await d.startZoneCleaning(coords, a.repeats, null, null, a.zone.name, itemId, a.after_clean === 'stop');
    }).registerArgumentAutocompleteListener('zone', (q, a) => this._floorItemAutocomplete(q, a.device, 'zone'));

    action('navigate_to_waypoint', async (d, a) => {
      if (!a.waypoint || !a.waypoint.id || a.waypoint.id === NONE) throw new Error(this.homey.__('flow.err_no_waypoint'));
      const { itemId, floorMapId } = this._parseFloorItemArg(a.waypoint.id);
      await this._ensureFloor(d, floorMapId);
      const wp = d.getWaypoints().find(w => w.id === itemId);
      if (!wp || !wp.coords) throw new Error(this.homey.__('flow.err_waypoint_missing'));
      await d.navigateToWaypoint(wp.coords[0], wp.coords[1], a.waypoint.name, itemId, a.after_arrival === 'stop');
    }).registerArgumentAutocompleteListener('waypoint', (q, a) => this._floorItemAutocomplete(q, a.device, 'waypoint'));

    action('switch_floor', async (d, a) => {
      if (!a.floor || !a.floor.id || a.floor.id === NONE) throw new Error(this.homey.__('flow.err_no_floor'));
      await d.switchFloor(parseInt(a.floor.id, 10));
    }).registerArgumentAutocompleteListener('floor', (q, a) => this._floorAutocomplete(q, a));
  }

  _registerConditions() {
    const flow = this.homey.flow;
    for (const [id, fn] of Object.entries(SIMPLE_CONDITIONS)) {
      flow.getConditionCard(id).registerRunListener(async args => fn(args.device, args));
    }

    flow.getConditionCard('is_cleaning_room')
      .registerRunListener(async (args) => {
        if (!args.room || !args.room.id || args.room.id === NONE) return false;
        const { roomId, floorMapId } = this._parseRoomArg(args.room.id);
        return args.device.isCleaningRoom(roomId, floorMapId);
      })
      .registerArgumentAutocompleteListener('room', (q, a) => this._roomAutocomplete(q, a));

    flow.getConditionCard('is_cleaning_room_by_id')
      .registerRunListener(async (args) => {
        const [roomId] = this._parseRoomIdText(args.room_id);
        return args.device.isCleaningRoom(roomId);
      });
  }

  _registerTriggers() {
    const flow = this.homey.flow;
    const trigger = (id, fn) => {
      const card = flow.getDeviceTriggerCard(id);
      card.registerRunListener(async (args, state) => fn(args, state || {}));
      return card;
    };
    const dropdownMatches = (value, wanted) => !wanted || wanted === 'any' || value === wanted;

    trigger('operational_state_changed', (a, s) => dropdownMatches(s.state, a.state));
    trigger('dock_state_changed', (a, s) => dropdownMatches(s.state, a.state));
    trigger('water_tank_changed', (a, s) => dropdownMatches(s.action, a.action));

    // Rooms: an empty choice ("Any room") matches every room; a floor-specific choice also
    // checks the floor
    const roomMatches = (a, s) => {
      if (!a.room || !a.room.id) return true;
      const { roomId, floorMapId } = this._parseRoomArg(a.room.id);
      if (String(s.room_id) !== String(roomId)) return false;
      return floorMapId == null || s.map_id == null || Number(s.map_id) === floorMapId;
    };
    for (const id of ['room_cleaning_started', 'room_cleaning_finished']) {
      trigger(id, roomMatches)
        .registerArgumentAutocompleteListener('room', (q, a) => this._roomAutocomplete(q, a, { any: true }));
    }
    const roomIdMatches = (a, s) => {
      const wanted = String(a.room_id || '').trim();
      return wanted === '' || String(s.room_id) === wanted;
    };
    trigger('room_cleaning_started_by_id', roomIdMatches);
    trigger('room_cleaning_finished_by_id', roomIdMatches);

    // Zones and waypoints match on their stable id, with the name for flows saved by old versions
    trigger('zone_cleaning_finished', (a, s) => {
      if (!a.zone || !a.zone.id) return true;
      return s.zone_id ? s.zone_id === a.zone.id : s.zone_name === a.zone.name;
    }).registerArgumentAutocompleteListener('zone', (q, a) => this._floorItemAutocomplete(q, a.device, 'zone', { any: true }));

    trigger('waypoint_arrived', (a, s) => {
      if (!a.waypoint || !a.waypoint.id) return true;
      return s.waypoint_id ? s.waypoint_id === a.waypoint.id : s.waypoint_name === a.waypoint.name;
    }).registerArgumentAutocompleteListener('waypoint', (q, a) => this._floorItemAutocomplete(q, a.device, 'waypoint', { any: true }));

    trigger('shortcut_finished', (a, s) => !a.shortcut || !a.shortcut.id || String(s.shortcut_id) === String(a.shortcut.id))
      .registerArgumentAutocompleteListener('shortcut', (q, a) => this._shortcutAutocomplete(q, a, { any: true }));
  }

  // ════════════════════════════════════════════════════════════════════════
  // Room selection helpers
  // ════════════════════════════════════════════════════════════════════════

  /** Clean the rooms of an autocomplete choice ("5", "1,2,3" or floor-encoded). */
  async _cleanSelection(device, choice, options) {
    if (!choice || !choice.id || choice.id === NONE) throw new Error(this.homey.__('flow.err_no_rooms'));
    const { roomIds, floorMapId } = this._parseMultiRoomArg(choice.id);
    if (roomIds.length === 0) throw new Error(this.homey.__('flow.err_no_rooms'));
    await device.cleanRooms({ roomIds, mapId: floorMapId, ...options });
  }

  /** Room ids from a text argument ("3" or "1, 4, 7"). */
  _parseRoomIdText(text) {
    const ids = String(text == null ? '' : text).split(/[\s,;+]+/)
      .filter(Boolean)
      .map(t => parseInt(t, 10));
    if (ids.length === 0 || ids.some(id => !Number.isFinite(id) || id <= 0)) {
      throw new Error(this.homey.__('flow.err_room_ids', { value: String(text == null ? '' : text) }));
    }
    return [...new Set(ids)];
  }

  /**
   * Resolve typed room names. On multi-floor robots the active floor is tried first, then the
   * other floors; every name must match on one floor.
   * @returns {{ rooms: object[], mapId: number|null }}
   */
  _resolveRoomNames(device, text) {
    let best = null;
    for (const group of this._roomGroups(device, { activeFirst: true })) {
      const result = Rooms.resolveRoomNames(text, group.rooms);
      if (result.rooms.length > 0 && result.unmatched.length === 0) return { rooms: result.rooms, mapId: group.mapId };
      if (!best || result.rooms.length > best.rooms.length) best = { ...result, group };
    }
    const known = best ? best.group.rooms.filter(r => !r.hidden).map(r => r.name).join(', ') : '';
    const missing = best && best.unmatched.length ? best.unmatched.join(', ') : String(text || '').trim();
    throw new Error(this.homey.__('flow.err_rooms_not_found', { names: missing, known: known || '-' }));
  }

  /**
   * Rooms per floor: [{ mapId, label, rooms }]. Single-floor robots have one group without
   * a map id or label.
   */
  _roomGroups(device, { activeFirst = false } = {}) {
    if (!device) return [];
    if (!device.isMultiFloor()) return [{ mapId: null, label: '', rooms: device.getRooms() }];
    const floors = device.getFloorList();
    if (activeFirst) {
      const current = device.getCurrentMapId();
      floors.sort((x, y) => (y.mapId === current) - (x.mapId === current));
    }
    return floors.map(f => ({ mapId: f.mapId, label: f.name, rooms: device.getFloorRooms(f.mapId) }));
  }

  // ── Autocomplete id encoding: plain ids, or floor-encoded on multi-floor robots ──

  /** "5" or "floor:1234:room:5" */
  _parseRoomArg(idStr) {
    const s = String(idStr);
    if (s.startsWith('floor:')) {
      const parts = s.split(':');
      return { roomId: parseInt(parts[3], 10), floorMapId: parseInt(parts[1], 10) };
    }
    return { roomId: parseInt(s, 10), floorMapId: null };
  }

  /** "1,2,3", "floor:1234:rooms:1,2,3" or a single-room id in either format */
  _parseMultiRoomArg(idStr) {
    const s = String(idStr);
    let list = s;
    let floorMapId = null;
    if (s.startsWith('floor:')) {
      const parts = s.split(':');
      floorMapId = parseInt(parts[1], 10);
      list = parts.slice(3).join(':');
      if (!Number.isFinite(floorMapId)) floorMapId = null;
    }
    const roomIds = list.split(',').map(id => parseInt(id.trim(), 10)).filter(id => Number.isFinite(id) && id > 0);
    return { roomIds, floorMapId };
  }

  /** "zone_xxx" or "floor:1234:item:zone_xxx" */
  _parseFloorItemArg(idStr) {
    const s = String(idStr);
    if (s.startsWith('floor:')) {
      const parts = s.split(':');
      return { itemId: parts.slice(3).join(':'), floorMapId: parseInt(parts[1], 10) };
    }
    return { itemId: s, floorMapId: null };
  }

  /** Switch floor first when a zone or waypoint belongs to another floor. */
  async _ensureFloor(device, floorMapId) {
    if (floorMapId != null && Number.isFinite(floorMapId) && device.isMultiFloor() && device.getCurrentMapId() !== floorMapId) {
      await device.switchFloor(floorMapId);
      await new Promise(r => setTimeout(r, FLOOR_SWITCH_SETTLE_MS));
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Autocomplete
  // ════════════════════════════════════════════════════════════════════════

  _filter(results, query, { matchId = false } = {}) {
    const q = Rooms.normalize(query);
    if (!q) return results;
    return results.filter(r => Rooms.normalize(r.name).includes(q) || (matchId && r.id === String(query).trim()));
  }

  _placeholder(key) {
    return [{ name: this.homey.__(`flow.${key}`), description: this.homey.__(`flow.${key}_hint`), id: NONE }];
  }

  _roomLabels() {
    return {
      allRooms: this.homey.__('flow.all_rooms'),
      roomId: id => this.homey.__('flow.room_id', { id }),
      roomIds: ids => this.homey.__('flow.room_ids', { ids: ids.join(', ') }),
      notFound: names => this.homey.__('flow.not_found', { names: names.join(', ') }),
    };
  }

  /** Single room; with any: true an empty "Any room" choice comes first (trigger filters). */
  _roomAutocomplete(query, args, { any = false } = {}) {
    const groups = this._roomGroups(args.device);
    const results = [];
    for (const g of groups) {
      for (const r of g.rooms.filter(x => !x.hidden)) {
        results.push({
          name: g.label ? `${r.name} (${g.label})` : r.name,
          description: this.homey.__('flow.room_id', { id: r.id }),
          id: g.mapId != null ? `floor:${g.mapId}:room:${r.id}` : String(r.id),
        });
      }
    }
    if (results.length === 0 && !any) return this._placeholder('no_rooms');
    const filtered = this._filter(results, query, { matchId: true });
    return any ? [{ name: this.homey.__('flow.any_room'), description: this.homey.__('flow.any_room_hint'), id: '' }, ...filtered] : filtered;
  }

  /** Several rooms: typed combination, "All rooms", single rooms and (small homes) pairs. */
  _multiRoomAutocomplete(query, args) {
    const groups = this._roomGroups(args.device);
    if (!groups.some(g => g.rooms.length > 0)) return this._placeholder('no_rooms');
    const labels = this._roomLabels();
    const results = [];
    for (const g of groups) {
      const encode = ids => (g.mapId != null ? `floor:${g.mapId}:rooms:${ids.join(',')}` : ids.join(','));
      results.push(...Rooms.multiRoomSuggestions(query || '', g.rooms, encode, g.label ? ` (${g.label})` : '', labels));
    }
    return results;
  }

  /**
   * Zones or waypoints. Actions get floor-encoded ids (so the robot can switch floor first);
   * trigger filters (any: true) use the plain item id that the trigger state carries.
   */
  _floorItemAutocomplete(query, device, kind, { any = false } = {}) {
    const zone = kind === 'zone';
    const description = this.homey.__(zone ? 'flow.custom_zone' : 'flow.custom_waypoint');
    const results = [];
    if (device && device.isMultiFloor()) {
      for (const floor of device.getFloorList()) {
        const items = zone ? device.getFloorZones(floor.mapId) : device.getFloorWaypoints(floor.mapId);
        for (const it of items) {
          results.push({ name: `${it.name} (${floor.name})`, description, id: any ? it.id : `floor:${floor.mapId}:item:${it.id}` });
        }
      }
    } else if (device) {
      for (const it of (zone ? device.getZones() : device.getWaypoints())) results.push({ name: it.name, description, id: it.id });
    }
    if (any) {
      const key = zone ? 'any_zone' : 'any_waypoint';
      return [{ name: this.homey.__(`flow.${key}`), description: this.homey.__(`flow.${key}_hint`), id: '' }, ...this._filter(results, query)];
    }
    if (results.length === 0) return this._placeholder(zone ? 'no_zones' : 'no_waypoints');
    return this._filter(results, query);
  }

  _shortcutAutocomplete(query, args, { any = false } = {}) {
    const shortcuts = args.device ? args.device.getShortcuts() : [];
    const results = shortcuts.map(s => ({
      name: s.name,
      description: this.homey.__('flow.shortcut_n', { n: s.index != null ? s.index : s.id }),
      id: String(s.id),
    }));
    if (any) {
      return [{ name: this.homey.__('flow.any_shortcut'), description: this.homey.__('flow.any_shortcut_hint'), id: '' }, ...this._filter(results, query)];
    }
    if (results.length === 0) return this._placeholder('no_shortcuts');
    return this._filter(results, query);
  }

  _floorAutocomplete(query, args) {
    const device = args.device;
    if (!device || !device.isMultiFloor()) return this._placeholder('not_multi_floor');
    const floors = device.getFloorList();
    if (floors.length === 0) return this._placeholder('no_floors');
    const results = floors.map(f => ({
      name: f.name,
      description: this.homey.__('flow.map_id', { id: f.mapId }),
      id: String(f.mapId),
    }));
    return this._filter(results, query);
  }

  // ════════════════════════════════════════════════════════════════════════
  // Pairing and repair
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Log in, detecting the server region when asked. Only an "unknown e-mail" answer or an
   * unreachable server moves on to the next region: a wrong password stops immediately, so
   * automatic detection never burns the 5 attempts before Dreame's 15-minute lock. A region where
   * the login works but that has no vacuums is skipped in favour of one that has (EU/US/SG
   * accounts are shared, devices are not).
   * `discoveryError` explains an empty result: a device list that could not be read, or (auto)
   * a region that could not be reached.
   * @returns {Promise<{ api: DreameApi, region: string, vacuums: object[], discoveryError: Error|null }>}
   */
  async _loginAndDiscover(username, password, region) {
    const auto = region === 'auto';
    const order = auto ? DreameApi.REGIONS : [DreameApi.normalizeRegion(region)];
    let firstLogin = null;
    let listError = null; // a device list that could not be read
    let unreachable = null; // auto: the first region whose server did not answer
    let lastError = null;

    for (const r of order) {
      const api = new DreameApi({ username, password, country: r });
      api.logger = (...args) => this.log(...args);
      try {
        await api.login({ force: true });
      } catch (err) {
        lastError = err;
        this.log('Pairing: login failed', { region: r, kind: err.kind, status: err.status });
        if (auto && err instanceof DreameApi.DreameAuthError && err.kind === 'unknown_user') continue;
        if (auto && err instanceof DreameApi.DreameTransientError) {
          // One unreachable region must not stop the detection before the account's region
          if (!unreachable) unreachable = { region: r, error: err };
          continue;
        }
        throw err;
      }
      let vacuums = [];
      try {
        vacuums = (await api.getDevices()).filter(d => d.model && d.model.startsWith('dreame.vacuum.'));
      } catch (err) {
        if (!listError) listError = new Error(`Could not read the devices on the Dreame ${r.toUpperCase()} server: ${err.message}`);
        this.log('Pairing: device list failed', { region: r, error: err.message });
      }
      this.log('Pairing: login ok', { region: r, vacuums: vacuums.length, models: vacuums.map(v => v.model) });
      if (vacuums.length > 0) return { api, region: r, vacuums, discoveryError: null };
      if (!firstLogin) firstLogin = { api, region: r, vacuums: [] };
    }
    if (firstLogin) {
      const missed = unreachable && new Error(`The Dreame ${unreachable.region.toUpperCase()} server could not be reached (${unreachable.error.message}), so your vacuums may be there. Try again later, or choose your region.`);
      return { ...firstLogin, discoveryError: listError || missed || null };
    }
    // No region accepted the login; an unreachable region may be the account's region
    throw (unreachable && unreachable.error) || lastError || new Error('Login failed');
  }

  /**
   * All vacuums share the account's server region (app setting). A login that found vacuums on
   * another region may only take over when it also lists the vacuums that are already paired;
   * otherwise those would be re-pointed to a server that does not know them.
   */
  _assertRegionFits({ region, vacuums }) {
    const current = this.homey.app.getRegion();
    const paired = this.getDevices();
    if (paired.length === 0 || region === current) return;
    const listed = new Set(vacuums.map(v => String(v.did)));
    if (paired.every(d => listed.has(String(d.getData().id)))) return;
    throw new Error(`Your other vacuums use the Dreame ${current.toUpperCase()} server, but this login found vacuums on the ${region.toUpperCase()} server. Homey can use one server region at a time: choose ${current.toUpperCase()}, or remove the other vacuums first.`);
  }

  /** Homey supports one Dreame account; refuse to silently re-point existing devices. */
  _assertSameAccount(api, username) {
    if (this.getDevices().length === 0) return;
    const storedUid = this.homey.settings.get('uid');
    const storedUser = String(this.homey.settings.get('username') || '').trim().toLowerCase();
    const sameUid = storedUid && api.uid && String(storedUid) === String(api.uid);
    const sameUser = storedUser && storedUser === String(username).trim().toLowerCase();
    if (sameUid || (!storedUid && sameUser) || (!storedUid && !storedUser)) return;
    throw new Error('This is a different Dreame account than the one your other vacuums use. Homey can use one Dreame account at a time: log in with the same account, or remove the other vacuums first.');
  }

  async onPair(session) {
    // The login of this pairing session. The app's account session and region are only replaced
    // once the device list succeeded with vacuums (list_devices): an abandoned login (wrong
    // region, no vacuums) must not re-point the vacuums that are already paired.
    let pairing = null;

    session.setHandler('login', async (data) => {
      const username = String((data && data.username) || '').trim();
      const password = (data && data.password) || '';
      const region = (data && data.region) || 'auto';
      if (!username || !password) throw new Error('Please enter your e-mail address and password.');

      pairing = null;
      const result = await this._loginAndDiscover(username, password, region);
      this._assertSameAccount(result.api, username);
      if (result.vacuums.length > 0) this._assertRegionFits(result);
      pairing = {
        ...result, username, password, committed: false,
      };
      this.log('Pairing: logged in', { region: result.region });
      return true;
    });

    session.setHandler('list_devices', async () => {
      if (!pairing) throw new Error('Please log in first.');
      const { region, vacuums, discoveryError } = pairing;
      if (vacuums.length === 0) {
        if (discoveryError) throw discoveryError;
        throw new Error(`No robot vacuums found in this Dreame account on the ${region.toUpperCase()} server. If your vacuum shows up in the Dreame Home app, go back and choose "Detect automatically" or another region.`);
      }
      this._assertRegionFits(pairing);
      if (!pairing.committed) {
        // Restarts the paired vacuums too (e.g. when this replaces a rejected session)
        this.homey.app.useSession(pairing.api, { username: pairing.username, password: pairing.password, country: region });
        this.homey.app.notifyCredentialsChanged();
        pairing.committed = true;
        this.log('Pairing: session committed', { region });
      }
      const existing = new Set(this.getDevices().map(d => String(d.getData().id)));
      return vacuums
        .filter(d => !existing.has(String(d.did)))
        .map(d => ({
          name: d.customName || (d.deviceInfo && d.deviceInfo.displayName) || d.name || 'Dreame Vacuum',
          data: { id: String(d.did) },
          store: {
            model: d.model,
            bindDomain: d.bindDomain || '',
            masterUid: d.masterUid ? String(d.masterUid) : '',
            firmwareVersion: d.ver ? String(d.ver) : '',
          },
          settings: { country: region },
        }));
    });
  }

  async onRepair(session, device) {
    session.setHandler('login', async (data) => {
      const username = String((data && data.username) || '').trim();
      const password = (data && data.password) || '';
      if (!username || !password) throw new Error('Please enter your e-mail address and password.');

      // Try the stored region first; an "unknown e-mail" answer falls back to detection
      let result;
      try {
        result = await this._loginAndDiscover(username, password, this.homey.app.getRegion());
      } catch (err) {
        if (!(err instanceof DreameApi.DreameAuthError && err.kind === 'unknown_user')) throw err;
        result = await this._loginAndDiscover(username, password, 'auto');
      }

      // Only a device list that contains this vacuum proves it is the right account and region
      const did = String(device.getData().id);
      if (!result.vacuums.some(v => String(v.did) === did)) {
        if (result.discoveryError) throw result.discoveryError;
        throw new Error('This vacuum is not in that Dreame account. Log in with the account the vacuum was added with.');
      }
      this.homey.app.useSession(result.api, { username, password, country: result.region });
      this.homey.app.notifyCredentialsChanged();
      this.log('Repair: logged in', { region: result.region });
      return true;
    });
  }

}

module.exports = DreameVacuumDriver;
