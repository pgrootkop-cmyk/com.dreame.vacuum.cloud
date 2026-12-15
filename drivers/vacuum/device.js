'use strict';

const Homey = require('homey');
const DreameApi = require('../../lib/DreameApi');
const DreameMqtt = require('../../lib/DreameMqtt');
const C = require('../../lib/constants');
const S = require('../../lib/state');
const SessionTracker = require('../../lib/session');
const Rooms = require('../../lib/rooms');
const Models = require('../../lib/models');
const MapCodec = require('../../lib/MapCodec');
const MapRenderer = require('../../lib/MapRenderer');

const { PROP, ACTION } = C;

// ── Timing ──────────────────────────────────────────────────────────────────
const POLL_FAST = 5000; // MQTT down: cloud-cache poll
const POLL_ACTIVE = 30000; // MQTT up + cleaning (backup)
const POLL_IDLE = 60000; // MQTT up + idle (safety net)
const COMMAND_DEBOUNCE_MS = 10000; // skip polls right after a command (cloud cache lags)
const MQTT_STALE_CLEANING_MS = 2 * 60 * 1000; // silent MQTT while cleaning -> fast polling
const MQTT_SILENT_IDLE_MS = 10 * 60 * 1000; // silent MQTT while idle -> relay refresh
const RELAY_REFRESH_MIN_MS = 5 * 60 * 1000; // at most one watchdog relay read per 5 min
const POLL_OVERRIDE_GRACE_MS = 15 * 60 * 1000; // cache values without a timestamp / unconfirmed writes
const OPTIMISTIC_HOLD_MS = 60 * 1000; // keep "cleaning" after a start until the robot reports
const MQTT_AUTH_REFRESH_MIN_MS = 5 * 60 * 1000; // at most one token refresh per refused token
const RESTORE_RETRY_MS = 60 * 1000; // retry a failed CleanGenius / waypoint restore once
const WAYPOINT_ARRIVAL_MM = 1000; // at the waypoint: live position this close (positions arrive every few s)
const MAP_REFRESH_INTERVAL = 10 * 60 * 1000; // map refresh while MQTT is down
const MAP_IDLE_REFRESH_MS = 6 * 60 * 60 * 1000; // periodic map refresh while idle
const MAP_AFTER_CLEAN_DELAY_MS = 90 * 1000; // re-read map/rooms after a finished clean
const MAP_LIST_REFRESH_MIN_MS = 10 * 60 * 1000; // throttle map-list refreshes for unknown floors
const MQTT_RESTART_DELAY = 30 * 60 * 1000; // full MQTT restart after giving up
const KEEP_ALIVE_MS = 60 * 1000; // dock sensor heartbeat on DOCK_STATUS models
const SESSION_TICK_MS = 30 * 1000;
const LIVE_FRAME_STALE_MS = 60 * 1000; // no live 6-1 frame this long while cleaning: use map downloads
const LIVE_MAP_REFRESH_MS = 60 * 1000; // map refresh interval while cleaning without live frames
const PROBE_VERSION = 8; // v7: robust relay probe + model data; v8: MAP_SAVING 13-1 (map version 0)

// Props read via the relay when MQTT is silent or the cloud cache misses them
const CORE_PROPS = [PROP.STATE, PROP.ERROR, PROP.BATTERY, PROP.CHARGING_STATUS, PROP.STATUS, PROP.TASK_STATUS, PROP.FAULTS];
const CORE_KEYS = new Set(['2-1', '3-1', '4-1', '4-7']);

// Always present
const BASE_CAPABILITIES = [
  'onoff', 'vacuumcleaner_state', 'measure_battery', 'dreame_suction_level', 'dreame_cleaning_mode',
  'dreame_water_volume', 'dreame_cleaned_area', 'dreame_cleaning_time', 'dreame_cleaning_progress',
  'dreame_carpet_boost', 'dreame_dnd', 'dreame_error', 'dreame_current_room', 'dreame_main_brush_left',
  'dreame_side_brush_left', 'dreame_filter_left', 'dreame_sensor_dirty_left', 'alarm_problem', 'alarm_stuck',
  'alarm_bin_full', 'dreame_last_clean_area', 'dreame_last_clean_duration', 'button.refresh_map',
];

// Capabilities that exist only when the robot reports the property (relay probe)
const PROBE_CAPABILITIES = {
  '4-27': ['dreame_child_lock'],
  '4-11': ['dreame_resume_cleaning'],
  '4-29': ['dreame_tight_mopping'],
  '28-27': ['dreame_silent_drying'],
  '4-28': ['dreame_carpet_sensitivity'],
  '4-36': ['dreame_carpet_cleaning'],
  '4-46': ['dreame_mop_wash_level'],
  '4-40': ['dreame_drying_time'],
  '7-1': ['dreame_volume'],
  '28-8': ['dreame_water_temperature'],
  '28-86': ['dreame_mop_pressure'],
  '3-2': ['dreame_charging_status'],
  '4-64': ['dreame_drying_progress'],
  '4-60': ['dreame_drainage_status'],
  '27-4': ['dreame_detergent_status', 'alarm_generic.detergent'],
  '27-15': ['dreame_hot_water_status'],
  '12-4': ['dreame_total_cleaned_area'],
  '4-1': ['dreame_status'],
  '4-7': ['dreame_task_status'],
  '4-53': ['dreame_mop_pad_installed'],
  '15-3': ['dreame_dust_collection_available'],
  '15-5': ['dreame_dust_collection'],
  '27-2': ['dreame_dirty_water_tank', 'alarm_generic.dirty_water'],
  '27-3': ['dreame_dust_bag'],
  '18-1': ['dreame_mop_pad_left'],
  '4-25': ['dreame_self_wash_status'],
  '3-3': ['dreame_off_peak_charging'],
};

// Everything the one-time relay probe asks the robot for
const PROBE_PROPS = (() => {
  const keys = new Set([
    ...Object.keys(PROBE_CAPABILITIES), '4-50', '28-5', '4-58', '4-48', '15-1', '15-2', '27-1', '4-6',
    '4-61', '4-41', '4-26', '4-45', '4-18', '14-4', '2-1', '3-1', '4-63', '4-23', '4-33', '5-1', '5-4',
    '4-51', '4-52', '28-1', '4-105', '28-22', '27-27', '4-5', '13-1',
    ...C.CONSUMABLES.flatMap(c => [`${c.percent.siid}-${c.percent.piid}`, `${c.hours.siid}-${c.hours.piid}`]),
  ]);
  return [...keys].map((k) => {
    const [siid, piid] = k.split('-').map(Number);
    return { siid, piid };
  });
})();

/** OBJECT_NAME (6-3) as "path[,key]": MQTT sends that string, the cloud cache may send a list. */
function objectNameFromValue(value) {
  let v = value;
  if (typeof v === 'string' && v.trim().startsWith('[')) {
    try { v = JSON.parse(v); } catch (_) { /* keep the string */ }
  }
  if (Array.isArray(v)) return v.length ? String(v[0]) : null;
  return v ? String(v) : null;
}

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const key = (p) => `${p.siid}-${p.piid}`;
const SUCTION_REVERSE = C.invert(C.SUCTION_MAP);
const WATER_REVERSE = C.invert(C.WATER_VOLUME_MAP);
const CG_REVERSE = C.invert(C.CLEANGENIUS_MAP);
const CG_MODE_REVERSE = C.invert(C.CLEANGENIUS_MODE_MAP);
const ROUTE_REVERSE = C.invert(C.CLEANING_ROUTE_MAP);
const WASH_FREQ_REVERSE = C.invert(C.MOP_WASH_FREQ_MAP);
const CARPET_SENS_REVERSE = C.invert(C.CARPET_SENSITIVITY_MAP);
const CARPET_CLEAN_REVERSE = C.invert(C.CARPET_CLEANING_MAP);
const WASH_LEVEL_REVERSE = C.invert(C.MOP_WASH_LEVEL_MAP);
const WATER_TEMP_REVERSE = C.invert(C.WATER_TEMP_MAP);
const PRESSURE_REVERSE = C.invert(C.MOP_PRESSURE_MAP);
const MOPPING_TYPE_REVERSE = C.invert(C.MOPPING_TYPE_MAP);
const WATER_SELF_WASH_STATUSES = new Set([1, 2, 3, 10]); // 4-6 values meaning tank or mop installed
const CONSUMABLE_BY_PERCENT = new Map(C.CONSUMABLES.map(c => [key(c.percent), c]));
const CONSUMABLE_BY_HOURS = new Map(C.CONSUMABLES.map(c => [key(c.hours), c]));
const MODE_LABELS = {
  sweeping: 'Vacuum', mopping: 'Mop', sweeping_and_mopping: 'Vacuum and mop', mopping_after_sweeping: 'Vacuum, then mop',
};

class DreameVacuumDevice extends Homey.Device {

  // ════════════════════════════════════════════════════════════════════════
  // Lifecycle
  // ════════════════════════════════════════════════════════════════════════

  async onInit() {
    this._did = String(this.getData().id);
    this._deleted = false;
    this._bindDomain = this.getStoreValue('bindDomain') || '';
    this._props = new Map(); // 'siid-piid' -> { value, ts, source }
    this._unsupportedProps = new Set(this.getStoreValue('unsupportedProps') || []);
    this._probeComplete = !!this.getStoreValue('probeComplete');
    this._applyChain = Promise.resolve();
    this._pollInterval = null;
    this._currentPollInterval = POLL_FAST;
    this._polling = false;
    this._pollCycle = 0;
    this._lastCommandTime = 0;
    this._lastRelayRefresh = 0;
    this._coreMissStreak = 0;
    this._mqttConnected = false;
    this._mqttConnectedAt = 0;
    this._mqttListeners = null;
    this._timers = new Set();
    this._loggedOnce = new Set();
    this._listenersRegistered = new Set();
    this._triggerState = {}; // last values for edge-triggered cards
    this._consumables = {}; // key -> { percent, hours }
    this._robotWorld = null; // { x, y } live robot position (map world units)
    this._robotCurrentRoomId = null;
    this._chargerRoomId = null;
    this._activeSegments = null;
    this._completedRooms = null;
    this._mapCache = null; // { decoded, base, mapId }
    this._lastMapRequest = 0;
    this._shortcuts = this.getStoreValue('shortcuts') || [];
    this._zones = this.getStoreValue('zones') || [];
    this._waypoints = this.getStoreValue('waypoints') || [];
    this._rooms = this.getStoreValue('rooms') || [];
    this._multiFloor = !!this.getStoreValue('multiFloor');
    this._currentMapId = this.getStoreValue('currentMapId') ?? null;
    this._floorMaps = this.getStoreValue('floorMaps') || {};
    this._floorZones = this.getStoreValue('floorZones') || {};
    this._floorWaypoints = this.getStoreValue('floorWaypoints') || {};
    this._roomSettings = this.getStoreValue('roomSettings') || {};
    this._cgRestore = this.getStoreValue('cgRestore') ?? null;
    this._restoring = Promise.resolve(); // in-flight restore after a job (start paths wait for it)
    this._optimisticState = null; // { value, at }: state set by a start command
    this._errorTriggersSeeded = false;
    this._lastAuthRefreshAt = 0;
    this._mapListKey = null; // object name + md5 of the last fully processed map list
    this._operationalState = null;
    this._session = new SessionTracker();

    this._loadModelInfo();
    // What Homey uses: the robot's multi-floor flag only counts while the device setting allows it
    const multiFloor = `${this.isMultiFloor()}${this._multiFloor && !this.isMultiFloor() ? ' (robot: on, off in device settings)' : ''}`;
    this.log(`[INIT] ${this.getStoreValue('model') || 'unknown model'}, multiFloor=${multiFloor}, floors=${Object.keys(this._floorMaps).length}, rooms=${this._rooms.length}, probe=${this._probeComplete ? 'done' : 'pending'}`);

    if (this.getStoreValue('probeVersion') !== PROBE_VERSION) {
      // Earlier probes could complete on an empty relay answer and wrongly mark properties
      this._unsupportedProps = new Set();
      this._probeComplete = false;
      await this.setStoreValue('unsupportedProps', []);
      await this.setStoreValue('probeComplete', false);
      await this.setStoreValue('probeVersion', PROBE_VERSION);
    }

    await this._setupCapabilities();
    this._registerCapabilityListeners();

    // The account's sign-in is rejected (latched across restarts): show Repair right away
    const startApi = this.homey.app.getApi();
    if (startApi && startApi.authFailure) this.onAuthFailure(startApi.authFailure);

    await this._fetchDeviceInfo();
    this._loadModelInfo();

    // The server region belongs to the account (app setting): mirror it in the device setting
    const appRegion = this.homey.app.getRegion();
    if (this.getSetting('country') !== appRegion) {
      await this.setSettings({ country: appRegion }).catch(this.error);
    }

    // Decode the cached map once (rooms, charger room, live room lookups)
    this._loadCachedMap();

    this.restartPolling();
    if (this.homey.platform === 'local') this._connectMqtt();

    this._every(SESSION_TICK_MS, () => {
      this._dispatchSessionEvents(this._session.tick());
      this._maybeLiveMapRefresh();
    });
    this._every(MAP_IDLE_REFRESH_MS, () => { if (!this._isCleaning()) this.refreshMap().catch(() => {}); });
    if (this._model.dockStatus) this._every(KEEP_ALIVE_MS, () => this._keepAlive().catch(() => {}));
    this._after(5000, () => this._probeMultiFloor().catch(e => this._warn(`[FLOOR] Probe failed: ${e.message}`)));
  }

  async onUninit() {
    this._teardown();
  }

  onDeleted() {
    this._deleted = true;
    this._teardown();
    this.homey.app.releaseMqtt(this._did);
  }

  _teardown() {
    this.stopPolling();
    this._stopMapRefreshTimer();
    this._cancelMqttRetryTimer();
    this._cancelMqttRestartTimer();
    for (const t of this._timers) {
      this.homey.clearTimeout(t);
      this.homey.clearInterval(t);
    }
    this._timers.clear();
    this._removeMqttListeners();
  }

  _after(ms, fn) {
    const t = this.homey.setTimeout(() => {
      this._timers.delete(t);
      if (!this._deleted) fn();
    }, ms);
    this._timers.add(t);
    return t;
  }

  _every(ms, fn) {
    const t = this.homey.setInterval(() => { if (!this._deleted) fn(); }, ms);
    this._timers.add(t);
    return t;
  }

  _loadModelInfo() {
    this._model = Models.getModelInfo(this.getStoreValue('model') || '', this.getStoreValue('firmwareVersion'));
  }

  /**
   * Device info from the cloud: MQTT broker (bindDomain), owner uid (masterUid, used in the MQTT
   * topic; differs from the login uid for shared devices) and firmware build.
   */
  async _fetchDeviceInfo() {
    try {
      const api = this.homey.app.getApi();
      if (!api || api.authFailure) return;
      const info = await api.getDeviceInfo(this._did);
      if (info.bindDomain && info.bindDomain !== this._bindDomain) {
        this._bindDomain = info.bindDomain;
        await this.setStoreValue('bindDomain', this._bindDomain);
      }
      if (info.masterUid && String(info.masterUid) !== this.getStoreValue('masterUid')) {
        await this.setStoreValue('masterUid', String(info.masterUid));
      }
      let ver = info.fw_ver || info.ver;
      try {
        const otc = await api.getDeviceOtcInfo(this._did);
        if (otc && otc.fw_ver) ver = otc.fw_ver;
      } catch (_) { /* optional */ }
      if (ver && String(ver) !== this.getStoreValue('firmwareVersion')) {
        await this.setStoreValue('firmwareVersion', String(ver));
      }
      if (info.model && !this.getStoreValue('model')) await this.setStoreValue('model', info.model);
    } catch (err) {
      this.error('Failed to fetch device info:', err.message);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Logging
  // ════════════════════════════════════════════════════════════════════════

  _warn(message) {
    this.log(`[DIAG:WARN] ${message}`);
  }

  /** Log a message only once per key (e.g. an unknown state value). */
  _warnOnce(id, message) {
    if (this._loggedOnce.has(id)) return;
    this._loggedOnce.add(id);
    this._warn(message);
  }

  /**
   * Every command sent to the robot is logged (visible in diagnostic reports), so "did the app
   * start the robot?" questions can be answered (forum #134).
   */
  _logCommand(text) {
    this.log(`[CMD] ${text}`);
  }

  _logEvent(text) {
    this.log(`[EVENT] ${text}`);
  }

  // ════════════════════════════════════════════════════════════════════════
  // Capabilities
  // ════════════════════════════════════════════════════════════════════════

  async _setupCapabilities() {
    for (const cap of BASE_CAPABILITIES) {
      if (!this.hasCapability(cap)) await this.addCapability(cap).catch(this.error);
    }
    await this._syncProbeCapabilities();
  }

  /** Add or remove the property-dependent capabilities based on the probe result. */
  async _syncProbeCapabilities() {
    const supported = (k) => !this._probeComplete || !this._unsupportedProps.has(k);
    const want = new Map();
    for (const [k, caps] of Object.entries(PROBE_CAPABILITIES)) {
      for (const cap of caps) want.set(cap, (want.get(cap) || false) || supported(k));
    }
    want.set('dreame_water_tank', supported('27-1') || supported('4-6'));
    want.set('alarm_tank_empty', supported('27-1') || supported('4-41'));
    want.set('dreame_dock_cleaning_status', supported('4-25') || supported('4-61'));
    const autoSwitch = supported('4-50');
    want.set('dreame_cleangenius', autoSwitch);
    want.set('dreame_cleaning_route', autoSwitch);
    want.set('dreame_mop_wash_frequency', autoSwitch && supported('4-25'));
    want.set('dreame_auto_drying', autoSwitch && supported('4-25'));
    want.set('dreame_max_suction', autoSwitch && this._model.maxSuctionPower);
    want.set('dreame_mopping_type', autoSwitch && supported('4-25') && this._model.moppingTypeAvailable);
    want.set('dreame_mop_pressure', supported('28-86') && (this._model.mopPressure || !this._model.known));
    want.set('dreame_mop_pad_installed', supported('4-53') || supported('4-6'));
    want.set('dreame_auto_empty_frequency', (this._model.autoEmptyMode || this._model.intelligentAutoEmpty) ? supported('15-1') : supported('15-2'));
    want.set('dreame_current_floor', this.isMultiFloor());

    for (const [cap, shouldHave] of want) {
      if (shouldHave && !this.hasCapability(cap)) await this.addCapability(cap).catch(this.error);
      else if (!shouldHave && this.hasCapability(cap)) await this.removeCapability(cap).catch(this.error);
    }
    // Drying time range differs per model (Tasshack: 1-3, 2-4, 3-5 h, custom lists, 2-12 h)
    if (this.hasCapability('dreame_drying_time')) {
      const times = this._model.dryingTimes;
      await this.setCapabilityOptions('dreame_drying_time', {
        min: Math.min(...times), max: Math.max(...times), step: 1,
      }).catch(() => {});
    }
  }

  _registerCapabilityListeners() {
    const listen = (cap, fn) => {
      if (!this.hasCapability(cap) || this._listenersRegistered.has(cap)) return;
      this._listenersRegistered.add(cap);
      this.registerCapabilityListener(cap, fn.bind(this));
    };
    listen('onoff', async (v) => (v ? this.startCleaning({ source: 'onoff' }) : this.returnToDock()));
    listen('vacuumcleaner_state', this._onVacuumState);
    listen('dreame_suction_level', this.setSuctionLevel);
    listen('dreame_cleaning_mode', this.setCleaningMode);
    listen('dreame_water_volume', this.setWaterVolume);
    listen('dreame_carpet_boost', (v) => this._setProp(PROP.CARPET_BOOST, v ? 1 : 0, 'carpet boost'));
    listen('dreame_dnd', (v) => this.setDnd(v));
    listen('dreame_cleangenius', (v) => this.setCleanGenius(v));
    listen('dreame_cleaning_route', this.setCleaningRoute);
    listen('dreame_mop_wash_frequency', this.setMopWashFrequency);
    listen('dreame_child_lock', (v) => this._setProp(PROP.CHILD_LOCK, v ? 1 : 0, 'child lock'));
    listen('dreame_resume_cleaning', (v) => this._setProp(PROP.RESUME_CLEANING, v ? 1 : 0, 'resume cleaning'));
    listen('dreame_tight_mopping', (v) => this._setProp(PROP.TIGHT_MOPPING, v ? 1 : 0, 'tight mopping'));
    listen('dreame_silent_drying', (v) => this._setProp(PROP.SILENT_DRYING, v ? 1 : 0, 'silent drying'));
    listen('dreame_carpet_sensitivity', this.setCarpetSensitivity);
    listen('dreame_carpet_cleaning', this.setCarpetCleaning);
    listen('dreame_mopping_type', this.setMoppingType);
    listen('dreame_mop_wash_level', this.setMopWashLevel);
    listen('dreame_drying_time', this.setDryingTime);
    listen('dreame_volume', this.setVolume);
    listen('dreame_water_temperature', this.setWaterTemperature);
    listen('dreame_auto_empty_frequency', this.setAutoEmptyFrequency);
    listen('dreame_mop_pressure', this.setMopPressure);
    listen('dreame_off_peak_charging', (v) => this.setOffPeakCharging(v));
    listen('dreame_auto_drying', (v) => this.setAutoDrying(v));
    listen('dreame_max_suction', (v) => this.setMaxSuction(v));
    listen('button.refresh_map', () => this.refreshMap());
  }

  async _set(cap, value) {
    if (value === undefined || !this.hasCapability(cap)) return;
    if (this.getCapabilityValue(cap) === value) return;
    await this.setCapabilityValue(cap, value).catch(e => this.error(`Set ${cap}:`, e.message));
  }

  // ════════════════════════════════════════════════════════════════════════
  // Property pipeline
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Record property results and apply them (serialised). Each entry keeps `ts` (when we got it)
   * and `t` (when the value was current: the cloud cache's updatedAt for polls, else `ts`).
   * - A cloud-cache value with updatedAt only wins when it is newer than the stored value, so a
   *   docked robot shows up as soon as the cache has it (also with MQTT down), and a cache that
   *   still holds the pre-command state cannot undo a command. A local write the robot never
   *   confirmed gives way after 15 minutes.
   * - Without updatedAt: 'relay' (robot) and 'mqtt' (push) beat 'poll': a cached value never
   *   overrides robot data that is less than 15 minutes old, and a poll that was requested
   *   before a push is dropped (Tasshack push-time filter).
   */
  _ingest(results, source, requestedAt = Date.now()) {
    if (!Array.isArray(results)) return this._applyChain;
    const now = Date.now();
    const changed = new Set();
    for (const r of results) {
      if (!r || r.siid === undefined || r.piid === undefined) continue;
      const k = key(r);
      if (r.code !== undefined && r.code !== 0) continue;
      const prev = this._props.get(k);
      const updatedAt = source === 'poll' ? this._cacheTime(r.updatedAt) : null;
      if (source === 'poll' && prev) {
        if (updatedAt !== null) {
          const unconfirmedWrite = prev.source === 'write' && now - prev.ts >= POLL_OVERRIDE_GRACE_MS;
          if (updatedAt <= prev.t && !unconfirmedWrite) continue;
        } else if (prev.source !== 'poll' && (prev.ts > requestedAt || now - prev.ts < POLL_OVERRIDE_GRACE_MS)) {
          continue;
        }
      }
      this._props.set(k, {
        value: r.value, ts: now, t: updatedAt !== null ? updatedAt : now, source,
      });
      changed.add(k);
    }
    if (changed.size === 0) return this._applyChain;
    return this._enqueue(() => this._apply(changed));
  }

  /** Cloud-cache updatedAt as epoch ms (null when absent); a value in seconds is scaled. */
  _cacheTime(updatedAt) {
    const v = Number(updatedAt);
    if (updatedAt === null || updatedAt === undefined || !Number.isFinite(v) || v <= 0) return null;
    return v < 1e12 ? v * 1000 : v;
  }

  _enqueue(fn) {
    this._applyChain = this._applyChain.then(fn).catch(e => this.error('[APPLY]', e && e.stack ? e.stack : e));
    return this._applyChain;
  }

  _val(k) {
    const p = this._props.get(k);
    return p ? p.value : undefined;
  }

  async _apply(changed) {
    if (this._deleted) return;
    for (const k of changed) {
      try {
        await this._applySimple(k, this._val(k));
      } catch (e) {
        this.error(`[APPLY] ${k}:`, e.message);
      }
    }
    await this._commit();
  }

  /** Map one property to its capability (no cross-property logic here). */
  async _applySimple(k, value) {
    const v = num(value);
    switch (k) {
      case '3-1': if (v !== null) await this._set('measure_battery', Math.max(0, Math.min(100, v))); return;
      case '4-2':
        if (v === null) return;
        await this._set('dreame_cleaning_time', v);
        this._triggerOnChange('cleaning_time_changed', v, { time: v });
        return;
      case '4-3': if (v !== null) await this._set('dreame_cleaned_area', v); return;
      case '4-4': if (SUCTION_REVERSE[v]) await this._set('dreame_suction_level', SUCTION_REVERSE[v]); return;
      case '4-5': // water volume on robots without a self-wash base (others: 4-23 byte 2 or wetness)
        if (this._waterSource() === '4-5' && WATER_REVERSE[v]) await this._set('dreame_water_volume', WATER_REVERSE[v]);
        return;
      case '28-1': case '4-105': // mop humidity (wetness level) on wetness models
        if (this._waterSource() === k && v !== null) await this._set('dreame_water_volume', this._wetnessToWater(v));
        return;
      case '4-6': // robot water tank; the dock tank (27-1) wins when present
        if (v === null) return;
        if (!this._props.has('27-1')) {
          await this._set('dreame_water_tank', v === 0 ? 'not_installed' : v === 99 ? 'in_station' : 'installed');
        }
        // Mop installed: from 4-6 unless the robot unmounts its mop (then 4-53)
        if (!this._model.mopPadUnmounting) await this._set('dreame_mop_pad_installed', WATER_SELF_WASH_STATUSES.has(v));
        return;
      case '4-12': await this._set('dreame_carpet_boost', !!v); return;
      case '5-1': if (!this._props.has('5-4')) await this._set('dreame_dnd', !!v); return;
      case '5-4': await this._applyDndTask(value); return;
      case '4-33': await this._applyCarpetCleaning(); return;
      case '4-27': await this._set('dreame_child_lock', !!v); return;
      case '4-11': await this._set('dreame_resume_cleaning', !!v); return;
      case '4-29': await this._set('dreame_tight_mopping', !!v); return;
      case '28-27': await this._set('dreame_silent_drying', !!v); return;
      case '4-23': await this._applyCleaningMode(v); return;
      case '4-28': if (CARPET_SENS_REVERSE[v]) await this._set('dreame_carpet_sensitivity', CARPET_SENS_REVERSE[v]); return;
      case '4-36': await this._applyCarpetCleaning(); return;
      case '4-46': await this._syncMopWashLevel(); return;
      case '4-51': await this._syncMopWashLevel(); return;
      case '28-22': await this._syncMopWashLevel(); return;
      case '28-8': if (WATER_TEMP_REVERSE[v]) await this._set('dreame_water_temperature', WATER_TEMP_REVERSE[v]); return;
      case '28-86': if (PRESSURE_REVERSE[v]) await this._set('dreame_mop_pressure', PRESSURE_REVERSE[v]); return;
      case '4-40': if (v !== null) await this._set('dreame_drying_time', v); return;
      case '7-1': if (v !== null) await this._set('dreame_volume', v); return;
      case '15-1': case '15-2': await this._applyAutoEmptyMode(k, v); return;
      case '3-2': if (C.CHARGING_STATUS[v]) await this._set('dreame_charging_status', C.CHARGING_STATUS[v]); return;
      case '4-64':
        if (v === null) return;
        await this._set('dreame_drying_progress', v);
        this._triggerOnChange('drying_progress_changed', v, { progress: v });
        return;
      case '4-60': if (C.DRAINAGE_STATUS[v]) await this._set('dreame_drainage_status', C.DRAINAGE_STATUS[v]); return;
      case '27-4': if (C.DETERGENT_STATUS[v]) await this._set('dreame_detergent_status', C.DETERGENT_STATUS[v]); return;
      case '27-15': if (C.HOT_WATER_STATUS[v]) await this._set('dreame_hot_water_status', C.HOT_WATER_STATUS[v]); return;
      case '4-25':
        if (!C.SELF_WASH_STATUS[v]) return;
        await this._set('dreame_self_wash_status', C.SELF_WASH_STATUS[v]);
        // Dock state follows the self-wash status (4-61 rarely updates; forum #80)
        await this._updateDockState(v === 1 || v === 5 ? 'cleaning' : v === 2 ? 'drying' : 'idle');
        return;
      case '4-61':
        if (this._props.has('4-25') || !C.DOCK_CLEANING_STATUS[v]) return;
        await this._updateDockState(C.DOCK_CLEANING_STATUS[v]);
        return;
      case '4-63':
        if (v === null) return;
        await this._set('dreame_cleaning_progress', v);
        this._triggerOnChange('cleaning_progress_changed', v, { progress: v });
        return;
      case '12-4': if (v !== null) await this._set('dreame_total_cleaned_area', v); return;
      case '4-1':
        if (C.STATUS_LABELS[v]) await this._set('dreame_status', C.STATUS_LABELS[v]);
        else if (v !== null) this._warnOnce(`status-${v}`, `[STATUS] Unknown STATUS value ${v}`);
        return;
      case '4-7':
        if (C.TASK_STATUS_LABELS[v]) await this._set('dreame_task_status', C.TASK_STATUS_LABELS[v]);
        else if (v !== null) this._warnOnce(`task-${v}`, `[STATUS] Unknown TASK_STATUS value ${v}`);
        return;
      case '4-53': // only meaningful on mop-unmounting robots, where 0 means installed (Tasshack device.py)
        if (v === null || !this._model.mopPadUnmounting) return;
        await this._set('dreame_mop_pad_installed', v === 0);
        return;
      case '15-3': if (C.DUST_COLLECTION[v]) await this._set('dreame_dust_collection_available', C.DUST_COLLECTION[v]); return;
      case '15-5': if (C.AUTO_EMPTY_STATUS[v]) await this._set('dreame_dust_collection', C.AUTO_EMPTY_STATUS[v]); return;
      case '27-1': await this._applyCleanWaterTank(v); return;
      case '27-2': if (C.DIRTY_WATER_TANK_STATUS[v]) await this._set('dreame_dirty_water_tank', C.DIRTY_WATER_TANK_STATUS[v]); return;
      case '27-3': if (C.DUST_BAG_STATUS[v]) await this._set('dreame_dust_bag', C.DUST_BAG_STATUS[v]); return;
      case '4-50': await this._applyAutoSwitch(value); return;
      case '28-5': this._cleanGeniusMode = CG_MODE_REVERSE[v] || this._cleanGeniusMode; return;
      case '4-48': await this._applyShortcuts(value); return;
      case '3-3': await this._applyOffPeak(value); return;
      case '6-7': await this._applyMultiFloorFlag(value); return;
      case '6-8': await this._applyMapList(value); return;
      default:
        if (CONSUMABLE_BY_PERCENT.has(k)) await this._applyConsumable(CONSUMABLE_BY_PERCENT.get(k), 'percent', v);
        else if (CONSUMABLE_BY_HOURS.has(k)) await this._applyConsumable(CONSUMABLE_BY_HOURS.get(k), 'hours', v);
    }
  }

  async _applyCleaningMode(v) {
    if (v === null) return;
    const opts = this._modeOptions();
    const d = S.decodeCleaningMode(v, opts);
    if (d.grouped) this._groupedModeRaw = v;
    // Every raw change in the log (diagnostic reports): models disagree on wire 0/2
    if (v !== this._lastModeRaw) {
      this._lastModeRaw = v;
      this.log(`[MODE] ${this.getStoreValue('model') || '?'} 4-23=${v} -> ${d.mode || '?'} (lifting ${opts.mopPadLifting ? 'yes' : 'no'}, self-wash ${opts.selfWashBase ? 'yes' : 'no'}, mapping ${opts.swapOverride})`);
    }
    // Always follow the robot, docked too, like Tasshack (_cleaning_mode_changed): a mode chosen in
    // the Dreame app must show up here. v1.0 only followed it while cleaning because idle robots
    // "may report a reset value (0)"; that was never confirmed, and it hid real mode changes.
    if (d.mode) await this._set('dreame_cleaning_mode', d.mode);
    if (d.grouped && d.washFreq !== null) {
      const freq = d.washFreq === 0 ? 'by_room' : WASH_FREQ_REVERSE[d.washFreq];
      if (freq) await this._set('dreame_mop_wash_frequency', freq);
    }
    if (d.grouped && this._waterSource() === '4-23') {
      const water = WATER_REVERSE[(v >> 16) & 0xFF];
      if (water) await this._set('dreame_water_volume', water);
    }
  }

  /**
   * Where the robot keeps its water / mop humidity (Tasshack device.py:2211-2268, 8151-8177):
   * wetness models in 28-1 (or 4-105), other self-wash robots in byte 2 of 4-23, others in 4-5.
   */
  _waterSource() {
    if (this._model.wetness || this._probeSupports('28-1') || this._probeSupports('4-105')) {
      if (this._model.onboardWetness || (!this._probeSupports('28-1') && this._probeSupports('4-105'))) return '4-105';
      return '28-1';
    }
    if (this._hasSelfWashBase()) return '4-23';
    return '4-5';
  }

  _wetnessToWater(level) {
    if (level > 32) return level > 200 ? 'high' : level < 200 ? 'low' : 'medium';
    return level > 26 ? 'high' : level < 6 ? 'low' : 'medium';
  }

  /** The robot's current cleaning mode (decoded 4-23), else the capability. */
  _currentCleaningMode() {
    const v = num(this._val('4-23'));
    const mode = v !== null ? S.decodeCleaningMode(v, this._modeOptions()).mode : null;
    return mode || this.getCapabilityValue('dreame_cleaning_mode');
  }

  /** The robot's current suction (4-4), else the capability. */
  _currentSuction() {
    return SUCTION_REVERSE[num(this._val('4-4'))] || this.getCapabilityValue('dreame_suction_level');
  }

  /**
   * Carpet cleaning: "ignore" means carpet recognition (4-33) off (Tasshack device.py:8367-8385).
   * Recognition is only on at 1; 3 is "off, carpet boost remembered" (device.py:9463-9467).
   */
  async _applyCarpetCleaning() {
    const recognition = num(this._val('4-33'));
    if (recognition !== null && recognition !== 1 && this._model.carpetOptions.includes('ignore')) {
      await this._set('dreame_carpet_cleaning', 'ignore');
      return;
    }
    const v = num(this._val('4-36'));
    if (v === null) return;
    const id = v === 6 ? 'adaptation' : CARPET_CLEAN_REVERSE[v];
    if (id && id !== 'not_set') await this._set('dreame_carpet_cleaning', id);
  }

  async _applyDndTask(value) {
    let list;
    try { list = typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return; }
    if (!Array.isArray(list)) return;
    this._dndTask = list;
    await this._set('dreame_dnd', !!(list[0] && list[0].en));
  }

  _modeOptions() {
    return {
      mopPadLifting: this._mopPadLifting(),
      selfWashBase: this._hasSelfWashBase(),
      swapOverride: this.getSetting('cleaning_mode_swap') || 'auto',
      noSwap: !!this._model.noModeSwap,
    };
  }

  /** Tasshack's mop_pad_lifting: model capability, or a self-wash base with auto-empty. */
  _mopPadLifting() {
    if (this._model.known) {
      if (this._model.mopPadLifting) return true;
      if (this._model.mopPadUnmounting && this._hasSelfWashBase() && this._probeSupports('4-45')) return true;
      const dustCollection = num(this._val('15-3'));
      return this._hasSelfWashBase() && this._model.autoEmptying && this._probeSupports('15-3') && dustCollection !== 3;
    }
    // Unknown (new) model: positive evidence from the probe only
    return this._hasSelfWashBase() && this._probeSupports('15-3') && num(this._val('15-3')) !== 3;
  }

  _hasSelfWashBase() {
    return !this._model.washlessBase && (this._props.has('4-25') || (this._probeComplete && !this._unsupportedProps.has('4-25')));
  }

  _probeSupports(k) {
    return this._probeComplete ? !this._unsupportedProps.has(k) : this._props.has(k);
  }

  async _applyAutoEmptyMode(k, v) {
    if (v === null) return;
    let id = null;
    if (k === '15-1' && this._model.intelligentAutoEmpty) id = C.invert(C.AUTO_EMPTY_V2_MAP)[v];
    else if (k === '15-1' && this._model.autoEmptyMode) id = C.invert(C.AUTO_EMPTY_V1_MAP)[v];
    else if (k === '15-2' && !this._model.autoEmptyMode && !this._model.intelligentAutoEmpty) id = C.invert(C.AUTO_EMPTY_FREQUENCY_MAP)[v];
    if (id) await this._set('dreame_auto_empty_frequency', id);
  }

  async _applyCleanWaterTank(v) {
    if (!C.CLEAN_WATER_TANK_STATUS[v]) return;
    await this._set('dreame_water_tank', C.CLEAN_WATER_TANK_STATUS[v]);
    if (v === 3) return; // checking: no triggers
    const installed = v !== 1;
    const prev = this._triggerState.tankInstalled;
    this._triggerState.tankInstalled = installed;
    if (prev !== undefined && prev !== installed) {
      this._trigger('water_tank_changed', { status: installed ? 'Placed' : 'Removed' }, { action: installed ? 'placed' : 'removed' });
    }
  }

  async _applyAutoSwitch(value) {
    let settings = {};
    try {
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      if (Array.isArray(parsed)) for (const s of parsed) settings[s.k] = s.v;
      else if (parsed && parsed.k) settings[parsed.k] = parsed.v;
      else if (parsed && typeof parsed === 'object') settings = parsed;
    } catch (e) {
      this._warnOnce('autoswitch-parse', `[AUTOSWITCH] Cannot parse ${String(value).slice(0, 80)}`);
      return;
    }
    this._autoSwitch = { ...(this._autoSwitch || {}), ...settings };
    if (settings.SuperWash !== undefined) await this._syncMopWashLevel();
    if (settings.SmartHost !== undefined && CG_REVERSE[settings.SmartHost]) await this._set('dreame_cleangenius', CG_REVERSE[settings.SmartHost]);
    if (settings.CleanRoute !== undefined && ROUTE_REVERSE[settings.CleanRoute]) await this._set('dreame_cleaning_route', ROUTE_REVERSE[settings.CleanRoute]);
    if (settings.AutoDry !== undefined) await this._set('dreame_auto_drying', !!Number(settings.AutoDry));
    if (settings.SuctionMax !== undefined) await this._set('dreame_max_suction', !!Number(settings.SuctionMax));
    if (settings.CleanType !== undefined && MOPPING_TYPE_REVERSE[settings.CleanType]) {
      await this._set('dreame_mopping_type', MOPPING_TYPE_REVERSE[settings.CleanType]);
    }
  }

  async _applyShortcuts(value) {
    if (typeof value !== 'string' || !value.trim().startsWith('[')) return;
    let list;
    try { list = JSON.parse(value); } catch (_) { return; }
    const previous = new Map(this._shortcuts.map(s => [String(s.id), s]));
    this._shortcuts = list.map((s, i) => {
      let name = `Shortcut ${s.id || i + 1}`;
      if (s.name) {
        try { name = Buffer.from(s.name, 'base64').toString('utf-8') || name; } catch (_) { name = s.name; }
      }
      // Tasshack: running when state is "0" or "1"
      const running = s.state !== undefined && (String(s.state) === '0' || String(s.state) === '1');
      return {
        id: s.id, name, index: i + 1, running,
      };
    });
    await this.setStoreValue('shortcuts', this._shortcuts).catch(this.error);
    for (const s of this._shortcuts) {
      const before = previous.get(String(s.id));
      if (before && before.running && !s.running) {
        this._logEvent(`shortcut finished: ${s.name}`);
        this._trigger('shortcut_finished', { shortcut: s.name }, { shortcut_id: String(s.id) });
      }
    }
  }

  async _applyOffPeak(value) {
    let cfg = null;
    try { cfg = typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { /* ignore */ }
    if (!cfg || typeof cfg !== 'object') return;
    this._offPeak = { enable: !!cfg.enable, startTime: cfg.startTime || '22:00', endTime: cfg.endTime || '08:00' };
    await this._set('dreame_off_peak_charging', this._offPeak.enable);
  }

  async _applyConsumable(def, field, v) {
    if (v === null || !this._consumableSupported(def)) return;
    const entry = this._consumables[def.key] || {};
    entry[field] = v;
    this._consumables[def.key] = entry;
    if (field !== 'percent') return;
    if (def.capability) await this._set(def.capability, v);
    const threshold = this.getSetting('consumable_threshold') || 10;
    const low = v <= threshold;
    const was = this._triggerState[`consumable:${def.key}`];
    this._triggerState[`consumable:${def.key}`] = low;
    if (low && was === false) {
      this._trigger('consumable_low', { consumable: def.name, percentage: v, hours_left: entry.hours ?? 0 });
    }
  }

  async _updateDockState(dockState) {
    if (!this.hasCapability('dreame_dock_cleaning_status')) return;
    const previous = this.getCapabilityValue('dreame_dock_cleaning_status');
    if (previous === dockState) return;
    await this._set('dreame_dock_cleaning_status', dockState);
    if (previous) {
      this._trigger('dock_state_changed', { state: dockState.charAt(0).toUpperCase() + dockState.slice(1) }, { state: dockState });
    }
  }

  // ── Derived state, errors, alarms and the session tracker ──

  _computeError() {
    const ch = num(this._val('3-2'));
    return S.filterError(this._val('2-2'), {
      faults: this._val('4-18'),
      ignoredWarnings: this._model.ignoredWarnings,
      legacyWarnings: this._model.legacyWarnings,
      selfWashBase: this._hasSelfWashBase(),
      charging: ch === 1 || ch === 3,
    });
  }

  _snapshot(err) {
    const state = S.normalizeState(this._val('2-1'), { oldStateEnum: this._model.oldStateEnum });
    const snap = {
      state,
      hasError: !!(err && err.isError),
      selfWashStatus: num(this._val('4-25')),
      status: num(this._val('4-1')),
      taskStatus: num(this._val('4-7')),
      taskStatusSupported: !(this._probeComplete && this._unsupportedProps.has('4-7')),
      chargingStatus: num(this._val('3-2')),
      cleanedArea: num(this._val('4-3')),
      cleaningTime: num(this._val('4-2')),
      currentRoomId: this._robotCurrentRoomId,
      activeSegments: this._activeSegments,
      completedRooms: this._completedRooms,
      allRoomIds: this.getRooms().filter(r => !r.hidden).map(r => r.id),
      mapId: this._currentMapId,
    };
    snap.homeyState = S.deriveHomeyState(snap) || this.getCapabilityValue('vacuumcleaner_state');
    snap.atDock = S.isAtDock(snap);
    snap.returning = S.isReturning(snap);
    return snap;
  }

  async _commit() {
    if (this._deleted) return;
    const err = this._computeError();
    const snap = this._snapshot(err);
    if (snap.state !== null && !S.isKnownState(snap.state)) {
      this._warnOnce(`state-${snap.state}`, `[STATE] Unknown STATE value ${snap.state} (status ${snap.status}, task ${snap.taskStatus})`);
    }

    const prevHomey = this.getCapabilityValue('vacuumcleaner_state');
    const hold = this._holdOptimisticState(snap);
    if (snap.homeyState && snap.homeyState !== prevHomey && !hold) {
      await this._set('vacuumcleaner_state', snap.homeyState);
      await this._set('onoff', snap.homeyState === 'cleaning' || snap.homeyState === 'spot_cleaning');
      this._logEvent(`state ${prevHomey} -> ${snap.homeyState} (raw ${snap.state}, status ${snap.status}, task ${snap.taskStatus})`);
    }

    const op = S.deriveOperationalState(snap);
    if (op && op !== this._operationalState) {
      const first = this._operationalState === null;
      this._operationalState = op;
      if (!first) this._trigger('operational_state_changed', { state: C.OPERATIONAL_STATE_LABELS[op] || op }, { state: op });
    }

    await this._applyErrors(err);
    await this._applyCurrentRoom(snap);
    this._dispatchSessionEvents(this._session.update(snap));
    this._adjustPolling();
  }

  /**
   * After a start command the state shows "cleaning" right away. Keep it until the robot
   * reports a state that is newer than the command (or for at most a minute), so a commit on
   * pre-command data cannot flip it back and fire "turned off" flows.
   */
  _holdOptimisticState(snap) {
    const o = this._optimisticState;
    if (!o) return false;
    const fresh = ['2-1', '4-1', '4-7'].some((k) => {
      const p = this._props.get(k);
      return p && p.t > o.at;
    });
    if (fresh || Date.now() - o.at > OPTIMISTIC_HOLD_MS) {
      this._optimisticState = null;
      return false;
    }
    return snap.homeyState !== o.value;
  }

  async _applyErrors(err) {
    this._error = err;
    await this._set('dreame_error', err.code ? err.text : 'None');

    // The first error report after a (re)start only seeds the trigger state: an error, warning,
    // stuck or bin-full state that was already active is not a new event
    if (!this._errorTriggersSeeded) {
      if (this._props.has('2-2') || this._props.has('4-18')) {
        this._errorTriggersSeeded = true;
        this._triggerState.errorCode = err.code;
        this._triggerState.stuck = err.stuck;
        this._triggerState.binFull = err.binFull;
        if (err.code) this._logEvent(`${err.isError ? 'error' : 'warning'} ${err.code} active at app start: ${err.text}`);
      }
    } else {
      const prevCode = this._triggerState.errorCode || 0;
      this._triggerState.errorCode = err.code;
      if (err.code && err.code !== prevCode) {
        if (err.isError) this._trigger('dreame_error_occurred', { error: err.text });
        // An error during a waypoint run (e.g. 61, route blocked): the robot will not arrive
        if (err.isError && this._waypointTarget) this._waypointFailed = err.code;
        else this._trigger('dreame_warning_occurred', { warning: err.text });
        this._logEvent(`${err.isError ? 'error' : 'warning'} ${err.code} (device ${err.deviceCode}): ${err.text}`);
      }
      const wasStuck = !!this._triggerState.stuck;
      this._triggerState.stuck = err.stuck;
      if (err.stuck && !wasStuck) this._trigger('robot_stuck', { error: err.text });
      if (!err.stuck && wasStuck) this._trigger('robot_stuck_resolved', {});
      const wasBinFull = !!this._triggerState.binFull;
      this._triggerState.binFull = err.binFull;
      if (err.binFull && !wasBinFull) this._trigger('dust_bin_full', {});
    }

    const alarms = S.deriveAlarms(err, {
      cleanWaterTank: this._props.has('27-1') ? num(this._val('27-1')) : undefined,
      dirtyWaterTank: this._props.has('27-2') ? num(this._val('27-2')) : undefined,
      detergentStatus: this._props.has('27-4') ? num(this._val('27-4')) : undefined,
      lowWaterWarning: this._props.has('4-41') ? num(this._val('4-41')) : undefined,
    });
    for (const [cap, value] of Object.entries(alarms)) await this._set(cap, value);

    // Low water (Tasshack: dock tank 27-1 low, or 4-41 warning on self-wash robots without
    // automatic water refilling); fires once per episode
    const lowWarning = num(this._val('4-41'));
    const low = num(this._val('27-1')) === 2
      || (this._hasSelfWashBase() && num(this._val('4-51')) !== 1 && lowWarning !== null && lowWarning >= 2 && lowWarning <= 6);
    const wasLow = this._triggerState.lowWater;
    this._triggerState.lowWater = low;
    if (low && wasLow === false) this._trigger('low_water_warning', { status: 'Low Water' });
  }

  _lowWater() {
    return !!this._triggerState.lowWater;
  }

  async _applyCurrentRoom(snap) {
    let name;
    if (snap.homeyState === 'cleaning' || snap.homeyState === 'spot_cleaning') {
      if (this._robotCurrentRoomId == null) return;
      name = this._roomName(this._robotCurrentRoomId);
    } else if (snap.atDock || snap.homeyState === 'charging') {
      name = this._chargerRoomId != null ? this._roomName(this._chargerRoomId) : '-';
    } else {
      name = '-';
    }
    await this._set('dreame_current_room', name);
  }

  _roomName(id) {
    const room = this.getRooms().find(r => r.id === Number(id));
    return room ? room.name : `Room ${id}`;
  }

  // ── Triggers ──

  _trigger(cardId, tokens = {}, state = {}) {
    try {
      this.homey.flow.getDeviceTriggerCard(cardId).trigger(this, tokens, state)
        .catch(e => this.error(`Trigger ${cardId}:`, e.message));
    } catch (e) {
      this.error(`Trigger ${cardId} unavailable:`, e.message);
    }
  }

  /** Fire a card only when its value changes (never for the first value). */
  _triggerOnChange(cardId, value, tokens) {
    const prev = this._triggerState[cardId];
    this._triggerState[cardId] = value;
    if (prev === undefined || prev === value) return;
    this._trigger(cardId, tokens);
  }

  _dispatchSessionEvents(events) {
    for (const e of events || []) {
      try {
        this._handleSessionEvent(e);
      } catch (err) {
        this.error(`[SESSION] ${e.type}:`, err.message);
      }
    }
  }

  _handleSessionEvent(e) {
    switch (e.type) {
      case 'session_started': {
        const s = e.session;
        const rooms = s.rooms.map(id => this._roomName(id)).join(', ');
        if (s.resumed) {
          // Already cleaning when the app started: the clean did not start now
          this._logEvent(`cleaning in progress at app start (${s.kind}${rooms ? `: ${rooms}` : ''})`);
          return;
        }
        this._logEvent(`cleaning started (${s.source}, ${s.kind}${rooms ? `: ${rooms}` : ''})`);
        this._trigger('cleaning_started', { rooms, mode: this._modeLabel(s.mode) });
        return;
      }
      case 'room_started':
      case 'room_finished': {
        const started = e.type === 'room_started';
        const name = this._roomName(e.roomId);
        const state = { room_id: e.roomId, map_id: e.mapId };
        this._logEvent(`room ${started ? 'started' : 'finished'}: ${name}`);
        this._trigger(started ? 'room_cleaning_started' : 'room_cleaning_finished', { room_name: name }, state);
        this._trigger(started ? 'room_cleaning_started_by_id' : 'room_cleaning_finished_by_id', { room_name: name, room_id: String(e.roomId) }, state);
        return;
      }
      case 'zone_finished': {
        const zone = e.zone || {};
        if (e.stopAfter) this._sendStopInPlace('zone');
        this._trigger('zone_cleaning_finished', {
          cleaned_area: num(this._val('4-3')) || 0, cleaning_time: num(this._val('4-2')) || 0, zone_name: zone.name || '',
        }, { zone_name: zone.name || '', zone_id: zone.id || '' });
        return;
      }
      case 'waypoint_arrived': {
        const wp = e.waypoint || {};
        // The job also ends when the robot gives up (route blocked) and heads home: only a robot
        // that is really at the point gets stopped there and fires "arrived"
        const target = this._waypointTarget;
        const failed = this._waypointFailed;
        this._waypointTarget = null;
        this._waypointFailed = false;
        const pos = this._robotWorld;
        const away = target && pos ? Math.hypot(pos.x - target.x, pos.y - target.y) : null;
        if (failed || (away !== null && away > WAYPOINT_ARRIVAL_MM)) {
          const why = failed ? `error ${failed}` : `${(away / 1000).toFixed(1)} m away`;
          this._logEvent(`waypoint ${wp.name || ''} not reached (${why})`);
          this._restoreAfterJob('waypoint not reached').catch(() => {});
          return;
        }
        const stopped = e.stopAfter ? this._sendStopInPlace('waypoint') : null;
        // Stop first, then restore the mode, suction and CleanGenius (Tasshack _restore_go_to_zone)
        this._restoreAfterJob('waypoint', { after: stopped }).catch(() => {});
        this._trigger('waypoint_arrived', { waypoint_name: wp.name || '' }, { waypoint_name: wp.name || '', waypoint_id: wp.id || '' });
        return;
      }
      case 'session_finished': {
        const s = e.session;
        const area = e.cleanedArea || 0;
        const time = e.cleaningTime || 0;
        const rooms = s.rooms.map(id => this._roomName(id)).join(', ');
        this._logEvent(`cleaning finished (${area} m², ${time} min)`);
        // Start the restore before the trigger: a flow on "cleaning finished" that starts a new
        // job waits for it (_prepareStart). A waypoint restore that is still pending (no arrival,
        // e.g. after an app restart mid-waypoint) is applied here too.
        this._restoreAfterJob('session').catch(() => {});
        this._trigger('cleaning_finished', {
          cleaned_area: area, cleaning_time: time, rooms, mode: this._modeLabel(s.mode),
        });
        this._set('dreame_last_clean_area', area).catch(() => {});
        this._set('dreame_last_clean_duration', time).catch(() => {});
        this._activeSegments = null;
        this._completedRooms = null;
        // Room names/shapes may have been edited in the Dreame app: re-read the map (GH #59)
        this._after(MAP_AFTER_CLEAN_DELAY_MS, () => this.refreshMap().catch(() => {}));
        return;
      }
      case 'returned_to_dock':
        this._trigger('returned_to_dock', {});
        return;
      default:
    }
  }

  _modeLabel(mode) {
    const m = mode || this.getCapabilityValue('dreame_cleaning_mode');
    return MODE_LABELS[m] || '';
  }

  // ════════════════════════════════════════════════════════════════════════
  // Polling
  // ════════════════════════════════════════════════════════════════════════

  _isCleaning() {
    const s = this.getCapabilityValue('vacuumcleaner_state');
    return s === 'cleaning' || s === 'spot_cleaning';
  }

  _lastMqttActivity() {
    const client = this.homey.app.getMqtt(this._did);
    return Math.max(client ? client.lastMessageAt : 0, this._mqttConnectedAt);
  }

  _getOptimalPollInterval() {
    if (!this._mqttConnected) return POLL_FAST;
    if (this._isCleaning()) return Date.now() - this._lastMqttActivity() > MQTT_STALE_CLEANING_MS ? POLL_FAST : POLL_ACTIVE;
    return POLL_IDLE;
  }

  _adjustPolling() {
    if (this._deleted) return;
    const optimal = this._getOptimalPollInterval();
    if (optimal !== this._currentPollInterval || !this._pollInterval) {
      this._currentPollInterval = optimal;
      this.stopPolling();
      this._pollInterval = this.homey.setInterval(() => this._poll(), optimal);
    }
  }

  restartPolling() {
    this.stopPolling();
    this._currentPollInterval = this._getOptimalPollInterval();
    this._pollInterval = this.homey.setInterval(() => this._poll(), this._currentPollInterval);
    this._poll({ force: true });
  }

  stopPolling() {
    if (this._pollInterval) {
      this.homey.clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
  }

  _forceRefresh() {
    this._after(3000, () => this._poll({ force: true }));
  }

  _pollProps() {
    const ok = (p) => !this._unsupportedProps.has(key(p));
    const props = [
      PROP.STATE, PROP.ERROR, PROP.BATTERY, PROP.CLEANING_TIME, PROP.CLEANED_AREA, PROP.SUCTION_LEVEL,
      PROP.WATER_VOLUME, PROP.WATER_TANK, PROP.CLEANING_MODE, PROP.SELF_WASH_BASE_STATUS, PROP.CLEANING_PROGRESS,
      PROP.CARPET_BOOST, PROP.DND, PROP.STATUS, PROP.TASK_STATUS, PROP.CHARGING_STATUS, PROP.FAULTS,
      PROP.AUTO_SWITCH_SETTINGS, PROP.CLEANGENIUS_MODE, PROP.TASK_TYPE,
      PROP.CHILD_LOCK, PROP.RESUME_CLEANING, PROP.TIGHT_MOPPING, PROP.SILENT_DRYING, PROP.CARPET_SENSITIVITY,
      PROP.CARPET_CLEANING, PROP.MOP_WASH_LEVEL, PROP.DRYING_TIME, PROP.VOLUME,
      PROP.WATER_TEMPERATURE, PROP.MOP_PRESSURE, PROP.DRYING_PROGRESS, PROP.DRAINAGE_STATUS,
      PROP.DOCK_CLEANING_STATUS, PROP.CARPET_RECOGNITION, PROP.WETNESS_LEVEL, PROP.ONBOARD_WETNESS_LEVEL,
    ].filter(ok);

    this._pollCycle = (this._pollCycle + 1) % 12;
    if (this._pollCycle === 1) {
      props.push(...[
        PROP.AUTO_EMPTY_STATUS, PROP.LOW_WATER_WARNING, PROP.SHORTCUTS, PROP.CLEAN_WATER_TANK_STATUS,
        PROP.DIRTY_WATER_TANK_STATUS, PROP.DUST_BAG_STATUS, PROP.DETERGENT_STATUS, PROP.HOT_WATER_STATUS,
        PROP.MOP_PAD_INSTALLED, PROP.DUST_COLLECTION, PROP.TOTAL_CLEANED_AREA, PROP.OFF_PEAK_CHARGING,
        PROP.AUTO_DUST_COLLECTING, PROP.AUTO_EMPTY_FREQUENCY, PROP.DND_TASK, PROP.AUTO_WATER_REFILLING,
        ...C.CONSUMABLES.filter(c => this._consumableSupported(c)).flatMap(c => [c.percent, c.hours]),
      ].filter(ok));
    }
    return props;
  }

  async _poll({ force = false } = {}) {
    if (this._deleted || this._polling) return;
    if (!force && Date.now() - this._lastCommandTime < COMMAND_DEBOUNCE_MS) return;
    const api = this.homey.app.getApi();
    if (!api || api.authFailure) return;

    this._polling = true;
    try {
      // One-time relay probe (never while cleaning: relay reads disturbed runs on X50 Ultra)
      if (!this._probeComplete && !this._isCleaning()) await this._runProbe(api);
      const props = this._pollProps();
      const requestedAt = Date.now();
      const results = await api.getPropertiesFromCloud(this._did, props);
      if (this._pollCycle === 1 && !this._loggedOnce.has('poll-coverage')) {
        // Once per start: which slow-cycle properties the cloud cache could not answer (a warning
        // only when some are missing)
        this._loggedOnce.add('poll-coverage');
        const ok = new Set((results || []).filter(r => r && r.code === 0).map(r => key(r)));
        const missing = props.map(key).filter(k => !ok.has(k));
        if (missing.length) {
          this._warn(`[POLL] Cloud cache answered ${props.length - missing.length}/${props.length} properties; no value for ${missing.join(', ')}`);
        } else {
          this.log(`[POLL] Cloud cache answered all ${props.length} properties`);
        }
      }
      this._noteCacheMisses(results);
      await this._ingest(results, 'poll', requestedAt);
      await this._watchdog(api);
      if (!this.getAvailable() && !api.authFailure) await this.setAvailable().catch(this.error);
    } catch (err) {
      this.error('Poll failed:', err.message);
      if (err instanceof DreameApi.DreameAuthError) {
        await this.setUnavailable(`${err.message} Use Repair to sign in again.`).catch(this.error);
      }
    } finally {
      this._polling = false;
      this._adjustPolling();
    }
  }

  _noteCacheMisses(results) {
    const misses = (results || []).filter(r => r && r.code !== 0 && CORE_KEYS.has(`${r.siid}-${r.piid}`));
    if (misses.length) {
      this._coreMissStreak++;
      if (this._coreMissStreak === 3) this._warn(`[POLL] Cloud cache has no value for ${misses.map(r => `${r.siid}-${r.piid}`).join(', ')}; reading from the robot`);
    } else {
      this._coreMissStreak = 0;
    }
  }

  /**
   * Freshness backstop: read the core properties from the robot (relay) when MQTT has been silent
   * for a while or the cloud cache misses them. Never while cleaning.
   */
  async _watchdog(api) {
    if (this._isCleaning() || !this._bindDomain) return;
    const now = Date.now();
    if (now - this._lastRelayRefresh < RELAY_REFRESH_MIN_MS) return;
    const silent = !this._mqttConnected || now - this._lastMqttActivity() > MQTT_SILENT_IDLE_MS;
    if (!silent && this._coreMissStreak < 3) return;
    this._lastRelayRefresh = now;
    try {
      const results = await api.getProperties(this._did, this._bindDomain, CORE_PROPS.filter(p => !this._unsupportedProps.has(key(p))));
      await this._ingest(results, 'relay', now);
    } catch (e) {
      this._warn(`[WATCHDOG] Relay read failed: ${e.message}`);
    }
  }

  /**
   * One-time relay probe. Only completes on a real answer from the robot (a property list that
   * covers the request, with STATE and battery readable), so an offline robot can no longer
   * mark everything as supported (which permanently swapped the cleaning modes).
   */
  async _runProbe(api) {
    if (!this._bindDomain) return;
    let results;
    try {
      results = await api.getProperties(this._did, this._bindDomain, PROBE_PROPS);
    } catch (e) {
      this._warnOnce('probe-fail', `[PROBE] Robot did not answer the capability probe (${e.message}); will retry`);
      return;
    }
    const byKey = new Map(results.map(r => [`${r.siid}-${r.piid}`, r]));
    const coverage = byKey.size / PROBE_PROPS.length;
    const coreOk = ['2-1', '3-1'].every(k => byKey.has(k) && byKey.get(k).code === 0);
    if (coverage < 0.8 || !coreOk) {
      this._warnOnce('probe-incomplete', `[PROBE] Incomplete answer (${byKey.size}/${PROBE_PROPS.length}, core ${coreOk}); will retry`);
      return;
    }
    const unsupported = PROBE_PROPS.map(key).filter(k => !byKey.has(k) || byKey.get(k).code !== 0);
    const mapVersionBefore = this.getMapOptions().mapVersion;
    this._unsupportedProps = new Set(unsupported);
    this._probeComplete = true;
    await this.setStoreValue('unsupportedProps', unsupported);
    await this.setStoreValue('probeComplete', true);
    await this._ingest(results, 'relay');
    await this._syncProbeCapabilities();
    this._registerCapabilityListeners();
    // A robot without lidar turned out to need map version 0: decode the cached map again
    if (this.getMapOptions().mapVersion !== mapVersionBefore) this._loadCachedMap();
    this._warn(`[PROBE] Done: ${PROBE_PROPS.length - unsupported.length}/${PROBE_PROPS.length} properties supported; mopPadLifting=${this._mopPadLifting()}, selfWash=${this._hasSelfWashBase()}, customizedCleaning=${!this._unsupportedProps.has('4-26')}, mapVersion=${this.getMapOptions().mapVersion}`);
  }

  /** Dock sensors only report while a client keeps 14-4 alive (Tasshack DOCK_STATUS models). */
  async _keepAlive() {
    if (this._isCleaning() || !this._bindDomain || this._unsupportedProps.has('14-4')) return;
    const api = this.homey.app.getApi();
    if (!api || api.authFailure) return;
    const [r] = await api.getProperties(this._did, this._bindDomain, [PROP.KEEP_ALIVE]);
    if (r && r.code === 0 && Number(r.value) === 0 && num(this._val('2-1')) !== 14) {
      await api.setProperties(this._did, this._bindDomain, [{ ...PROP.KEEP_ALIVE, value: 1 }]).catch(() => {});
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // MQTT
  // ════════════════════════════════════════════════════════════════════════

  async _connectMqtt() {
    if (this._deleted) return;
    try {
      const api = this.homey.app.getApi();
      if (!api || api.authFailure) return;
      await api.ensureSession();
      if (this._deleted) return;
      if (!api.uid) await api.login();
      if (this._deleted) return; // removed while logging in: never create a client for it

      const country = api.country || this.homey.app.getRegion();
      const model = this.getStoreValue('model') || '';
      if (!api.uid || !api.accessToken || !this._bindDomain) {
        if (!this._bindDomain) await this._fetchDeviceInfo();
        if (this._deleted) return;
        this._cancelMqttRetryTimer();
        this._mqttRetryTimer = this.homey.setTimeout(() => this._connectMqtt(), 15000);
        return;
      }

      const client = this.homey.app.getMqtt(this._did);
      if (!client) return; // released: the vacuum is being deleted
      this._removeMqttListeners(client);
      const listeners = {
        properties: (did, params) => {
          if (String(did) === this._did) this._handleMqttProperties(params);
        },
        connected: () => {
          this._mqttConnected = true;
          this._mqttConnectedAt = Date.now();
          this.log('[MQTT] Connected');
          this._stopMapRefreshTimer();
          this._adjustPolling();
          if (!this._isCleaning()) this.refreshMap().catch(() => {});
        },
        disconnected: () => {
          this._mqttConnected = false;
          this._warn('[MQTT] Disconnected');
          this._adjustPolling();
          this._startMapRefreshTimer();
        },
        auth_error: () => {
          this._mqttConnected = false;
          this._adjustPolling();
          this._handleMqttAuthError();
        },
        gave_up: () => {
          this._mqttConnected = false;
          this._warn('[MQTT] Gave up reconnecting; relying on polling, retrying in 30 min');
          this._adjustPolling();
          this._startMapRefreshTimer();
          this._scheduleMqttRestart();
        },
      };
      this._mqttListeners = { client, listeners };
      for (const [event, fn] of Object.entries(listeners)) client.on(event, fn);

      await client.connect({
        uid: api.uid,
        masterUid: this.getStoreValue('masterUid') || '',
        accessToken: api.accessToken,
        bindDomain: this._bindDomain,
        did: this._did,
        model,
        country,
        region: api.region || country,
      });
      if (this._deleted) {
        // Removed while connecting: drop the client again (onDeleted released the old one)
        this._removeMqttListeners(client);
        this.homey.app.releaseMqtt(this._did);
      }
    } catch (e) {
      if (this._deleted) return;
      this.error('[MQTT] Connect error:', e.message);
      this._startMapRefreshTimer();
      this._cancelMqttRetryTimer();
      // A refused token: the MQTT client has already scheduled its next attempt with backoff
      // (counted towards its cap, ending in gave_up), and refreshes the token through its
      // auth_error events (_handleMqttAuthError). A retry and a refresh here made an endless
      // refresh + connect loop every 30 s that kept postponing gave_up.
      if (DreameMqtt.isAuthError(e)) return;
      this._mqttRetryTimer = this.homey.setTimeout(() => this._connectMqtt(), 30000);
    }
  }

  _cancelMqttRetryTimer() {
    if (this._mqttRetryTimer) {
      this.homey.clearTimeout(this._mqttRetryTimer);
      this._mqttRetryTimer = null;
    }
  }

  _scheduleMqttRestart() {
    this._cancelMqttRestartTimer();
    this._mqttRestartTimer = this.homey.setTimeout(() => {
      this._mqttRestartTimer = null;
      this._restartMqtt();
    }, MQTT_RESTART_DELAY);
  }

  _cancelMqttRestartTimer() {
    if (this._mqttRestartTimer) {
      this.homey.clearTimeout(this._mqttRestartTimer);
      this._mqttRestartTimer = null;
    }
  }

  async _restartMqtt() {
    try {
      const api = this.homey.app.getApi();
      if (!api || api.authFailure) return;
      await api.refreshAccessToken();
      await this._fetchDeviceInfo();
      this._removeMqttListeners();
      this._stopMapRefreshTimer();
      await this._connectMqtt();
    } catch (e) {
      this.error('[MQTT] Full restart failed:', e.message);
      this._scheduleMqttRestart();
    }
  }

  _removeMqttListeners(mqttClient) {
    if (!this._mqttListeners) return;
    const { client, listeners } = this._mqttListeners;
    const target = mqttClient || client;
    if (target) for (const [event, fn] of Object.entries(listeners)) target.removeListener(event, fn);
    this._mqttListeners = null;
  }

  /**
   * The broker refused the token: refresh it, at most once per 5 minutes per device. When a
   * freshly refreshed token is refused again, nothing is forced: the MQTT client keeps its own
   * backoff (no refresh / reconnect loop).
   * @returns {boolean} true when a refresh was started (or is running)
   */
  _handleMqttAuthError() {
    if (this._refreshingToken) return true;
    if (this._authRefreshWait() > 0) {
      this._warnOnce('mqtt-auth-loop', '[MQTT] The refreshed token was refused again; leaving reconnects to the MQTT backoff');
      return false;
    }
    this._lastAuthRefreshAt = Date.now();
    this._refreshingToken = true;
    (async () => {
      try {
        const api = this.homey.app.getApi();
        if (!api || api.authFailure || this._deleted) return;
        await api.refreshAccessToken(); // the new token reaches all MQTT clients via the app
        if (this._deleted) return;
        const client = this.homey.app.getMqtt(this._did); // null once released
        if (client) client.updateToken(api.accessToken);
      } catch (e) {
        this.error('[MQTT] Token refresh failed:', e.message);
      } finally {
        this._refreshingToken = false;
      }
    })();
    return true;
  }

  /** Milliseconds until the next auth-driven token refresh is allowed (0 = now). */
  _authRefreshWait() {
    return Math.max(0, this._lastAuthRefreshAt + MQTT_AUTH_REFRESH_MIN_MS - Date.now());
  }

  _handleMqttProperties(params) {
    if (!Array.isArray(params)) return;
    const results = [];
    for (const p of params) {
      // A malformed push (null entry, no siid/piid) is skipped instead of crashing the app
      if (!p || typeof p !== 'object' || p.siid === undefined || p.siid === null
        || p.piid === undefined || p.piid === null) continue;
      const k = `${p.siid}-${p.piid}`;
      if (k === '6-1' && p.value) {
        this._handleMapFrame(p.value);
        continue;
      }
      if (k === '6-3' && p.value) {
        this._downloadMapData(String(p.value)).catch(e => this._warn(`[MAP] Download failed: ${e.message}`));
        continue;
      }
      results.push({
        siid: p.siid, piid: p.piid, value: p.value, code: 0,
      });
    }
    if (results.length) this._ingest(results, 'mqtt');
  }

  /** The cloud rejected the account credentials: stop retrying and show why. */
  onAuthFailure(err) {
    this._cancelMqttRetryTimer();
    this._cancelMqttRestartTimer();
    const client = this.homey.app.getMqtt(this._did);
    if (client) client.disconnect();
    this.setUnavailable(`${err.message} Use Repair to sign in again.`).catch(this.error);
  }

  /** New credentials or region (repair, region setting): reconnect everything. */
  onCredentialsChanged() {
    if (this._deleted) return;
    this.setSettings({ country: this.homey.app.getRegion() }).catch(() => {});
    this.setAvailable().catch(this.error);
    this._restartMqtt().catch(e => this.error('[MQTT] Restart after credentials change failed:', e.message));
    this.restartPolling();
  }

  // ════════════════════════════════════════════════════════════════════════
  // Map
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Map decoding options (also used by app.getRenderedMap). The version is Tasshack's map_version
   * (map.py:1847-1858): 0 on robots without lidar, which are the ones that report MAP_SAVING 13-1
   * (types.py lidar_navigation), else the model's version; null for an unknown model, so MapCodec
   * detects it. Version 0 must reach MapCodec as 0 (`|| undefined` turned it into "unknown").
   */
  getMapOptions() {
    const mapVersion = this._probeSupports(key(PROP.MAP_SAVING)) ? 0 : this._model.mapVersion;
    return { iv: this._model.mapIv, mapVersion };
  }

  _getLanguage() {
    try {
      return this.homey.i18n.getLanguage() || 'en';
    } catch (_) {
      return 'en';
    }
  }

  _startMapRefreshTimer() {
    if (this._mapRefreshTimer) return;
    this._mapRefreshTimer = this.homey.setInterval(() => {
      if (!this._isCleaning()) this.refreshMap().catch(() => {});
    }, MAP_REFRESH_INTERVAL);
  }

  _stopMapRefreshTimer() {
    if (this._mapRefreshTimer) {
      this.homey.clearInterval(this._mapRefreshTimer);
      this._mapRefreshTimer = null;
    }
  }

  /**
   * Ask the robot for a fresh map. The action answer carries the map's object name (6-3), so this
   * works without MQTT (Tasshack map.py _request_i_map); MQTT 6-3 pushes are handled as well.
   */
  async refreshMap({ live = false } = {}) {
    const api = this.homey.app.getApi();
    if (!api || api.authFailure || !this._bindDomain) throw new Error('Not connected to the Dreame cloud.');
    if (this._isCleaning() && !live) throw new Error('The map is refreshed automatically after cleaning.');
    if (Date.now() - this._lastMapRequest < 20000) return;
    this._lastMapRequest = Date.now();
    if (!live) this._logCommand('request map');
    let objectName = null;
    try {
      const result = await api.callAction(this._did, this._bindDomain, ACTION.REQUEST_MAP.siid, ACTION.REQUEST_MAP.aiid, [
        { piid: PROP.FRAME_INFO.piid, value: JSON.stringify({ req_type: 1, frame_type: 'I', force_type: 1 }) },
      ]);
      const out = (result && Array.isArray(result.out)) ? result.out : [];
      const obj = out.find(o => o && o.piid === PROP.OBJECT_NAME.piid && o.value);
      if (obj) objectName = String(obj.value);
    } catch (e) {
      this._warn(`[MAP] Map request failed: ${e.message}`);
    }
    if (!objectName) {
      // Fall back to the object name in the cloud cache (Tasshack map.py) or the last known one
      try {
        const [r] = await api.getPropertiesFromCloud(this._did, [PROP.OBJECT_NAME]);
        if (r && r.code === 0 && r.value) objectName = objectNameFromValue(r.value);
      } catch (_) { /* ignore */ }
    }
    if (!objectName) objectName = this.getStoreValue('mapObjectName');
    if (objectName) await this._downloadMapData(objectName);
    if (this.isMultiFloor()) {
      const list = await api.getProperties(this._did, this._bindDomain, [PROP.MAP_LIST]).catch(() => []);
      await this._ingest(list, 'relay');
    }
  }

  /** Download, decode and cache the map behind an object name ("path[,key]"). */
  async _downloadMapData(objectName) {
    const [filePath, mapKey] = String(objectName).split(',');
    const api = this._getApi();
    const model = this.getStoreValue('model') || '';
    const buffer = await api.getMapData(this._did, filePath, model, this.getStoreValue('masterUid') || undefined);
    const raw = buffer.toString('utf8').trim();
    const full = mapKey ? `${raw},${mapKey}` : raw;
    const previous = { mapId: this._currentMapId, raw: this.getStoreValue('mapRawBase64') };
    if (!this._processMap(full, { source: 'download' })) {
      this._warnOnce(`map-decode-${model}`, `[MAP] Could not decode the map of ${model} (key: ${mapKey ? 'yes' : 'no'}, iv: ${this._model.mapIv ? 'model' : 'none'})`);
      return;
    }
    await this.setStoreValue('mapObjectName', objectName).catch(this.error);
    await this.setStoreValue('mapRawBase64', full).catch(this.error);
    if (this.isMultiFloor() && this._mapCache && this._mapCache.mapId != null) {
      await this._updateFloorFromMap(this._mapCache.mapId, objectName, previous);
    }
  }

  _loadCachedMap() {
    const raw = this.getStoreValue('mapRawBase64');
    if (raw) this._processMap(raw, { source: 'cache' });
  }

  /** Decode once: rooms, saved map for live-room lookups, charger room, active segments. */
  _processMap(full, { source }) {
    let decoded;
    try {
      decoded = MapCodec.decode(full, this.getMapOptions());
    } catch (e) {
      decoded = null;
    }
    if (!decoded) return false;
    const saved = MapCodec.decodeSaved(decoded, this.getMapOptions());
    const base = saved || decoded;
    const lang = this._getLanguage();
    let rooms = MapCodec.extractRooms(base, { lang });
    if (!rooms.length && saved) rooms = MapCodec.extractRooms(decoded, { lang });
    // Floor = saved map id, like Tasshack: saveMapId on version-3 maps (map.py:5023), otherwise
    // the id of the embedded saved map (rism, map.py:4784). The live frame's own header id
    // changes between uploads and must never be used as a floor id (it created phantom floors).
    let mapId = null;
    if (decoded.version === 3 && decoded.json && decoded.json.saveMapId != null) mapId = Number(decoded.json.saveMapId);
    else if (saved) mapId = MapCodec.extractMapId(saved);
    if (!Number.isFinite(mapId)) mapId = null;
    const frameMapId = MapCodec.extractMapId(decoded);
    this._mapCache = { decoded, base, mapId };
    if (rooms.length) {
      this._rooms = rooms;
      this.setStoreValue('rooms', rooms).catch(this.error);
    }
    const charger = decoded.charger || base.charger;
    this._chargerRoomId = charger ? MapCodec.segmentAtWorld(base, charger.x, charger.y, { radius: 10 }) : null;
    // A stored map (app start, floor switch) only has the last job's segments
    if (source === 'download') this._noteActiveSegments(decoded);
    // Without live frames, a downloaded map's header is the newest robot position (GitHub #63)
    if (source === 'download' && decoded.robot && Date.now() - (this._lastLiveFrameAt || 0) >= LIVE_FRAME_STALE_MS) {
      this._robotWorld = { x: decoded.robot.x, y: decoded.robot.y };
      const room = MapCodec.segmentAtWorld(base, decoded.robot.x, decoded.robot.y);
      if (room != null) this._robotCurrentRoomId = room;
      this._enqueue(() => this._commit());
    }
    if (source === 'download') this.log(`[MAP] Map decoded: ${base.width}x${base.height}, ${rooms.length} rooms, saved map ${mapId ?? '-'} (frame ${frameMapId ?? '-'})`);
    return true;
  }

  /**
   * Job rooms from the map's active segments ("sa"), only while a segment job runs: map data
   * always carries the last active segments (Tasshack device.py:3242-3247).
   */
  _noteActiveSegments(map) {
    if (!this._segmentCleaning()) {
      this._activeSegments = null;
      return;
    }
    const active = MapCodec.activeSegments(map);
    if (active && active.length) this._activeSegments = active;
  }

  /** A segment (room) job runs (Tasshack segment_cleaning: task 3/8/13/17, device.py:9283-9294). */
  _segmentCleaning() {
    const task = num(this._val('4-7'));
    if (task !== null) return C.SEGMENT_TASKS.has(task);
    return num(this._val('4-1')) === C.STATUS.SEGMENT_CLEANING;
  }

  /** Live P/I frames from MQTT 6-1: robot position, current room, job rooms and progress. */
  _handleMapFrame(value) {
    let frame;
    try {
      frame = MapCodec.decode(String(value), this.getMapOptions());
    } catch (_) {
      frame = null;
    }
    if (!frame) {
      this._warnOnce('live-frame-decode', '[MAP] A live map frame (6-1) could not be decoded');
      return;
    }
    this._lastLiveFrameAt = Date.now();
    if (!this._liveFramesSeen) {
      this._liveFramesSeen = true;
      this.log('[MAP] Live map frames (6-1) arrive: robot position and current room are live');
    }
    if (frame.robot) {
      this._robotWorld = { x: frame.robot.x, y: frame.robot.y };
      const base = this._mapCache ? this._mapCache.base : null;
      const room = base ? MapCodec.segmentAtWorld(base, frame.robot.x, frame.robot.y) : null;
      if (room != null) this._robotCurrentRoomId = room;
    }
    this._noteActiveSegments(frame);
    const progress = MapCodec.progress(frame);
    if (progress && progress.completed && progress.completed.length) this._completedRooms = progress.completed;
    this._enqueue(() => this._commit());
  }

  /**
   * Robots that push no live map frames (6-1) over MQTT (seen on an L20 Ultra, GitHub #63) would
   * never get a robot position or current room. While cleaning without live frames, request a
   * fresh map once a minute, like Tasshack's map polling; _processMap takes the position from it.
   */
  _maybeLiveMapRefresh() {
    if (!this._isCleaning()) return;
    const now = Date.now();
    if (now - (this._lastLiveFrameAt || 0) < LIVE_FRAME_STALE_MS) return;
    if (now - (this._lastLiveMapRefresh || 0) < LIVE_MAP_REFRESH_MS) return;
    this._lastLiveMapRefresh = now;
    if (!this._liveRefreshLogged) {
      this._liveRefreshLogged = true;
      this.log('[MAP] No live map frames while cleaning: refreshing the map every minute for the robot position');
    }
    this.refreshMap({ live: true }).catch(e => this._warnOnce('live-map-refresh', `[MAP] Live map refresh failed: ${e.message}`));
  }

  /** Map colours of the active floor's rooms in the light and dark palettes (cached per map). */
  getRoomColors() {
    const cache = this._mapCache;
    if (!cache || !cache.decoded) return { light: {}, dark: {} };
    if (this._roomColorCache && this._roomColorCache.map === cache) return this._roomColorCache.value;
    const rooms = this.getRooms();
    const value = {
      light: MapRenderer.roomColors(cache.decoded, { rooms, palette: 'dreame_light' }),
      dark: MapRenderer.roomColors(cache.decoded, { rooms, palette: 'dreame_dark' }),
    };
    this._roomColorCache = { map: cache, value };
    return value;
  }
  /**
   * The active floor's map rendered for the views. Rendering (RGBA plus base64) is the app's
   * largest allocation, and the picture only changes with the map or the room names, so the
   * device keeps one render per map and palette instead of rendering per request.
   * @param {string} palette
   */
  getRenderedMap(palette) {
    const cache = this._mapCache;
    if (!cache || !cache.decoded) return null;
    const rooms = this.getRooms();
    const roomsKey = rooms.map(r => `${r.id}:${r.name}:${r.hidden ? 1 : 0}`).join('|');
    let entry = this._renderCache;
    if (!entry || entry.map !== cache || entry.roomsKey !== roomsKey) {
      entry = { map: cache, roomsKey, byPalette: new Map() };
      this._renderCache = entry;
    }
    if (!entry.byPalette.has(palette)) entry.byPalette.set(palette, MapRenderer.render(cache.decoded, { rooms, palette }));
    return entry.byPalette.get(palette);
  }


  /**
   * Robot position in the rendered map's pixel coordinates (the renderer flips Y).
   * Docked: the charger position.
   */
  getRobotPosition() {
    const cache = this._mapCache;
    if (!cache) return null;
    const state = this.getCapabilityValue('vacuumcleaner_state');
    const docked = state === 'charging' || state === 'docked';
    const pos = docked ? (cache.decoded.charger || cache.base.charger) : this._robotWorld;
    if (!pos) return null;
    const p = MapRenderer.worldToImage(cache.decoded, pos.x, pos.y); // same frame as the rendered map
    if (!p) return null;
    const roomId = docked ? this._chargerRoomId : this._robotCurrentRoomId;
    return {
      x: p.x, y: p.y, roomId, roomName: roomId != null ? this._roomName(roomId) : null,
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  // Commands: start / pause / resume / stop / dock / spot / locate
  // ════════════════════════════════════════════════════════════════════════

  _getApi() {
    const api = this.homey.app.getApi();
    if (!api) throw new Error('Not logged in. Please repair the device.');
    if (api.authFailure) throw new Error(`${api.authFailure.message} Use Repair to sign in again.`);
    return api;
  }

  async _action(action, inParams = [], label = '') {
    const api = this._getApi();
    this._lastCommandTime = Date.now();
    this._logCommand(`${label || `action ${action.siid}-${action.aiid}`}${inParams.length ? ` ${JSON.stringify(inParams)}` : ''}`);
    const result = await api.callAction(this._did, this._bindDomain, action.siid, action.aiid, inParams);
    this._forceRefresh();
    return result;
  }

  async _setProp(prop, value, label = '') {
    const api = this._getApi();
    this._lastCommandTime = Date.now();
    this._logCommand(`set ${label || key(prop)} = ${typeof value === 'string' ? value.slice(0, 120) : value}`);
    await api.setProperties(this._did, this._bindDomain, [{ siid: prop.siid, piid: prop.piid, value }]);
    const now = Date.now();
    this._props.set(key(prop), {
      value, ts: now, t: now, source: 'write',
    });
  }

  async _onVacuumState(value) {
    switch (value) {
      case 'cleaning': return this.startCleaning({ source: 'state' });
      case 'spot_cleaning': return this.startSpotCleaning();
      case 'stopped': return this.pauseCleaning();
      case 'docked':
      case 'charging': return this.returnToDock();
      default: return undefined;
    }
  }

  /** Paused-job flags used by start / resume: Tasshack's predicates (see S.jobFlags). */
  _pausedJob() {
    return S.jobFlags({
      state: S.normalizeState(this._val('2-1'), { oldStateEnum: this._model.oldStateEnum }),
      status: num(this._val('4-1')),
      taskStatus: num(this._val('4-7')),
      selfWashStatus: num(this._val('4-25')),
      autoEmptyStatus: num(this._val('15-5')),
      chargingStatus: num(this._val('3-2')),
      battery: num(this._val('3-1')),
      hasError: this.hasError(),
      selfWashBase: this._hasSelfWashBase(),
    });
  }

  /** Firmware build from the stored version "x.y.z_build" (Tasshack info.version), null if unknown. */
  _firmwareBuild() {
    const version = this.getStoreValue('firmwareVersion');
    const build = version ? Models.firmwareBuild(version) : null;
    return build && build > 1 ? build : null; // 1 is the "unknown" default
  }

  /** Tasshack refuses to start at or below 15 % (10 % on extended-endurance models). */
  _assertBattery() {
    const battery = this.getCapabilityValue('measure_battery');
    const min = this._model.extendedEndurance ? 10 : 15;
    if (typeof battery === 'number' && battery <= min && this.getCapabilityValue('vacuumcleaner_state') !== 'charging') {
      throw new Error(`The battery is too low to start (${battery}%). Let the vacuum charge first.`);
    }
  }

  /**
   * Start a clean, or resume a paused job (never resets a paused job's settings). Same branches
   * as Tasshack start() (device.py:4478-4505): fast mapping paused -> START_CUSTOM 21; washing or
   * return-to-wash paused -> start_washing; return to dock / auto-empty paused -> return_to_base.
   */
  async startCleaning({ source = 'flow' } = {}) {
    const p = this._pausedJob();
    await this._prepareStart({ resuming: p.resumable });
    if (p.fastMappingPaused) {
      return this._action(ACTION.START_CUSTOM, [{ piid: 1, value: C.STATUS.FAST_MAPPING }], 'resume fast mapping');
    }
    if (p.washingPaused || p.returningToWashPaused) return this._resumeWashing(p);
    if (p.returningPaused || p.returningToEmptyPaused) return this._returnToBase('resume return to dock', p);
    if (!p.paused) this._assertBattery();
    const result = await this._action(ACTION.START, [], p.paused ? 'resume' : `start (${source})`);
    this._setOptimisticCleaning();
    await this._set('vacuumcleaner_state', 'cleaning');
    await this._set('onoff', true);
    return result;
  }

  /** Resume a paused job. Never starts a new clean when nothing is paused. */
  async resumeCleaning() {
    if (!this._pausedJob().resumable) throw new Error('Nothing to resume: the vacuum is not paused.');
    return this.startCleaning({ source: 'resume' });
  }

  /**
   * Tasshack start_washing (device.py:5413-5467): "2,1" (wash) for a paused return to wash and
   * for washing paused in the middle of a job (task 31-33); "1,1" (resume washing) for washing
   * paused otherwise, or START on firmware up to build 1037.
   */
  _resumeWashing(p) {
    if (p.returningToWashPaused || p.midJobWashPaused) return this._station(C.STATION_OP.WASH, 'resume washing (wash)');
    const build = this._firmwareBuild();
    if (build !== null && build <= 1037) return this._action(ACTION.START, [], 'resume washing');
    return this._station(C.STATION_OP.RESUME_WASH, 'resume washing');
  }

  /** Tasshack return_to_base (device.py:4717-4728): "8,1" resumes a paused return to auto-empty. */
  _returnToBase(label, p = this._pausedJob()) {
    const build = this._firmwareBuild();
    if (p.returningToEmptyPaused && build !== null && build > 1037) return this._station(C.STATION_OP.RESUME_RETURN_TO_EMPTY, label);
    return this._action(ACTION.CHARGE, [], label);
  }

  /** The state shows "cleaning" until the robot reports (see _holdOptimisticState). */
  _setOptimisticCleaning() {
    this._optimisticState = { value: 'cleaning', at: Date.now() };
  }

  async pauseCleaning() {
    this._optimisticState = null;
    // While the dock washes the mops (and the robot is not out cleaning), pause the wash
    if (num(this._val('4-25')) === 1 && !this._isCleaning()) return this._station(C.STATION_OP.PAUSE_WASH, 'pause washing');
    await this._action(ACTION.PAUSE, [], 'pause');
    await this._set('onoff', false);
    return undefined;
  }

  /** Stop the task (Tasshack device.py stop: drying -> stop drying, washboard cleaning -> charge). */
  async stopCleaning() {
    this._optimisticState = null;
    if (num(this._val('4-25')) === 2 && !this._isCleaning()) return this.stopDrying();
    if (num(this._val('27-27')) === 1) return this._action(ACTION.CHARGE, [], 'stop washboard cleaning');
    await this._action(ACTION.STOP, [], 'stop');
    await this._set('onoff', false);
    return undefined;
  }

  async returnToDock() {
    this._optimisticState = null;
    await this._returnToBase('return to dock');
    await this._set('onoff', false);
  }

  /** Spot clean (~1.5 m²) around the robot's current position. */
  async startSpotCleaning() {
    const cache = this._mapCache;
    const pos = this._robotWorld || (cache && (cache.decoded.charger || cache.base.charger));
    if (!pos) throw new Error('The robot position is not known yet (the live map is needed for spot cleaning).');
    this._assertBattery();
    await this._prepareStart();
    // Suction and water travel in the job itself; CleanGenius is not touched
    const suction = C.SUCTION_MAP[this.getCapabilityValue('dreame_suction_level')] ?? 1;
    const water = C.WATER_VOLUME_MAP[this.getCapabilityValue('dreame_water_volume')] ?? 2;
    const params = JSON.stringify({ points: [[Math.round(pos.x), Math.round(pos.y), 1, suction, water]] });
    const armed = this._session.arm({ kind: 'spot' });
    try {
      await this._action(ACTION.START_CUSTOM, [
        { piid: 1, value: C.CUSTOM_TASK.SPOT },
        { piid: C.CLEANING_PROPERTIES_PIID, value: params },
      ], 'spot clean');
    } catch (e) {
      this._session.disarm(armed);
      throw e;
    }
  }

  async locate() {
    await this._action(ACTION.LOCATE, [], 'locate');
  }

  isStuck() {
    return !!(this._error && this._error.stuck);
  }

  /** A real error is active (warnings such as "clean the mop pad" do not count). */
  hasError() {
    return !!(this._error && this._error.isError);
  }

  getOperationalState() {
    return this._operationalState || 'idle';
  }

  // ════════════════════════════════════════════════════════════════════════
  // CleanGenius
  // ════════════════════════════════════════════════════════════════════════

  async _setAutoSwitchProperty(k, value) {
    await this._setProp(PROP.AUTO_SWITCH_SETTINGS, JSON.stringify({ k, v: value }), `auto-switch ${k}`);
    this._autoSwitch = { ...(this._autoSwitch || {}), [k]: value };
  }

  _cleanGeniusLevel() {
    if (!this.hasCapability('dreame_cleangenius')) return null;
    return this.getCapabilityValue('dreame_cleangenius');
  }

  /**
   * Explicit suction/water/mode for a job: switch CleanGenius off for this job and restore it
   * when the job finishes (like Tasshack).
   * @returns {Promise<boolean>} true when this call switched it off (undo it if the start fails)
   */
  async _suspendCleanGenius() {
    const level = this._cleanGeniusLevel();
    if (!level || level === 'off') return false;
    this._cgRestore = level;
    await this.setStoreValue('cgRestore', level).catch(() => {});
    try {
      await this._setAutoSwitchProperty('SmartHost', 0);
    } catch (e) {
      await this._forgetCleanGeniusRestore(); // not switched off: nothing to restore
      throw e;
    }
    await this._set('dreame_cleangenius', 'off');
    return true;
  }

  /** Switch CleanGenius back on; the restore info is only dropped once the write succeeded. */
  async _restoreCleanGenius() {
    const level = this._cgRestore;
    if (!level) return;
    if (C.CLEANGENIUS_MAP[level] === undefined) {
      await this._forgetCleanGeniusRestore();
      return;
    }
    await this._setAutoSwitchProperty('SmartHost', C.CLEANGENIUS_MAP[level]);
    if (this._cgRestore === level) await this._forgetCleanGeniusRestore();
    await this._set('dreame_cleangenius', level);
  }

  /**
   * Restore what a job changed for itself: a waypoint's mode and suction, then CleanGenius.
   * Serialised in `_restoring`, which start paths wait for (a flow on "cleaning finished" must
   * not start its job while the restore is still writing). A failed restore keeps its info and
   * is retried once a minute later, unless a job runs by then (its end restores instead).
   * @param {string} reason for the log
   * @param {{after?:Promise|null, cleanGenius?:boolean}} [opts] after: wait for it first (stop)
   */
  _restoreAfterJob(reason, { after = null, cleanGenius = true } = {}) {
    const run = async () => {
      if (after) await after.catch(() => {});
      await this._restoreWaypointSettings();
      if (cleanGenius) await this._restoreCleanGenius();
    };
    const done = this._restoring.then(run);
    this._restoring = done.catch((err) => {
      this.error(`Restore after ${reason}:`, err.message);
      if (reason !== 'retry') this._scheduleRestoreRetry();
    });
    return done;
  }

  _scheduleRestoreRetry() {
    if (this._restoreRetryTimer) return;
    this._restoreRetryTimer = this._after(RESTORE_RETRY_MS, () => {
      this._restoreRetryTimer = null;
      if (this._session.session || this._isCleaning()) return;
      if (!this._cgRestore && !this.getStoreValue('waypointRestore')) return;
      this._restoreAfterJob('retry').catch(() => {});
    });
  }

  /**
   * Before a start: wait for an in-flight restore, then apply a waypoint restore that is still
   * pending, like Tasshack before a new job (start / start_custom call _restore_go_to_zone,
   * device.py:4503-4504, 4598-4599). Not when resuming: the paused job may be that waypoint.
   */
  async _prepareStart({ resuming = false } = {}) {
    await this._restoring;
    if (!resuming && this.getStoreValue('waypointRestore')) {
      await this._restoreAfterJob('new job', { cleanGenius: false }).catch(() => {});
    }
  }

  async _forgetCleanGeniusRestore() {
    this._cgRestore = null;
    await this.setStoreValue('cgRestore', null).catch(() => {});
  }

  async setCleanGenius(level) {
    const v = C.CLEANGENIUS_MAP[level];
    if (v === undefined) throw new Error(`Invalid CleanGenius level: ${level}`);
    await this._forgetCleanGeniusRestore();
    await this._setAutoSwitchProperty('SmartHost', v);
    await this._set('dreame_cleangenius', level);
  }

  async setCleanGeniusMode(method) {
    const v = C.CLEANGENIUS_MODE_MAP[method];
    if (v === undefined) throw new Error(`Invalid CleanGenius mode: ${method}`);
    // The method only takes effect while CleanGenius is on (forum #77/#91)
    if (this._cleanGeniusLevel() === 'off') await this.setCleanGenius('routine');
    await this._setProp(PROP.CLEANGENIUS_MODE, v, 'CleanGenius mode');
  }

  // ════════════════════════════════════════════════════════════════════════
  // Cleaning settings
  // ════════════════════════════════════════════════════════════════════════

  async setSuctionLevel(level) {
    const v = C.SUCTION_MAP[level];
    if (v === undefined) throw new Error(`Invalid suction level: ${level}`);
    await this._suspendCleanGenius();
    await this._forgetCleanGeniusRestore(); // a manual setting change is permanent
    await this._setProp(PROP.SUCTION_LEVEL, v, 'suction');
    await this._set('dreame_suction_level', level);
  }

  async setWaterVolume(volume) {
    const v = C.WATER_VOLUME_MAP[volume];
    if (v === undefined) throw new Error(`Invalid water volume: ${volume}`);
    await this._suspendCleanGenius();
    await this._forgetCleanGeniusRestore();
    await this._writeWater(volume);
    await this._set('dreame_water_volume', volume);
  }

  /**
   * Tasshack custom_mopping_route (types.py:3401, 3420: (MOPPING_SETTINGS or MOPPING_TYPE) and not
   * CLEANING_ROUTE) with the custom mopping mode off (auto-switch MopEffectSwitch = 0; an unknown
   * value counts as on, like Tasshack's custom_mopping_mode, device.py:9701-9706).
   */
  _customMoppingRoute() {
    const m = this._model;
    if (!(m.moppingSettings || m.moppingType) || m.cleaningRoute) return false;
    const sw = this._autoSwitch ? this._autoSwitch.MopEffectSwitch : undefined;
    return sw !== undefined && sw !== null && Number(sw) === 0;
  }

  /** Write water / mop humidity to the right property for this robot (see _waterSource). */
  async _writeWater(volume) {
    const source = this._waterSource();
    if (source === '28-1' || source === '4-105') {
      const prop = source === '28-1' ? PROP.WETNESS_LEVEL : PROP.ONBOARD_WETNESS_LEVEL;
      if (this._customMoppingRoute()) {
        // The level also lives in auto-switch MopEffectState; wetness is 100 / 200 / 400 here
        // (Tasshack _update_water_level, device.py:2222-2233)
        await this._setAutoSwitchProperty('MopEffectState', C.WATER_VOLUME_MAP[volume]);
        return this._setProp(prop, C.WETNESS_ROUTE_WRITE[volume], `mop humidity ${volume}`);
      }
      return this._setProp(prop, C.WETNESS_WRITE[volume], `mop humidity ${volume}`);
    }
    if (source === '4-23') {
      const level = C.WATER_VOLUME_MAP[volume];
      const base = this._groupedModeRaw !== undefined
        ? this._groupedModeRaw
        : S.encodeCleaningMode(this._currentCleaningMode() || 'sweeping_and_mopping', this._modeOptions());
      const value = ((level & 0xFF) << 16) | (base & 0xFFFF);
      await this._setProp(PROP.CLEANING_MODE, value, `mop humidity ${volume}`);
      this._groupedModeRaw = value;
      return undefined;
    }
    return this._setProp(PROP.WATER_VOLUME, C.WATER_VOLUME_MAP[volume], 'water volume');
  }

  /** Vacuum-then-mop exists on this robot (the model data says so; unknown models: yes). */
  _moppingAfterSweepingSupported() {
    return this._model.moppingAfterSweeping !== false;
  }

  _checkCleaningMode(mode) {
    if (C.CLEANING_MODE_MAP[mode] === undefined) throw new Error(`Invalid cleaning mode: ${mode}`);
    if (mode === 'mopping_after_sweeping' && !this._moppingAfterSweepingSupported()) {
      throw new Error('Vacuum, then mop is not available on your vacuum.');
    }
  }

  async setCleaningMode(mode, { temporary = false } = {}) {
    this._checkCleaningMode(mode);
    await this._suspendCleanGenius();
    if (!temporary) await this._forgetCleanGeniusRestore();
    await this._writeCleaningMode(mode);
  }

  /** Write the cleaning mode, keeping the wash-frequency and water bytes of a grouped 4-23. */
  async _writeCleaningMode(mode) {
    let wire = S.encodeCleaningMode(mode, this._modeOptions());
    if (this._groupedModeRaw !== undefined) {
      wire = (this._groupedModeRaw & ~0xFF) | (wire & 0xFF); // keep wash frequency + water level bytes
    }
    await this._setProp(PROP.CLEANING_MODE, wire, `cleaning mode ${mode}`);
    if (this._groupedModeRaw !== undefined) this._groupedModeRaw = wire;
    await this._set('dreame_cleaning_mode', mode);
  }

  async setCleaningRoute(route) {
    const v = C.CLEANING_ROUTE_MAP[route];
    if (v === undefined) throw new Error(`Invalid cleaning route: ${route}`);
    const mode = this._currentCleaningMode();
    if ((route === 'deep' || route === 'intensive') && this._model.cleaningRoute
      && mode && mode !== 'mopping' && mode !== 'mopping_after_sweeping') {
      throw new Error('The Deep and Intensive routes are only available in Mopping or Vacuum, then mop mode.');
    }
    await this._setAutoSwitchProperty('CleanRoute', v);
    await this._set('dreame_cleaning_route', route);
  }

  async setMopWashFrequency(frequency) {
    const freq = C.MOP_WASH_FREQ_MAP[frequency];
    if (freq === undefined) throw new Error(`Invalid mop wash frequency: ${frequency}`);
    const range = this._model.selfCleanArea;
    if (freq > 0 && this._model.known && (freq < range.min || freq > range.max)) {
      throw new Error(`Your vacuum supports washing the mop every ${range.min} to ${range.max} m².`);
    }
    let modeByte;
    let water;
    if (this._groupedModeRaw !== undefined) {
      modeByte = this._groupedModeRaw & 0xFF;
      water = (this._groupedModeRaw >> 16) & 0xFF;
    } else {
      modeByte = S.encodeCleaningMode(this._currentCleaningMode() || 'sweeping_and_mopping', this._modeOptions());
      water = C.WATER_VOLUME_MAP[this.getCapabilityValue('dreame_water_volume')] ?? 2;
    }
    const value = ((water & 0xFF) << 16) | ((freq & 0xFF) << 8) | (modeByte & 0xFF);
    await this._setProp(PROP.CLEANING_MODE, value, `mop wash frequency ${frequency}`);
    this._groupedModeRaw = value;
    await this._set('dreame_mop_wash_frequency', frequency);
  }

  async _setEnum(prop, map, value, cap, label) {
    const v = map[value];
    if (v === undefined) throw new Error(`Invalid ${label}: ${value}`);
    await this._setProp(prop, v, label);
    await this._set(cap, value);
  }

  setCarpetSensitivity(v) {
    return this._setEnum(PROP.CARPET_SENSITIVITY, C.CARPET_SENSITIVITY_MAP, v, 'dreame_carpet_sensitivity', 'carpet sensitivity');
  }

  /** Carpet cleaning (Tasshack device.py:6273-6315): "ignore" turns carpet recognition off. */
  async setCarpetCleaning(v) {
    if (C.CARPET_CLEANING_MAP[v] === undefined || v === 'not_set') throw new Error('Choose a carpet cleaning mode.');
    if (this._model.known && !this._model.carpetOptions.includes(v)) throw new Error('This carpet option is not available on your vacuum.');
    const recognitionSupported = this._probeSupports('4-33');
    const recognition = num(this._val('4-33'));
    if (v === 'ignore') {
      if (!recognitionSupported) throw new Error('This carpet option is not available on your vacuum.');
      // Off is 3 while carpet boost is on: "off, boost remembered", boost itself goes off
      // (Tasshack set_carpet_recognition, device.py:6304-6316)
      const boost = num(this._val('4-12')) === 1;
      const off = boost ? 3 : 0;
      if (recognition !== off) {
        await this._setProp(PROP.CARPET_RECOGNITION, off, 'carpet recognition off');
        if (boost) {
          await this._setProp(PROP.CARPET_BOOST, 0, 'carpet boost (remembered)');
          await this._set('dreame_carpet_boost', false);
        }
      }
    } else {
      // Recognition is only on at 1 (device.py:9463-9467); leaving 3 brings carpet boost back
      // (set_carpet_cleaning, device.py:6291-6294)
      if (recognitionSupported && recognition !== 1) {
        await this._setProp(PROP.CARPET_RECOGNITION, 1, 'carpet recognition on');
        if (recognition === 3) {
          await this._setProp(PROP.CARPET_BOOST, 1, 'carpet boost');
          await this._set('dreame_carpet_boost', true);
        }
      }
      await this._setProp(PROP.CARPET_CLEANING, C.CARPET_CLEANING_MAP[v], 'carpet cleaning');
      if (v === 'remove_mop' && this._model.mopPadUnmounting && this._probeSupports('4-45')) {
        await this._setProp(PROP.AUTO_MOUNT_MOP, 1, 'auto mount mop').catch(() => {});
      }
    }
    await this._set('dreame_carpet_cleaning', v);
  }

  /** Mopping type is the auto-switch key CleanType (daily 0 / accurate 1 / deep 2). */
  async setMoppingType(v) {
    if (C.MOPPING_TYPE_MAP[v] === undefined) throw new Error(`Invalid mopping type: ${v}`);
    await this._setAutoSwitchProperty('CleanType', C.MOPPING_TYPE_MAP[v]);
    await this._set('dreame_mopping_type', v);
  }

  /** Mop wash level; on smart-mop-washing models this also turns smart washing off (28-22 = 0). */
  /**
   * Ultra mop washing (Tasshack washing mode ULTRA_WASHING): models with ULTRA_CLEAN_MODE and
   * SMART_MOP_WASHING, only with automatic water refilling (a plumbed-in dock, 4-51 = 1).
   */
  _ultraWashAvailable() {
    return !!(this._model.ultraCleanMode && this._model.smartMopWashing && num(this._val('4-51')) === 1);
  }

  /** The wash level shown: Ultra while SuperWash is on (Tasshack washing_mode), else 4-46. */
  async _syncMopWashLevel() {
    // Every change of the values behind the wash level in the log (forum #147: Ultra vanished
    // from the Dreame app after choosing it in Homey)
    const sw = this._autoSwitch ? this._autoSwitch.SuperWash : undefined;
    const wash = `4-46=${this._val('4-46')}, SuperWash=${sw}, smart 28-22=${this._val('28-22')}, refill 4-51=${this._val('4-51')}`;
    if (wash !== this._lastWashLog) {
      this._lastWashLog = wash;
      this.log(`[WASH] ${wash}, Ultra ${this._ultraWashAvailable() ? 'available' : 'not available'}`);
    }
    if (this._ultraWashAvailable() && this._autoSwitch && Number(this._autoSwitch.SuperWash) === 1) {
      await this._set('dreame_mop_wash_level', 'ultra');
      return;
    }
    const level = WASH_LEVEL_REVERSE[num(this._val('4-46'))];
    if (level) await this._set('dreame_mop_wash_level', level);
  }

  async setMopWashLevel(v) {
    if (v === 'ultra') {
      if (!this._ultraWashAvailable()) {
        throw new Error('Ultra mop washing needs a dock with automatic water refilling (plumbed in) on a model that supports it.');
      }
      // Tasshack set_washing_mode(ULTRA_WASHING): SuperWash on, smart mop washing off
      await this._setAutoSwitchProperty('SuperWash', 1);
      if (this._probeSupports('28-22')) await this._setProp(PROP.SMART_MOP_WASHING, 0, 'smart mop washing off').catch(() => {});
      await this._set('dreame_mop_wash_level', 'ultra');
      return;
    }
    if (this._model.ultraCleanMode && this._autoSwitch && Number(this._autoSwitch.SuperWash) === 1) {
      await this._setAutoSwitchProperty('SuperWash', 0);
    }
    await this._setEnum(PROP.MOP_WASH_LEVEL, C.MOP_WASH_LEVEL_MAP, v, 'dreame_mop_wash_level', 'mop wash level');
    if (this._model.smartMopWashing && this._probeSupports('28-22')) {
      await this._setProp(PROP.SMART_MOP_WASHING, 0, 'smart mop washing off').catch(() => {});
    }
  }

  setWaterTemperature(v) {
    if (v === 'max' && this._model.known && !this._model.hotWaterWashing) {
      throw new Error('The Max water temperature is not available on your vacuum.');
    }
    return this._setEnum(PROP.WATER_TEMPERATURE, C.WATER_TEMP_MAP, v, 'dreame_water_temperature', 'water temperature');
  }

  /** DND on/off: 5-1, or the first DND task in 5-4 on robots that have DND tasks. */
  async setDnd(on) {
    if (this._probeSupports('5-4') && Array.isArray(this._dndTask) && this._dndTask.length) {
      const list = this._dndTask.map((t, i) => (i === 0 ? { ...t, en: !!on } : t));
      await this._setProp(PROP.DND_TASK, JSON.stringify(list), `DND ${on ? 'on' : 'off'}`);
      this._dndTask = list;
    } else {
      await this._setProp(PROP.DND, on ? 1 : 0, `DND ${on ? 'on' : 'off'}`);
    }
    await this._set('dreame_dnd', !!on);
  }

  setMopPressure(v) {
    return this._setEnum(PROP.MOP_PRESSURE, C.MOP_PRESSURE_MAP, v, 'dreame_mop_pressure', 'mop pressure');
  }

  async setDryingTime(hours) {
    const h = Number(hours);
    const allowed = this._model.dryingTimes;
    if (!allowed.includes(h)) throw new Error(`Your vacuum supports drying times of ${allowed.join(', ')} hours.`);
    await this._setProp(PROP.DRYING_TIME, h, 'drying time');
    await this._set('dreame_drying_time', h);
    // A drying time switches silent drying off on the robot (Tasshack set_drying_time,
    // device.py:4388-4392); robots without silent drying have no such capability
    if (!this.hasCapability('dreame_silent_drying')) return;
    const silent = num(this._val('28-27')) === 1 || this.getCapabilityValue('dreame_silent_drying') === true;
    if (silent) {
      await this._setProp(PROP.SILENT_DRYING, 0, 'silent drying off');
      await this._set('dreame_silent_drying', false);
    }
  }

  async setVolume(volume) {
    await this._setProp(PROP.VOLUME, Number(volume), 'volume');
    await this._set('dreame_volume', Number(volume));
  }

  /** Auto-empty: 15-1 mode (V1/V2) or 15-2 frequency, depending on the model. */
  async setAutoEmptyFrequency(frequency) {
    let prop;
    let map;
    if (this._model.intelligentAutoEmpty) {
      prop = PROP.AUTO_DUST_COLLECTING;
      map = C.AUTO_EMPTY_V2_MAP;
    } else if (this._model.autoEmptyMode) {
      prop = PROP.AUTO_DUST_COLLECTING;
      map = C.AUTO_EMPTY_V1_MAP;
    } else {
      prop = PROP.AUTO_EMPTY_FREQUENCY;
      map = C.AUTO_EMPTY_FREQUENCY_MAP;
      // Flows from 1.0.4 used the mode names on every model: on frequency models they get what
      // 1.0.4 sent (high 1, low 2) or the default, every clean (standard, intelligent)
      frequency = C.AUTO_EMPTY_LEGACY_FREQUENCY[frequency] || frequency;
    }
    if (map[frequency] === undefined) throw new Error('This auto-empty option is not available on your vacuum.');
    await this._setProp(prop, map[frequency], `auto-empty ${frequency}`);
    await this._set('dreame_auto_empty_frequency', frequency);
  }

  async setAutoDrying(on) {
    await this._setAutoSwitchProperty('AutoDry', on ? 1 : 0);
    await this._set('dreame_auto_drying', !!on);
  }

  async setMaxSuction(on) {
    await this._setAutoSwitchProperty('SuctionMax', on ? 1 : 0);
    await this._set('dreame_max_suction', !!on);
  }

  async setOffPeakCharging(on) {
    const cfg = this._offPeak || { startTime: '22:00', endTime: '08:00' };
    return this.setOffPeakChargingWindow(cfg.startTime, cfg.endTime, !!on);
  }

  /** Off-peak charging window (3-3 JSON, Tasshack set_off_peak_charging_config). */
  async setOffPeakChargingWindow(start, end, enable = true) {
    const re = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
    const s = String(start || '22:00').trim();
    const e = String(end || '08:00').trim();
    if (!re.test(s)) throw new Error(`Invalid start time "${s}". Use HH:MM, for example 22:00.`);
    if (!re.test(e)) throw new Error(`Invalid end time "${e}". Use HH:MM, for example 08:00.`);
    if (s === e) throw new Error('Start and end time must differ.');
    const cfg = { enable: !!enable, startTime: s, endTime: e };
    await this._setProp(PROP.OFF_PEAK_CHARGING, JSON.stringify(cfg), 'off-peak charging');
    this._offPeak = cfg;
    await this._set('dreame_off_peak_charging', cfg.enable);
  }

  // ════════════════════════════════════════════════════════════════════════
  // Rooms
  // ════════════════════════════════════════════════════════════════════════

  _floorKey(mapId) {
    return mapId != null ? String(mapId) : 'default';
  }

  _rawRoomsFor(mapId) {
    if (mapId != null && this.isMultiFloor() && this._floorMaps[mapId]) return this._floorMaps[mapId].rooms || [];
    return this._rooms || [];
  }

  /** Rooms of the active floor with the user's aliases, hidden flags and defaults applied. */
  getRooms() {
    const mapId = this.isMultiFloor() ? this._currentMapId : null;
    return Rooms.applyRoomSettings(this._rawRoomsFor(mapId), this._roomSettings[this._floorKey(mapId)] || {}, mapId);
  }

  getFloorRooms(mapId) {
    return Rooms.applyRoomSettings(this._rawRoomsFor(mapId), this._roomSettings[this._floorKey(mapId)] || {}, mapId);
  }

  async setRoomSettings({ mapId = null, roomId, ...input }) {
    const id = Number(roomId);
    const floorMapId = this.isMultiFloor() ? (mapId ?? this._currentMapId) : null;
    const rooms = this._rawRoomsFor(floorMapId);
    if (!rooms.some(r => r.id === id)) throw new Error('Room not found.');
    const fk = this._floorKey(floorMapId);
    const floor = { ...(this._roomSettings[fk] || {}) };
    floor[String(id)] = { ...(floor[String(id)] || {}), ...Rooms.sanitizeRoomSettings(input) };
    this._roomSettings = { ...this._roomSettings, [fk]: floor };
    await this.setStoreValue('roomSettings', this._roomSettings);
    return this.getFloorRooms(floorMapId).find(r => r.id === id);
  }

  isCleaningRoom(roomId, mapId = null) {
    return this._session.isCleaningRoom(roomId, mapId);
  }

  /**
   * Clean rooms. suction/water/repeats/mode each accept a value, 'current' or 'room_default'.
   * @param {{roomIds:number[], mapId?:number|null, mode?:string, suction?:string, water?:string, repeats?:any}} opts
   */
  async cleanRooms({
    roomIds, mapId = null, mode = 'current', suction = 'current', water = 'current', repeats = 'current',
  }) {
    const floorMapId = this.isMultiFloor() ? (mapId ?? this._currentMapId) : null;
    const known = this.getFloorRooms(floorMapId);
    const rooms = (roomIds || [])
      .map(id => known.find(r => r.id === Number(id)) || { id: Number(id), name: `Room ${id}`, defaults: {} })
      .filter(r => Number.isFinite(r.id) && r.id > 0);
    if (rooms.length === 0) throw new Error('No rooms selected.');
    this._assertBattery();
    await this._prepareStart();
    if (floorMapId != null && floorMapId !== this._currentMapId) {
      await this.switchFloor(floorMapId);
      await new Promise(r => setTimeout(r, 5000)); // the robot needs ~5 s after a floor switch
    }

    const current = {
      suction: this.getCapabilityValue('dreame_suction_level') || 'standard',
      water: this.getCapabilityValue('dreame_water_volume') || 'medium',
    };
    const plan = Rooms.resolveRoomPlan(rooms, {
      suction, water, repeats, mode,
    }, current);
    const jobMode = Rooms.planMode(plan);
    // CleanGenius would override the job's settings, so it is switched off for the job, but only
    // when the plan really sets one: a fixed value, or a room that has a default for it ("each
    // room's default" without defaults is the current setting). Tasshack's clean_segment leaves
    // CleanGenius alone (device.py:4886-4986).
    const fixed = a => a !== null && a !== undefined && a !== 'current' && a !== 'room_default';
    const fromRooms = (a, field) => a === 'room_default' && rooms.some(r => r.defaults && r.defaults[field] != null);
    const explicit = fixed(suction) || fixed(water) || fixed(mode)
      || fromRooms(suction, 'suction') || fromRooms(water, 'water') || fromRooms(mode, 'mode');
    let suspended = false;
    let armed = null;
    try {
      if (explicit) suspended = await this._suspendCleanGenius();
      // Always write the job's mode: the known mode can be stale (changed in the Dreame app while
      // docked), and writing the mode the robot already has is harmless
      if (jobMode) await this.setCleaningMode(jobMode, { temporary: true });
      const selects = Rooms.buildSegmentSelects(plan, { customizedCleaning: this._probeSupports('4-26') });
      armed = this._session.arm({
        kind: 'rooms', rooms: plan.map(p => p.id), mapId: floorMapId, mode: jobMode,
      });
      await this._action(ACTION.START_CUSTOM, [
        { piid: 1, value: C.CUSTOM_TASK.SEGMENT },
        { piid: C.CLEANING_PROPERTIES_PIID, value: JSON.stringify({ selects }) },
      ], `clean rooms ${plan.map(p => p.id).join(',')}`);
    } catch (e) {
      await this._undoFailedStart(armed, suspended);
      throw e;
    }
    this._setOptimisticCleaning();
    await this._set('vacuumcleaner_state', 'cleaning');
    await this._set('onoff', true);
  }

  /** A start failed: forget its session command and switch CleanGenius back on if it did that. */
  async _undoFailedStart(armed, suspended) {
    if (armed) this._session.disarm(armed);
    if (suspended) await this._restoreCleanGenius().catch(err => this.error('Restore CleanGenius:', err.message));
  }

  /** Whole home with optional mode/suction/water ('current' keeps the robot's setting). */
  async cleanWholeHome({ mode = 'current', suction = 'current', water = 'current' } = {}) {
    const fixed = a => a !== null && a !== undefined && a !== 'current';
    if (fixed(mode)) this._checkCleaningMode(mode);
    if (fixed(suction) && C.SUCTION_MAP[suction] === undefined) throw new Error(`Invalid suction level: ${suction}`);
    if (fixed(water) && C.WATER_VOLUME_MAP[water] === undefined) throw new Error(`Invalid water volume: ${water}`);
    const p = this._pausedJob();
    // Before anything is changed: a start refused for the battery must not leave CleanGenius off
    if (!p.resumable) this._assertBattery();
    await this._prepareStart({ resuming: p.resumable });
    let suspended = false;
    let armed = null;
    try {
      if ([mode, suction, water].some(fixed)) suspended = await this._suspendCleanGenius();
      if (fixed(mode)) await this.setCleaningMode(mode, { temporary: true });
      if (fixed(suction)) {
        await this._setProp(PROP.SUCTION_LEVEL, C.SUCTION_MAP[suction], 'suction');
        await this._set('dreame_suction_level', suction);
      }
      if (fixed(water)) {
        // The robot's own water property: 28-1 / 4-105 / 4-23 byte 2 / 4-5 (see _waterSource)
        await this._writeWater(water);
        await this._set('dreame_water_volume', water);
      }
      // A paused job is resumed by START: that continues the old job, it is no whole-home clean
      if (!p.resumable) {
        armed = this._session.arm({ kind: 'full', rooms: this.getRooms().filter(r => !r.hidden).map(r => r.id), mode: fixed(mode) ? mode : null });
      }
      return await this.startCleaning({ source: 'whole home' });
    } catch (e) {
      await this._undoFailedStart(armed, suspended);
      throw e;
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Zones, waypoints, shortcuts
  // ════════════════════════════════════════════════════════════════════════

  getZones() {
    return this._zones || [];
  }

  async saveZone(zone) {
    const clean = {
      id: `zone_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: String(zone.name || 'Zone').slice(0, 40),
      coords: (zone.coords || []).slice(0, 4).map(Number),
      pixelCoords: Array.isArray(zone.pixelCoords) ? zone.pixelCoords.slice(0, 4).map(Number) : undefined,
    };
    if (clean.coords.length !== 4 || clean.coords.some(n => !Number.isFinite(n))) throw new Error('Invalid zone coordinates.');
    this._zones = [...this._zones, clean];
    await this._persistZones();
    return clean;
  }

  async deleteZone(zoneId) {
    this._zones = this._zones.filter(z => z.id !== zoneId);
    await this._persistZones();
  }

  async _persistZones() {
    await this.setStoreValue('zones', this._zones);
    if (this._multiFloor && this._currentMapId != null) {
      this._floorZones = { ...this._floorZones, [this._currentMapId]: this._zones };
      await this.setStoreValue('floorZones', this._floorZones);
    }
  }

  async startZoneCleaning(zones, repeats, suction, water, zoneName, zoneId, stopAfter) {
    const s = suction && C.SUCTION_MAP[suction] !== undefined ? C.SUCTION_MAP[suction]
      : (C.SUCTION_MAP[this.getCapabilityValue('dreame_suction_level')] ?? 1);
    const w = water && C.WATER_VOLUME_MAP[water] !== undefined ? C.WATER_VOLUME_MAP[water]
      : (C.WATER_VOLUME_MAP[this.getCapabilityValue('dreame_water_volume')] ?? 2);
    const r = Math.max(1, Math.min(3, repeats || 1));
    const areas = zones.map(z => [Math.round(z[0]), Math.round(z[1]), Math.round(z[2]), Math.round(z[3]), r, s, w]);
    this._assertBattery();
    await this._prepareStart();
    let suspended = false;
    let armed = null;
    try {
      suspended = await this._suspendCleanGenius(); // restored when the job finishes (like Tasshack)
      armed = this._session.arm({ kind: 'zone', zone: { id: zoneId || '', name: zoneName || '' }, stopAfter: !!stopAfter });
      await this._action(ACTION.START_CUSTOM, [
        { piid: 1, value: C.CUSTOM_TASK.ZONE },
        { piid: C.CLEANING_PROPERTIES_PIID, value: JSON.stringify({ areas }) },
      ], `clean zone ${zoneName || ''}`);
    } catch (e) {
      await this._undoFailedStart(armed, suspended);
      throw e;
    }
  }

  getWaypoints() {
    return this._waypoints || [];
  }

  async saveWaypoint(wp) {
    const clean = {
      id: `wp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: String(wp.name || 'Waypoint').slice(0, 40),
      coords: (wp.coords || []).slice(0, 2).map(Number),
      pixelCoords: Array.isArray(wp.pixelCoords) ? wp.pixelCoords.slice(0, 2).map(Number) : undefined,
    };
    if (clean.coords.length !== 2 || clean.coords.some(n => !Number.isFinite(n))) throw new Error('Invalid waypoint coordinates.');
    this._waypoints = [...this._waypoints, clean];
    await this._persistWaypoints();
    return clean;
  }

  async deleteWaypoint(wpId) {
    this._waypoints = this._waypoints.filter(w => w.id !== wpId);
    await this._persistWaypoints();
  }

  async _persistWaypoints() {
    await this.setStoreValue('waypoints', this._waypoints);
    if (this._multiFloor && this._currentMapId != null) {
      this._floorWaypoints = { ...this._floorWaypoints, [this._currentMapId]: this._waypoints };
      await this.setStoreValue('floorWaypoints', this._floorWaypoints);
    }
  }

  /**
   * Drive to a waypoint: a tiny zone clean in Sweeping + Quiet without CleanGenius (no mop wash
   * before leaving), like Tasshack's go-to-zone (_set_go_to_zone, device.py:2272-2350). The
   * previous mode and suction are restored on arrival, at the end of the session, before another
   * job starts, or right away when the start fails (_restore_go_to_zone, device.py:5189-5194).
   * The restore info is persisted before anything changes, so an app restart cannot leave the
   * robot in Sweeping + Quiet (07a F16).
   */
  async navigateToWaypoint(x, y, waypointName, waypointId, stopAfter) {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const size = 50;
    await this._prepareStart();
    // A restore that is still pending (it failed) is kept: the robot still has the previous
    // waypoint's settings then, not the user's
    const saved = this.getStoreValue('waypointRestore') || {
      mode: this._currentCleaningMode(),
      suction: this._currentSuction(),
    };
    await this.setStoreValue('waypointRestore', saved).catch(() => {});
    let suspended = false;
    let armed = null;
    try {
      suspended = await this._suspendCleanGenius();
      await this.setCleaningMode('sweeping', { temporary: true }).catch(e => this._warn(`[WAYPOINT] Mode: ${e.message}`));
      await this._setProp(PROP.SUCTION_LEVEL, 0, 'suction quiet').catch(e => this._warn(`[WAYPOINT] Suction: ${e.message}`));
      armed = this._session.arm({ kind: 'waypoint', waypoint: { id: waypointId || '', name: waypointName || '' }, stopAfter: !!stopAfter });
      this._waypointTarget = { x: rx, y: ry };
      this._waypointFailed = false;
      await this._action(ACTION.START_CUSTOM, [
        { piid: 1, value: C.CUSTOM_TASK.ZONE },
        { piid: C.CLEANING_PROPERTIES_PIID, value: JSON.stringify({ areas: [[rx - size, ry - size, rx + size, ry + size, 1, 0, 1]] }) },
      ], `go to waypoint ${waypointName || ''}`);
    } catch (e) {
      if (armed) this._session.disarm(armed);
      await this._restoreAfterJob('failed waypoint start', { cleanGenius: suspended }).catch(() => {});
      throw e;
    }
  }

  _sendStopInPlace(what) {
    return this._action(ACTION.STOP, [], `stop in place after ${what}`).catch(e => this.error(`Stop after ${what}:`, e.message));
  }

  /**
   * Put back the mode and suction a waypoint changed (only what differs, like Tasshack). Leaves
   * CleanGenius to _restoreCleanGenius. The restore info is dropped after the writes succeeded;
   * call through _restoreAfterJob.
   */
  async _restoreWaypointSettings() {
    const saved = this.getStoreValue('waypointRestore');
    if (!saved) return;
    if (saved.mode && C.CLEANING_MODE_MAP[saved.mode] !== undefined && saved.mode !== this._currentCleaningMode()) {
      await this._writeCleaningMode(saved.mode);
    }
    if (saved.suction && C.SUCTION_MAP[saved.suction] !== undefined && saved.suction !== this._currentSuction()) {
      await this._setProp(PROP.SUCTION_LEVEL, C.SUCTION_MAP[saved.suction], 'restore suction');
      await this._set('dreame_suction_level', saved.suction);
    }
    await this.setStoreValue('waypointRestore', null).catch(() => {});
  }

  getShortcuts() {
    return this._shortcuts || [];
  }

  async startShortcut(shortcutId) {
    const sc = this._shortcuts.find(s => String(s.id) === String(shortcutId));
    await this._prepareStart();
    const armed = this._session.arm({ kind: 'shortcut', shortcut: { id: shortcutId, name: sc ? sc.name : String(shortcutId) } });
    try {
      await this._action(ACTION.START_CUSTOM, [
        { piid: 1, value: C.CUSTOM_TASK.SHORTCUT },
        { piid: C.CLEANING_PROPERTIES_PIID, value: String(shortcutId) },
      ], `shortcut ${sc ? sc.name : shortcutId}`);
    } catch (e) {
      this._session.disarm(armed);
      throw e;
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Station
  // ════════════════════════════════════════════════════════════════════════

  _station(op, label) {
    return this._action(ACTION.START_WASHING, [{ piid: C.CLEANING_PROPERTIES_PIID, value: op }], label);
  }

  startSelfClean() {
    return this._station(C.STATION_OP.WASH, 'wash mop pads');
  }

  startDrying() {
    return this._station(C.STATION_OP.DRY, 'start drying');
  }

  stopDrying() {
    return this._station(C.STATION_OP.STOP_DRY, 'stop drying');
  }

  startDraining() {
    return this._station(C.STATION_OP.DRAIN, 'drain');
  }

  startStationCleaning() {
    return this._station(C.STATION_OP.CLEAN_WASHBOARD, 'clean washboard');
  }

  async startAutoEmpty() {
    await this._action(ACTION.START_AUTO_EMPTY, [], 'empty dust bin');
  }

  /**
   * Clear the current warning (Tasshack device.py:5866-5940): a drainage result, a clearable
   * warning (sent with its device-side code), or the low-water warning.
   */
  async clearWarning() {
    const drainage = num(this._val('4-60'));
    if (drainage === 2 || drainage === 3) return this._setProp(PROP.DRAINAGE_STATUS, 0, 'clear drainage result');
    const err = this._error;
    if (err && err.isWarning) {
      let dev = err.code;
      if (this._model.legacyWarnings) dev = dev === 86 ? 85 : dev === 85 ? 84 : dev;
      if (C.CLEARABLE_WARNINGS.has(dev)) {
        return this._action(ACTION.CLEAR_WARNING, [{ piid: C.CLEANING_PROPERTIES_PIID, value: `[${dev}]` }], `clear warning ${dev}`);
      }
    }
    if (this._lowWater() && this._probeSupports('4-41')) return this._setProp(PROP.LOW_WATER_WARNING, 1, 'clear low water warning');
    if (err && err.code) throw new Error('This message cannot be cleared from Homey; resolve it on the vacuum.');
    throw new Error('There is no warning to clear.');
  }

  // ════════════════════════════════════════════════════════════════════════
  // Consumables
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Parts this model has (Tasshack capabilities): optional parts need their capability, sensors
   * and mop pads can be disabled per model. Unsupported parts often still answer 0 %.
   */
  _consumableSupported(def) {
    if (!def) return false;
    if (this._unsupportedProps.has(key(def.percent))) return false;
    const optional = this._model.consumables || {};
    if (Object.prototype.hasOwnProperty.call(optional, def.key)) return !!optional[def.key];
    if (def.key === 'sensor') return this._model.sensorConsumable !== false;
    if (def.key === 'mop_pad') return this._model.mopConsumable !== false;
    return true;
  }

  getConsumables() {
    const threshold = this.getSetting('consumable_threshold') || 10;
    return C.CONSUMABLES
      .filter(c => this._consumableSupported(c) && this._consumables[c.key] && this._consumables[c.key].percent != null)
      .map((c) => {
        const v = this._consumables[c.key];
        return {
          key: c.key, name: c.name, percent: v.percent, hoursLeft: v.hours ?? null, low: v.percent <= threshold,
        };
      });
  }

  consumableNeedsReplacing(keyOrAny) {
    const list = this.getConsumables();
    if (keyOrAny === 'any') return list.some(c => c.low);
    const c = list.find(x => x.key === keyOrAny);
    return !!(c && c.low);
  }

  async resetConsumableByKey(consumableKey) {
    const def = C.CONSUMABLES.find(c => c.key === consumableKey);
    const action = def ? def.reset : C.EXTRA_RESETS[consumableKey];
    if (!action) throw new Error(`Unknown part: ${consumableKey}`);
    await this._action(action, [], `reset ${consumableKey}`);
    if (def) {
      this._consumables[def.key] = { ...(this._consumables[def.key] || {}), percent: 100 };
      this._triggerState[`consumable:${def.key}`] = false;
      if (def.capability) await this._set(def.capability, 100);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Multi-floor
  // ════════════════════════════════════════════════════════════════════════

  isMultiFloor() {
    if (this.getSetting('multi_floor_enabled') === false) return false;
    return !!this._multiFloor;
  }

  getCurrentMapId() {
    return this._currentMapId ?? null;
  }

  getFloorList() {
    if (!this.isMultiFloor()) return [];
    return Object.values(this._floorMaps).map(f => ({ mapId: f.mapId, name: f.name }));
  }

  getFloorZones(mapId) {
    return this._floorZones[mapId] || [];
  }

  getFloorWaypoints(mapId) {
    return this._floorWaypoints[mapId] || [];
  }

  async switchFloor(mapId) {
    if (!this.isMultiFloor()) throw new Error('Multi-floor is not supported or is disabled on this vacuum.');
    if (!this._floorMaps[mapId]) throw new Error(`Floor ${mapId} not found.`);
    if (this._isCleaning()) throw new Error('The floor cannot be changed while the vacuum is cleaning.');
    await this._action(ACTION.UPDATE_MAP_DATA, [
      { piid: PROP.MAP_EXTEND_DATA.piid, value: JSON.stringify({ sm: {}, mapid: mapId }) },
    ], `switch floor ${this._floorMaps[mapId].name}`);
    await this._activateFloor(mapId); // only after the robot accepted the switch
  }

  /**
   * Make a floor the current one. The current floor's map lives in mapRawBase64 only; the
   * floorMapRaw_<id> copies are for the other floors (viewing). The floor that stops being
   * current keeps its last map as its copy.
   */
  async _activateFloor(mapId) {
    const floor = this._floorMaps[mapId];
    if (!floor) return;
    await this._keepFloorMap(this._currentMapId, mapId, this.getStoreValue('mapRawBase64'));
    this._currentMapId = mapId;
    this._rooms = floor.rooms || [];
    this._zones = this._floorZones[mapId] || [];
    this._waypoints = this._floorWaypoints[mapId] || [];
    await this.setStoreValue('currentMapId', mapId);
    await this.setStoreValue('rooms', this._rooms);
    await this.setStoreValue('zones', this._zones);
    await this.setStoreValue('waypoints', this._waypoints);
    if (floor.mapObjectName) await this.setStoreValue('mapObjectName', floor.mapObjectName);
    const raw = this.getStoreValue(`floorMapRaw_${mapId}`);
    if (raw) {
      await this.setStoreValue('mapRawBase64', raw);
      await this.unsetStoreValue(`floorMapRaw_${mapId}`).catch(() => {});
      this._processMap(raw, { source: 'floor' });
    }
    await this._set('dreame_current_floor', floor.name);
  }

  /** The current floor changes from `fromId` to `toId`: store the outgoing floor's map copy. */
  async _keepFloorMap(fromId, toId, raw) {
    if (fromId == null || String(fromId) === String(toId) || !raw || !this._floorMaps[fromId]) return;
    await this.setStoreValue(`floorMapRaw_${fromId}`, raw).catch(this.error);
  }

  async _probeMultiFloor() {
    const api = this.homey.app.getApi();
    if (!api || api.authFailure || !this._bindDomain) return;
    const results = await api.getProperties(this._did, this._bindDomain, [PROP.MULTI_FLOOR_MAP, PROP.MAP_LIST]);
    await this._ingest(results, 'relay');
  }

  async _applyMultiFloorFlag(value) {
    const enabled = !!Number(value);
    if (enabled === this._multiFloor) return;
    this._multiFloor = enabled;
    await this.setStoreValue('multiFloor', enabled);
    this.log(`[FLOOR] Multi-floor ${enabled ? 'enabled' : 'disabled'}`);
    if (enabled && !this.getStoreValue('floorMigrated')) await this._migrateToMultiFloor();
    await this._syncProbeCapabilities();
  }

  /**
   * First switch to multi-floor: the single-floor zones and waypoints belong to the current saved
   * map. Deferred until that id is known (map list curr_id or the saved map in the current map).
   */
  async _migrateToMultiFloor(currentId = null) {
    const mapId = currentId ?? (this._mapCache ? this._mapCache.mapId : null);
    if (mapId == null) return;
    if (!this._floorMaps[mapId]) {
      this._floorMaps[mapId] = {
        mapId, name: 'Floor 1', rooms: this._rooms || [], mapObjectName: this.getStoreValue('mapObjectName') || '',
      };
    }
    this._floorZones[mapId] = this._zones || [];
    this._floorWaypoints[mapId] = this._waypoints || [];
    this._currentMapId = mapId;
    await this.setStoreValue('floorMaps', this._floorMaps);
    await this.setStoreValue('floorZones', this._floorZones);
    await this.setStoreValue('floorWaypoints', this._floorWaypoints);
    await this.setStoreValue('currentMapId', mapId);
    await this.setStoreValue('floorMigrated', true);
  }

  /**
   * MAP_LIST (6-8) names the saved-map list. It is only fetched when its object name or md5
   * changed since the last complete fetch (Tasshack set_map_list_object_name, map.py:1610-1619),
   * not on every map refresh.
   */
  async _applyMapList(value) {
    if (!this.isMultiFloor()) return;
    let data;
    try { data = typeof value === 'string' ? JSON.parse(value) : value; } catch (_) { return; }
    const objectName = data && (data.object_name || data.obj_name);
    if (!objectName) return;
    const listKey = `${objectName}|${data.md5 || ''}`;
    if (listKey === this._mapListKey) return;
    await this._fetchMapList(objectName, listKey).catch(e => this._warn(`[FLOOR] Map list: ${e.message}`));
  }

  async _updateFloorFromMap(mapId, objectName, previous = {}) {
    if (!this._floorMaps[mapId]) {
      // Only the robot's saved-map list defines floors: refresh it instead of inventing one
      if (Date.now() - (this._lastMapListRefresh || 0) > MAP_LIST_REFRESH_MIN_MS) {
        this._lastMapListRefresh = Date.now();
        this.log(`[FLOOR] Saved map ${mapId} is not a known floor; refreshing the map list`);
        this._mapListKey = null; // fetch it even when 6-8 did not change
        this._probeMultiFloor().catch(e => this._warn(`[FLOOR] Map list refresh failed: ${e.message}`));
      }
      return;
    }
    if (this._rooms.length) this._floorMaps[mapId].rooms = this._rooms;
    this._floorMaps[mapId].mapObjectName = objectName;
    // The robot changed floors: the old floor keeps its last map for viewing
    if (previous.mapId != null) await this._keepFloorMap(previous.mapId, mapId, previous.raw);
    // The current floor's map is mapRawBase64 only (versions before 1.1 stored it twice)
    if (this.getStoreValue(`floorMapRaw_${mapId}`)) await this.unsetStoreValue(`floorMapRaw_${mapId}`).catch(() => {});
    this._currentMapId = mapId;
    await this.setStoreValue('currentMapId', mapId);
    await this.setStoreValue('floorMaps', this._floorMaps);
    await this._set('dreame_current_floor', this._floorMaps[mapId].name);
  }

  /**
   * Floors from the saved-map list. Never deletes floors on an empty/undecodable list (07a F10),
   * nor when a saved map could not be downloaded or decoded this time.
   * @param {string} objectName
   * @param {string} [listKey] object name + md5; remembered after a complete fetch
   */
  async _fetchMapList(objectName, listKey = null) {
    const api = this._getApi();
    const model = this.getStoreValue('model') || '';
    const buffer = await api.getMapData(this._did, objectName, model, this.getStoreValue('masterUid') || undefined);
    const json = JSON.parse(buffer.toString('utf8'));
    const saved = Array.isArray(json.mapstr) ? json.mapstr : [];
    const lang = this._getLanguage();
    const discovered = new Map();
    let incomplete = false;
    for (const entry of saved) {
      if (!entry) continue;
      if (!entry.map && json.server === 1 && entry.rismobj) {
        // Maps stored on the server: download each saved map (Tasshack map.py:1630-1680)
        try {
          const buf = await api.getMapData(this._did, String(entry.rismobj).split(',')[0], model, this.getStoreValue('masterUid') || undefined);
          const key = String(entry.rismobj).split(',')[1];
          entry.map = key ? `${buf.toString('utf8').trim()},${key}` : buf.toString('utf8').trim();
        } catch (e) {
          this._warn(`[FLOOR] Saved map download failed: ${e.message}`);
          incomplete = true;
          continue;
        }
      }
      if (!entry.map) {
        if (entry.rismobj) incomplete = true;
        continue;
      }
      const decoded = MapCodec.decode(entry.map, this.getMapOptions());
      if (!decoded) {
        incomplete = true;
        continue;
      }
      const base = MapCodec.decodeSaved(decoded, this.getMapOptions()) || decoded;
      const mapId = MapCodec.extractMapId(decoded) ?? MapCodec.extractMapId(base);
      if (mapId == null) {
        incomplete = true;
        continue;
      }
      discovered.set(mapId, {
        name: (entry.name && String(entry.name).trim()) || null,
        rooms: MapCodec.extractRooms(base, { lang }),
        raw: entry.map,
        mapobj: entry.mapobj || '',
      });
    }
    if (discovered.size === 0) {
      this._warn(`[FLOOR] Map list had ${saved.length} entries but none could be decoded; keeping the known floors`);
      return;
    }
    if (!this.getStoreValue('floorMigrated') && json.curr_id != null && discovered.has(Number(json.curr_id))) {
      await this._migrateToMultiFloor(Number(json.curr_id));
    }
    let changed = false;
    for (const [mapId, d] of discovered) {
      const existing = this._floorMaps[mapId];
      if (!existing) {
        this._floorMaps[mapId] = {
          mapId, name: d.name || `Floor ${Object.keys(this._floorMaps).length + 1}`, rooms: d.rooms, mapObjectName: d.mapobj,
        };
        changed = true;
      } else {
        if (d.name && existing.name !== d.name) { existing.name = d.name; changed = true; }
        if (d.rooms.length && JSON.stringify(d.rooms) !== JSON.stringify(existing.rooms)) { existing.rooms = d.rooms; changed = true; }
        if (d.mapobj && !existing.mapObjectName) { existing.mapObjectName = d.mapobj; changed = true; }
      }
      // The current floor's map is mapRawBase64; the copies are for viewing the other floors
      if (String(mapId) !== String(this._currentMapId)) await this.setStoreValue(`floorMapRaw_${mapId}`, d.raw).catch(this.error);
      if (!this._floorZones[mapId]) this._floorZones[mapId] = [];
      if (!this._floorWaypoints[mapId]) this._floorWaypoints[mapId] = [];
    }
    // Remove floors that are absent from a list that decoded completely (their zones are kept).
    // Entries count with an inline map or a server object, so a failed download is no deletion.
    if (!incomplete && discovered.size === saved.filter(e => e && (e.map || e.rismobj)).length) {
      for (const id of Object.keys(this._floorMaps)) {
        if (!discovered.has(Number(id))) {
          delete this._floorMaps[id];
          this.unsetStoreValue(`floorMapRaw_${id}`).catch(() => {});
          changed = true;
        }
      }
    }
    if (changed) {
      await this.setStoreValue('floorMaps', this._floorMaps);
      await this.setStoreValue('floorZones', this._floorZones);
      await this.setStoreValue('floorWaypoints', this._floorWaypoints);
    }
    if (json.curr_id != null && this._floorMaps[json.curr_id] && this._currentMapId !== json.curr_id) {
      await this._activateFloor(json.curr_id);
    } else if (this._currentMapId != null && this._floorMaps[this._currentMapId]) {
      await this._set('dreame_current_floor', this._floorMaps[this._currentMapId].name);
    }
    if (!incomplete && listKey) this._mapListKey = listKey;
  }

  // ════════════════════════════════════════════════════════════════════════
  // UI data (settings page and widgets, Contract A)
  // ════════════════════════════════════════════════════════════════════════

  getUiState() {
    const state = this.getCapabilityValue('vacuumcleaner_state');
    const roomId = this._isCleaning() ? this._robotCurrentRoomId : this._chargerRoomId;
    const p = this._pausedJob();
    return {
      vacuum: state,
      operational: this._operationalState || 'idle',
      operationalLabel: C.OPERATIONAL_STATE_LABELS[this._operationalState] || 'Idle',
      battery: this.getCapabilityValue('measure_battery'),
      charging: state === 'charging',
      error: this._error && this._error.isError ? this._error.text : null,
      warning: this._error && this._error.isWarning ? this._error.text : null,
      currentRoomId: roomId ?? null,
      currentRoom: roomId != null ? this._roomName(roomId) : null,
      cleanedArea: this.getCapabilityValue('dreame_cleaned_area'),
      cleaningTime: this.getCapabilityValue('dreame_cleaning_time'),
      progress: this.hasCapability('dreame_cleaning_progress') ? this.getCapabilityValue('dreame_cleaning_progress') : null,
      paused: p.resumable, // anything "resume" continues: a paused job, wash or return
    };
  }

  getSupports() {
    const mop = this.hasCapability('dreame_water_tank') || this._hasSelfWashBase();
    const modes = ['sweeping', 'mopping', 'sweeping_and_mopping'];
    if (this._moppingAfterSweepingSupported()) modes.push('mopping_after_sweeping');
    return {
      mop,
      cleaningModes: mop ? modes : ['sweeping'],
      suctionLevels: Object.keys(C.SUCTION_MAP),
      waterLevels: mop ? Object.keys(C.WATER_VOLUME_MAP) : [],
      maxSuction: this.hasCapability('dreame_max_suction'),
      perRoomSettings: true,
      resume: true,
    };
  }

  async vacuumCommand(action) {
    switch (action) {
      case 'pause': return this.pauseCleaning();
      case 'resume': return this.resumeCleaning();
      case 'stop': return this.stopCleaning();
      case 'dock': return this.returnToDock();
      case 'locate': return this.locate();
      default: throw new Error(`Unknown command: ${action}`);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Settings
  // ════════════════════════════════════════════════════════════════════════

  async onSettings({ newSettings, changedKeys }) {
    if (changedKeys.includes('country')) {
      // The region belongs to the account: log in on the new region and reconnect every vacuum.
      // A failed login rejects the change (Homey shows the message).
      await this.homey.app.changeRegion(newSettings.country);
    }
    if (changedKeys.includes('multi_floor_enabled')) {
      this._after(500, () => this._syncProbeCapabilities().catch(this.error));
      if (newSettings.multi_floor_enabled && this._multiFloor) this._after(1000, () => this.refreshMap().catch(() => {}));
    }
    if (changedKeys.includes('cleaning_mode_swap') && this._groupedModeRaw !== undefined) {
      this._after(500, () => this._applyCleaningMode(this._groupedModeRaw).catch(() => {}));
    }
  }
}

module.exports = DreameVacuumDevice;
