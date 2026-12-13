'use strict';

const Homey = require('homey');
const DreameApi = require('./lib/DreameApi');
const DreameMqtt = require('./lib/DreameMqtt');
const MapCodec = require('./lib/MapCodec');
const MapRenderer = require('./lib/MapRenderer');

// Rejected sign-in, kept across app restarts: { kind, at, credentials (SHA-256), message, ... }.
// Never contains the password or a token (DreameApi.exportAuthLatch).
const AUTH_LATCH_SETTING = 'authLatch';
const TOKEN_REFRESH_RETRY_MS = 5 * 60 * 1000;
const MEM_FIRST_LOG_MS = 2 * 60 * 1000;
const MEM_LOG_INTERVAL_MS = 60 * 60 * 1000;

class DreameApp extends Homey.App {

  async onInit() {
    this._api = null;
    this._mqtt = new Map(); // did -> DreameMqtt, one broker connection per device
    this._releasedMqtt = new Set(); // dids of deleted vacuums: no new broker connection for them
    this._tokenRefreshTimer = null;
    this._migrateRegion();
    this._initApi();
    // Memory in the logs (and diagnostic reports): 2 minutes after start, then hourly
    this._memTimers = [
      this.homey.setTimeout(() => this._logMemory(), MEM_FIRST_LOG_MS),
      this.homey.setInterval(() => this._logMemory(), MEM_LOG_INTERVAL_MS),
    ];
  }

  /** One line with the process memory and the size of the stored maps. */
  _logMemory() {
    try {
      // V8's own numbers: Homey's sandbox cannot read the process RSS (process.memoryUsage throws)
      const h = require('v8').getHeapStatistics();
      const mb = n => (n / 1048576).toFixed(1);
      let mapChars = 0;
      const devices = this._getDevices();
      for (const device of devices) {
        const store = typeof device.getStore === 'function' ? device.getStore() || {} : {};
        for (const [key, value] of Object.entries(store)) {
          if (typeof value === 'string' && (key === 'mapRawBase64' || key.startsWith('floorMapRaw_'))) mapChars += value.length;
        }
      }
      // Model and firmware too: a report's log window often misses the [INIT] line
      const robots = devices.map(d => `${(typeof d.getStoreValue === 'function' && d.getStoreValue('model')) || '?'}@${(typeof d.getStoreValue === 'function' && d.getStoreValue('firmwareVersion')) || '?'}`).join(', ');
      this.log(`[MEM] robots ${robots || '-'}; heap ${mb(h.used_heap_size)}/${mb(h.total_heap_size)} MB, external ${mb(h.external_memory)} MB, malloc ${mb(h.malloced_memory)} MB, stored maps ${Math.round(mapChars / 1024)} KB (${devices.length} vacuum${devices.length === 1 ? '' : 's'})`);
    } catch (_) { /* diagnostics only */ }
  }

  /** 'de' was offered at pairing but is not a Dreame region (no DNS record): use 'eu'. */
  _migrateRegion() {
    const stored = this.homey.settings.get('country');
    if (stored && DreameApi.normalizeRegion(stored) !== stored) {
      this.homey.settings.set('country', DreameApi.normalizeRegion(stored));
    }
  }

  /** The Dreame server region of the account (single source of truth for all devices). */
  getRegion() {
    return DreameApi.normalizeRegion(this.homey.settings.get('country') || 'eu');
  }

  _initApi() {
    const username = this.homey.settings.get('username');
    const password = this.homey.settings.get('password');

    if (username && password) {
      this._api = new DreameApi({ username, password, country: this.getRegion() });
      this._restoreSession();
      this._restoreAuthLatch();
      this._wireApi();
      this._scheduleTokenRefresh();
    }
  }

  /**
   * A sign-in the cloud rejected stays rejected after an app restart (update, reboot, crash):
   * otherwise every start spends another password attempt, and Dreame locks the account after
   * about 5. The stored latch is dropped when the credentials changed or the wrong-password
   * cooldown is over (DreameApi.restoreAuthLatch); pairing and repair store new credentials.
   */
  _restoreAuthLatch() {
    const saved = this.homey.settings.get(AUTH_LATCH_SETTING);
    if (!saved) return;
    if (!this._api.restoreAuthLatch(saved)) {
      this.homey.settings.set(AUTH_LATCH_SETTING, null);
      return;
    }
    this.error(`[AUTH] Sign-in still rejected (${saved.kind}, since ${new Date(saved.at).toISOString()}): not signing in automatically`);
    this._announceAuthFailure().catch(e => this.error(`[AUTH] Could not mark the vacuums: ${e.message}`));
  }

  /**
   * Devices are initialized after the app (SDK v3). Once each one is ready, show the restored
   * rejection on it ("... Use Repair to sign in again."), as a fresh rejection does.
   */
  async _announceAuthFailure() {
    const driver = this.homey.drivers.getDriver('vacuum');
    if (typeof driver.ready === 'function') await driver.ready();
    await Promise.all(driver.getDevices().map(async (device) => {
      if (typeof device.ready === 'function') await device.ready();
      const err = this._api && this._api.authFailure;
      if (err && typeof device.onAuthFailure === 'function') device.onAuthFailure(err);
    }));
  }

  /** Restore the saved session. Only at startup: never on top of a fresh login. */
  _restoreSession() {
    const s = this.homey.settings;
    const refreshToken = s.get('refreshToken');
    if (refreshToken) this._api.refreshToken = refreshToken;
    const accessToken = s.get('accessToken');
    const tokenExpiry = s.get('tokenExpiry');
    if (accessToken && tokenExpiry && Date.now() < tokenExpiry) {
      this._api.accessToken = accessToken;
      this._api.tokenExpiry = tokenExpiry;
    }
    if (s.get('tenantId')) this._api.tenantId = s.get('tenantId');
    if (s.get('uid')) this._api.uid = s.get('uid');
    if (s.get('region')) this._api.region = s.get('region');
  }

  _wireApi() {
    this._api.logger = (...args) => this.log(...args);

    // Persist tokens whenever they change and hand them to every MQTT connection
    this._api.onTokenUpdate = (tokens) => {
      const s = this.homey.settings;
      s.set('accessToken', tokens.accessToken);
      s.set('refreshToken', tokens.refreshToken);
      s.set('tokenExpiry', tokens.tokenExpiry);
      s.set('tenantId', tokens.tenantId);
      if (tokens.uid) s.set('uid', tokens.uid);
      if (tokens.region) s.set('region', tokens.region);
      // A working session ends a stored rejection
      if (s.get(AUTH_LATCH_SETTING)) s.set(AUTH_LATCH_SETTING, null);
      for (const client of this._mqtt.values()) {
        client.updateToken(tokens.accessToken);
      }
      this._scheduleTokenRefresh();
    };

    // The cloud rejected the refresh token: a restart must not restore it again
    this._api.onRefreshTokenRejected = () => {
      this.homey.settings.set('refreshToken', null);
    };

    // The cloud rejected the credentials: remember it across restarts, stop all devices from
    // retrying and ask for Repair
    this._api.onAuthFailure = (err) => {
      this.error(`[AUTH] ${err.kind || 'auth'}: ${err.message}`);
      const latch = this._api.exportAuthLatch();
      if (latch) this.homey.settings.set(AUTH_LATCH_SETTING, latch);
      this._cancelTokenRefresh();
      for (const device of this._getDevices()) {
        if (typeof device.onAuthFailure === 'function') device.onAuthFailure(err);
      }
    };
  }

  getApi() {
    return this._api;
  }

  _getDevices() {
    try {
      const driver = this.homey.drivers.getDriver('vacuum');
      return driver ? driver.getDevices() : [];
    } catch (_) {
      return [];
    }
  }

  /**
   * One proactive token refresh for the whole app (instead of one timer per device), shortly
   * before the access token expires. Without a refresh token this is one password login.
   * Nothing is scheduled while the credentials are latched as rejected.
   */
  _scheduleTokenRefresh() {
    this._cancelTokenRefresh();
    const api = this._api;
    if (!api || !api.tokenExpiry || api.authFailure) return;
    const delay = Math.max(api.tokenExpiry - Date.now() - 10 * 60 * 1000, 60 * 1000);
    this._tokenRefreshTimer = this.homey.setTimeout(() => this._runTokenRefresh(api), delay);
  }

  async _runTokenRefresh(api) {
    this._tokenRefreshTimer = null;
    try {
      await api.refreshAccessToken(); // reschedules via onTokenUpdate
    } catch (e) {
      this.error(`[TOKEN] Proactive refresh failed: ${e.message}`);
      // A temporary failure (network, server, superseded sign-in) is retried; a rejected
      // sign-in waits for Repair
      if (!(e instanceof DreameApi.DreameAuthError) && !this._tokenRefreshTimer) {
        this._tokenRefreshTimer = this.homey.setTimeout(() => this._scheduleTokenRefresh(), TOKEN_REFRESH_RETRY_MS);
      }
    }
  }

  _cancelTokenRefresh() {
    if (this._tokenRefreshTimer) this.homey.clearTimeout(this._tokenRefreshTimer);
    this._tokenRefreshTimer = null;
  }

  /**
   * Get or create the MQTT client for one device.
   * Each connection subscribes to a single device topic, and connect() tears
   * down the previous connection — so a client shared between devices only
   * ever delivers updates for the device that connected last.
   * Returns null for a deleted vacuum (releaseMqtt) until a vacuum with that did is added again,
   * so a connect that resumes after the deletion cannot open a connection nobody owns.
   */
  getMqtt(did) {
    if (did === undefined || did === null || did === '') return null;
    const key = String(did);
    let client = this._mqtt.get(key);
    if (client) return client;
    if (this._releasedMqtt.has(key)) {
      if (!this._hasActiveDevice(key)) return null;
      this._releasedMqtt.delete(key); // the vacuum was added again
    }
    const tag = `[${key.slice(-4)}]`;
    client = new DreameMqtt({ logger: (...args) => this.log(tag, ...args), did: key });
    this._mqtt.set(key, client);
    return client;
  }

  releaseMqtt(did) {
    const key = String(did);
    this._releasedMqtt.add(key);
    const client = this._mqtt.get(key);
    if (client) {
      client.disconnect();
      this._mqtt.delete(key);
    }
  }

  /** A paired vacuum with this did that is not being deleted (i.e. one that was added again). */
  _hasActiveDevice(did) {
    return this._getDevices().some((d) => {
      try {
        return String(d.getData().id) === did && d._deleted !== true;
      } catch (_) {
        return false;
      }
    });
  }

  /**
   * Store new credentials and adopt the session of an instance that just logged in with them
   * (pairing / repair). The previous account's tokens are never re-applied.
   */
  useSession(loginApi, { username, password, country }) {
    const region = DreameApi.normalizeRegion(country);
    this.homey.settings.set('username', String(username).trim());
    this.homey.settings.set('password', password);
    this.homey.settings.set('country', region);
    // New credentials that just signed in: a stored rejection no longer applies
    this.homey.settings.set(AUTH_LATCH_SETTING, null);

    if (this._api) {
      this._api.setCredentials({ username, password, country: region });
    } else {
      this._api = new DreameApi({ username, password, country: region });
      this._wireApi();
    }
    this._api.adoptSession(loginApi); // persists tokens + notifies MQTT clients
  }

  /**
   * Change the server region of the account (device setting). Logs in on the new region and
   * reconnects all devices. Throws a user-readable error when the login fails.
   */
  async changeRegion(country) {
    const region = DreameApi.normalizeRegion(country);
    if (!this._api) throw new Error('Not logged in. Pair a vacuum first.');
    if (region === this.getRegion()) return;
    const probe = new DreameApi({ username: this._api.username, password: this._api.password, country: region });
    await probe.login({ force: true });
    this.useSession(probe, { username: this._api.username, password: this._api.password, country: region });
    for (const device of this._getDevices()) {
      if (typeof device.onCredentialsChanged === 'function') device.onCredentialsChanged();
    }
  }

  /** Called after a successful repair: all devices reconnect with the new session. */
  notifyCredentialsChanged() {
    for (const device of this._getDevices()) {
      if (typeof device.onCredentialsChanged === 'function') device.onCredentialsChanged();
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Contract A: data and actions for the settings page and widgets
  // ════════════════════════════════════════════════════════════════════════

  getVacuumData() {
    return this._getDevices().map(d => this.getVacuumDataForDevice(d));
  }

  getVacuumDataForDevice(d) {
    const caps = {};
    for (const cap of d.getCapabilities()) caps[cap] = d.getCapabilityValue(cap);
    const multiFloor = d.isMultiFloor();
    const currentMapId = d.getCurrentMapId();
    // Rooms of the active map carry their map colours, so every view tints a room the same way
    const palette = typeof d.getRoomColors === 'function' ? d.getRoomColors() : { light: {}, dark: {} };
    const withColors = rooms => rooms.map(r => ({
      ...r, colors: { light: palette.light[r.id] || null, dark: palette.dark[r.id] || null },
    }));
    return {
      id: d.getData().id,
      homeyId: d.__id,
      name: d.getName(),
      model: d.getStoreValue('model'),
      state: d.getUiState(),
      capabilities: caps,
      isMultiFloor: multiFloor,
      currentMapId,
      rooms: withColors(d.getRooms()),
      floors: multiFloor ? d.getFloorList().map(f => ({
        mapId: f.mapId,
        name: f.name,
        current: f.mapId === currentMapId,
        rooms: f.mapId === currentMapId ? withColors(d.getFloorRooms(f.mapId)) : d.getFloorRooms(f.mapId),
      })) : [],
      zones: d.getZones(),
      waypoints: d.getWaypoints(),
      consumables: d.getConsumables(),
      shortcuts: d.getShortcuts(),
      supports: d.getSupports(),
      // Never mapObjectName: after the comma it holds the map's AES key, and no page uses it
      store: {
        model: d.getStoreValue('model'),
      },
    };
  }

  /**
   * Find a vacuum device by Dreame DID or Homey device UUID (from widgets).
   * Homey.getDeviceIds() in widgets returns the internal device UUID, which is
   * available at runtime as the (undocumented) __id on SDK Device instances —
   * verified on Homey Pro. This avoids the homey:manager:api permission, which
   * the App Store review rejects for device-brand apps.
   * Returns null when an explicit id has no match — falling back to the first
   * device here is what made every widget show the same vacuum (#38).
   */
  async _findVacuumDevice(did) {
    const devices = this._getDevices();
    if (!did) return devices[0] || null;
    return devices.find(d => String(d.getData().id) === String(did) || d.__id === did) || null;
  }

  async _requireDevice(did) {
    const device = await this._findVacuumDevice(did);
    if (!device) throw new Error('Vacuum not found.');
    return device;
  }

  async cleanRooms(did, { roomIds, mode = 'room_default', mapId = null }) {
    const device = await this._requireDevice(did);
    await device.cleanRooms({
      roomIds, mapId, mode, suction: 'room_default', water: 'room_default', repeats: 'room_default',
    });
    return { ok: true };
  }

  async cleanWholeHome(did, { mode = 'current' } = {}) {
    const device = await this._requireDevice(did);
    await device.cleanWholeHome({ mode });
    return { ok: true };
  }

  async vacuumCommand(did, action) {
    const device = await this._requireDevice(did);
    await device.vacuumCommand(action);
    return { ok: true };
  }

  async resetConsumable(did, key) {
    const device = await this._requireDevice(did);
    await device.resetConsumableByKey(key);
    return { ok: true };
  }

  async refreshMap(did) {
    const device = await this._requireDevice(did);
    await device.refreshMap();
    return { ok: true };
  }

  async setRoomSettings(did, settings) {
    const device = await this._requireDevice(did);
    return device.setRoomSettings(settings);
  }

  /**
   * Rendered map (RGBA + labels + robot/charger) for the settings page and widget. View-only:
   * a floor other than the active one is rendered from its cached saved map, never by switching
   * the robot's map.
   */
  async getRenderedMap(did, colorScheme, mapId) {
    const device = await this._findVacuumDevice(did);
    if (!device) return null;
    const active = device.getCurrentMapId();
    const viewOther = mapId != null && device.isMultiFloor() && mapId !== active;
    const palette = colorScheme || 'dreame_light';
    if (!viewOther && typeof device.getRenderedMap === 'function') {
      // The active floor: the device keeps one render per map and palette
      const rendered = device.getRenderedMap(palette);
      if (!rendered) return null;
      const live = device.getRobotPosition();
      return live ? { ...rendered, robotPos: { x: live.x, y: live.y } } : rendered;
    }
    const raw = viewOther ? device.getStoreValue(`floorMapRaw_${mapId}`) : device.getStoreValue('mapRawBase64');
    if (!raw) return null;
    // The device's own options: model IV, and map version 0 for robots without lidar
    const decoded = MapCodec.decode(raw, device.getMapOptions());
    if (!decoded) return null;
    const rooms = viewOther ? device.getFloorRooms(mapId) : device.getRooms();
    const result = MapRenderer.render(decoded, { rooms, palette });
    if (result && !viewOther) {
      const live = device.getRobotPosition();
      if (live) result.robotPos = { x: live.x, y: live.y };
    }
    return result;
  }

  async getRobotPosition(did) {
    const device = await this._findVacuumDevice(did);
    if (!device) return null;
    return device.getRobotPosition();
  }

  async onUninit() {
    this._cancelTokenRefresh();
    if (this._memTimers) {
      this.homey.clearTimeout(this._memTimers[0]);
      this.homey.clearInterval(this._memTimers[1]);
    }
    for (const client of this._mqtt.values()) {
      client.disconnect();
    }
    this._mqtt.clear();
  }

}

module.exports = DreameApp;
