'use strict';

const Homey = require('homey');
const zlib = require('zlib');
const crypto = require('crypto');
const DreameApi = require('./lib/DreameApi');
const DreameMqtt = require('./lib/DreameMqtt');

// Dreame Light color scheme (matches Tasshack/dreame-vacuum)
const SEGMENT_COLORS = [
  [171, 199, 248], [249, 224, 125], [184, 227, 255], [184, 217, 141],
];
const WALL_COLOR = [159, 159, 159];
const FLOOR_COLOR = [221, 221, 221];
const NEW_SEGMENT_COLOR = [153, 191, 255];
const MAP_HEADER_SIZE = 27;

class DreameApp extends Homey.App {

  async onInit() {
    this._api = null;
    this._mqtt = new Map(); // did -> DreameMqtt, one broker connection per device
    this._tokenRefreshTimer = null;
    this._migrateRegion();
    this._initApi();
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

  /**
   * Log a diagnostic message. All levels go to console (visible via --remote).
   */
  sendDiagnostic(message, extra, level = 'info') {
    if (level === 'error' || level === 'fatal') this.error(`[DIAG] ${message}`);
    else this.log(`[DIAG] ${message}`);
  }

  /**
   * Log an error. Goes to console (visible via --remote).
   */
  sendError(err, extra, level = 'error') {
    this.error(`[DIAG:ERR] ${err.message || err}`);
  }

  _initApi() {
    const username = this.homey.settings.get('username');
    const password = this.homey.settings.get('password');

    if (username && password) {
      this._api = new DreameApi({ username, password, country: this.getRegion() });
      this._restoreSession();
      this._wireApi();
      this._scheduleTokenRefresh();
    }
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
      for (const client of this._mqtt.values()) {
        client.updateToken(tokens.accessToken);
      }
      this._scheduleTokenRefresh();
    };

    // The cloud rejected the credentials: stop all devices from retrying and ask for Repair
    this._api.onAuthFailure = (err) => {
      this.error(`[AUTH] ${err.kind || 'auth'}: ${err.message}`);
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
   * before the access token expires.
   */
  _scheduleTokenRefresh() {
    if (this._tokenRefreshTimer) this.homey.clearTimeout(this._tokenRefreshTimer);
    this._tokenRefreshTimer = null;
    const api = this._api;
    if (!api || !api.tokenExpiry || !api.refreshToken) return;
    const delay = Math.max(api.tokenExpiry - Date.now() - 10 * 60 * 1000, 60 * 1000);
    this._tokenRefreshTimer = this.homey.setTimeout(async () => {
      this._tokenRefreshTimer = null;
      try {
        await api.refreshAccessToken(); // reschedules via onTokenUpdate
      } catch (e) {
        this.error(`[TOKEN] Proactive refresh failed: ${e.message}`);
        if (!(e instanceof DreameApi.DreameAuthError)) {
          this._tokenRefreshTimer = this.homey.setTimeout(() => this._scheduleTokenRefresh(), 5 * 60 * 1000);
        }
      }
    }, delay);
  }

  /**
   * Get or create the MQTT client for one device.
   * Each connection subscribes to a single device topic, and connect() tears
   * down the previous connection — so a client shared between devices only
   * ever delivers updates for the device that connected last.
   */
  getMqtt(did) {
    let client = this._mqtt.get(did);
    if (!client) {
      const tag = `[${String(did).slice(-4)}]`;
      client = new DreameMqtt({ logger: (...args) => this.log(tag, ...args), did });
      this._mqtt.set(did, client);
    }
    return client;
  }

  releaseMqtt(did) {
    const client = this._mqtt.get(did);
    if (client) {
      client.disconnect();
      this._mqtt.delete(did);
    }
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

  /**
   * Get vacuum device data for settings page and widget.
   */
  getVacuumData() {
    const driver = this.homey.drivers.getDriver('vacuum');
    const devices = driver ? driver.getDevices() : [];
    return devices.map(d => this.getVacuumDataForDevice(d));
  }

  getVacuumDataForDevice(d) {
    const caps = {};
    for (const cap of d.getCapabilities()) {
      caps[cap] = d.getCapabilityValue(cap);
    }
    const result = {
      id: d.getData().id,
      name: d.getName(),
      rooms: d.getRooms(),
      capabilities: caps,
      store: {
        model: d.getStoreValue('model'),
        mapObjectName: d.getStoreValue('mapObjectName'),
      },
    };
    // Multi-floor metadata (only included when device supports it)
    if (d.isMultiFloor()) {
      result.isMultiFloor = true;
      result.currentMapId = d.getCurrentMapId();
      // Include per-floor rooms for settings display
      result.floors = d.getFloorList().map(f => ({
        ...f,
        rooms: d.getFloorRooms(f.mapId),
      }));
    }
    return result;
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
    const driver = this.homey.drivers.getDriver('vacuum');
    const devices = driver ? driver.getDevices() : [];
    if (!did) return devices[0] || null;
    return devices.find(d => d.getData().id === did || d.__id === did) || null;
  }

  /**
   * Get rendered map as RGBA pixel data + dimensions for a device.
   * Returns { width, height, pixels: base64-encoded RGBA, rooms: [...] } or null.
   */
  async getRenderedMap(did, colorScheme, mapId) {
    const device = await this._findVacuumDevice(did);
    if (!device) return null;

    // Always render from the active floor's cached map (flat store).
    // Settings page switches floor via switchFloor API before requesting render.
    const raw = device.getStoreValue('mapRawBase64');
    if (!raw) return null;

    const rooms = device.getRooms() || [];
    const model = device.getStoreValue('model') || '';
    return this._renderMapPixels(raw, rooms, model);
  }

  async getRobotPosition(did) {
    const device = await this._findVacuumDevice(did);
    if (!device) return null;
    return device.getRobotPosition();
  }

  /**
   * Get the AES-CBC IV for a given vacuum model.
   * Returns the 16-char IV string or null.
   */
  _getMapIv(model) {
    if (!model) return null;
    const suffix = model.replace('dreame.vacuum.', '');
    // Explicit non-default IVs, generated from Tasshack DEVICE_INFO (dev branch,
    // v2.0.0b25). Every model not listed here uses the default IV — including the
    // X60 family (r5089b/r5089u/r6001a/r9515*). Replaces the old prefix heuristics,
    // which mis-mapped e.g. r249x to the 3F family.
    const MODEL_IV = {
      r2243: '3F0ji4ufBMaH1ThM', r2312: '3F0ji4ufBMaH1ThM', r2312a: '3F0ji4ufBMaH1ThM', r2328: '3F0ji4ufBMaH1ThM', r2380: '3F0ji4ufBMaH1ThM', r2380r: '3F0ji4ufBMaH1ThM', r2388: '3F0ji4ufBMaH1ThM', r2422: '3F0ji4ufBMaH1ThM',
      r2422a: '3F0ji4ufBMaH1ThM', r2422b: '3F0ji4ufBMaH1ThM', r2422c: '3F0ji4ufBMaH1ThM', r2458a: '3F0ji4ufBMaH1ThM', r2458h: '3F0ji4ufBMaH1ThM', r2459a: '3F0ji4ufBMaH1ThM', r2459h: '3F0ji4ufBMaH1ThM', r2459k: '3F0ji4ufBMaH1ThM',
      r2459r: '3F0ji4ufBMaH1ThM', r2463r: '3F0ji4ufBMaH1ThM', r2478r: '3F0ji4ufBMaH1ThM', r2478v: '3F0ji4ufBMaH1ThM', r95239: '3F0ji4ufBMaH1ThM', r9523a: '3F0ji4ufBMaH1ThM', r9523b: '3F0ji4ufBMaH1ThM', r9523c: '3F0ji4ufBMaH1ThM',
      r9523h: '3F0ji4ufBMaH1ThM', r9523k: '3F0ji4ufBMaH1ThM', r9523t: '3F0ji4ufBMaH1ThM', r9523u: '3F0ji4ufBMaH1ThM',
      r2216o: '4sCv3Q2BtbWVBIB2',
      p2114a: '6PFiLPYMHLylp7RR', p2114o: '6PFiLPYMHLylp7RR',
      p2140: '8qnS9dqgT3CppGe1', p2140a: '8qnS9dqgT3CppGe1', p2140o: '8qnS9dqgT3CppGe1', p2140p: '8qnS9dqgT3CppGe1', p2140q: '8qnS9dqgT3CppGe1',
      r2251a: 'FmnfaI2pbem0k75t', r2251o: 'FmnfaI2pbem0k75t', r2257o: 'FmnfaI2pbem0k75t', r2317: 'FmnfaI2pbem0k75t', r2345a: 'FmnfaI2pbem0k75t', r2345h: 'FmnfaI2pbem0k75t', r2363: 'FmnfaI2pbem0k75t', r2363a: 'FmnfaI2pbem0k75t',
      r2363n: 'FmnfaI2pbem0k75t', r2364: 'FmnfaI2pbem0k75t', r23646: 'FmnfaI2pbem0k75t', r2364a: 'FmnfaI2pbem0k75t', r2382a: 'FmnfaI2pbem0k75t', r2382k: 'FmnfaI2pbem0k75t', r2382r: 'FmnfaI2pbem0k75t', r2383a: 'FmnfaI2pbem0k75t',
      r2383k: 'FmnfaI2pbem0k75t', r2386: 'FmnfaI2pbem0k75t', r2471: 'FmnfaI2pbem0k75t', r2563b: 'FmnfaI2pbem0k75t', r2563v: 'FmnfaI2pbem0k75t', r25642: 'FmnfaI2pbem0k75t', r2564b: 'FmnfaI2pbem0k75t', r2564s: 'FmnfaI2pbem0k75t',
      r2564z: 'FmnfaI2pbem0k75t', r2565a: 'FmnfaI2pbem0k75t', r2565v: 'FmnfaI2pbem0k75t', r2566a: 'FmnfaI2pbem0k75t', r2566h: 'FmnfaI2pbem0k75t', r53148: 'FmnfaI2pbem0k75t', r5314a: 'FmnfaI2pbem0k75t', r5314s: 'FmnfaI2pbem0k75t',
      r5314z: 'FmnfaI2pbem0k75t', r531ra: 'FmnfaI2pbem0k75t', r531rh: 'FmnfaI2pbem0k75t', r53456: 'FmnfaI2pbem0k75t', r5345b: 'FmnfaI2pbem0k75t', r5345e: 'FmnfaI2pbem0k75t', r54125: 'FmnfaI2pbem0k75t', r5412a: 'FmnfaI2pbem0k75t',
      r5412v: 'FmnfaI2pbem0k75t', r54136: 'FmnfaI2pbem0k75t', r5413a: 'FmnfaI2pbem0k75t', r5413v: 'FmnfaI2pbem0k75t', r63014: 'FmnfaI2pbem0k75t', r63015: 'FmnfaI2pbem0k75t', r63017: 'FmnfaI2pbem0k75t', r63018: 'FmnfaI2pbem0k75t',
      r6301a: 'FmnfaI2pbem0k75t', r6301h: 'FmnfaI2pbem0k75t', r6301r: 'FmnfaI2pbem0k75t', r6301v: 'FmnfaI2pbem0k75t', r64015: 'FmnfaI2pbem0k75t', r64016: 'FmnfaI2pbem0k75t', r6401c: 'FmnfaI2pbem0k75t', r6401k: 'FmnfaI2pbem0k75t',
      r6401r: 'FmnfaI2pbem0k75t', r6401v: 'FmnfaI2pbem0k75t', r95265: 'FmnfaI2pbem0k75t', r95266: 'FmnfaI2pbem0k75t', r95267: 'FmnfaI2pbem0k75t', r9526a: 'FmnfaI2pbem0k75t', r9526c: 'FmnfaI2pbem0k75t', r9526h: 'FmnfaI2pbem0k75t',
      r9526k: 'FmnfaI2pbem0k75t', r95275: 'FmnfaI2pbem0k75t', r95276: 'FmnfaI2pbem0k75t', r95277: 'FmnfaI2pbem0k75t', r95278: 'FmnfaI2pbem0k75t', r95279: 'FmnfaI2pbem0k75t', r9527a: 'FmnfaI2pbem0k75t', r9527f: 'FmnfaI2pbem0k75t',
      r9527v: 'FmnfaI2pbem0k75t', r9537a: 'FmnfaI2pbem0k75t', r9537h: 'FmnfaI2pbem0k75t', r95425: 'FmnfaI2pbem0k75t', r9542a: 'FmnfaI2pbem0k75t', r9542b: 'FmnfaI2pbem0k75t', r9542h: 'FmnfaI2pbem0k75t', r9542t: 'FmnfaI2pbem0k75t',
      r2210: 'OFULk9To37qRdXY3',
      p2149o: 'RNO4p35b2QKaovHC',
      r2211o: 'dndRQ3z8ACjDdDMo',
      r2250: 'nf3Zi2Mq8jD5AAOm',
      r2240: 'ojxGnogHfVuefVfx',
      r2209: 'qFKhvoAqRFTPfKN6',
      r2254: 'wRy05fYLQJMRH6Mj',
    };
    // Default IV for all other models (r2212+, r2253*, r2449*, X60 family, etc.)
    return MODEL_IV[suffix] || 'NRwnBj5FsNPgBNbT';
  }

  /**
   * Decode raw map data (base64, optionally AES-encrypted, zlib-compressed).
   * Returns { buf, width, height, dataJson } or null.
   */
  _decodeMapData(raw, model) {
    let mapStr = String(raw).replace(/_/g, '/').replace(/-/g, '+');
    let aesKey = null;
    if (mapStr.includes(',')) {
      const parts = mapStr.split(',');
      mapStr = parts[0];
      aesKey = parts[1];
    }

    let buf = Buffer.from(mapStr, 'base64');

    if (aesKey) {
      try {
        const keyHash = crypto.createHash('sha256').update(aesKey).digest('hex').substring(0, 32);
        const modelIv = this._getMapIv(model);
        const iv = modelIv ? Buffer.from(modelIv, 'utf8') : Buffer.alloc(16, 0);
        const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(keyHash, 'utf8'), iv);
        decipher.setAutoPadding(true);
        buf = Buffer.concat([decipher.update(buf), decipher.final()]);
      } catch (_) {
        buf = Buffer.from(mapStr, 'base64');
      }
    }

    try {
      buf = zlib.inflateSync(buf);
    } catch (_) {
      try { buf = zlib.inflateRawSync(buf); } catch (__) { return null; }
    }

    if (buf.length < MAP_HEADER_SIZE) return null;
    const width = buf.readInt16LE(19);
    const height = buf.readInt16LE(21);
    if (width <= 0 || height <= 0 || width > 4000 || height > 4000) return null;

    const imageSize = MAP_HEADER_SIZE + (width * height);
    let dataJson = {};
    if (buf.length > imageSize) {
      try { dataJson = JSON.parse(buf.slice(imageSize).toString('utf8')); } catch (_) {}
    }

    return { buf, width, height, dataJson };
  }

  /**
   * Get pixel type from raw pixel value, matching Tasshack's logic.
   * frame_map: pixel >> 2 for segment_id (63=wall, 62=floor, 61=unknown)
   * saved map: pixel & 0x3F for segment_id, bit 7 for wall+segment
   */
  _getPixelType(pixel, frameMap, savedMapStatus) {
    if (frameMap) {
      const segId = pixel >> 2;
      if (segId > 0 && segId < 64) {
        if (segId === 63) return { type: 'wall' };
        if (segId === 62) return { type: 'floor' };
        if (segId === 61) return { type: 'outside' };
        return { type: 'segment', id: segId };
      }
      const low = pixel & 0x03;
      if (low === 1 || low === 3) return { type: 'new_segment' };
      if (low === 2) return { type: 'wall' };
      return { type: 'outside' };
    }

    // Non-frame map (saved map / I-frame without fsm)
    const segId = pixel & 0x3F;
    if (pixel >> 7) {
      // High bit set: wall or segment with wall overlay
      if (segId > 0) return { type: 'segment', id: segId };
      return { type: 'wall' };
    }
    if (segId > 0) {
      if (savedMapStatus === 1 || savedMapStatus === 0) {
        if (segId === 1 || segId === 3) return { type: 'new_segment' };
        if (segId === 2) return { type: 'wall' };
        return { type: 'outside' };
      }
      return { type: 'segment', id: segId };
    }
    return { type: 'outside' };
  }

  _renderMapPixels(raw, rooms, model) {
    try {
      // Decode the outer map
      const outer = this._decodeMapData(raw, model);
      if (!outer) return null;

      const { dataJson } = outer;
      const frameMap = !!(dataJson.fsm && dataJson.fsm === 1);
      const savedMapStatus = dataJson.ris !== undefined ? dataJson.ris : -1;

      // Prefer the rism (saved map) if available - it has proper room segments
      let renderData = outer;
      let renderFrameMap = frameMap;
      let renderSavedMapStatus = savedMapStatus;

      if (dataJson.rism) {
        const saved = this._decodeMapData(dataJson.rism, model);
        if (saved && saved.width > 2 && saved.height > 2) {
          renderData = saved;
          renderFrameMap = !!(saved.dataJson.fsm && saved.dataJson.fsm === 1);
          renderSavedMapStatus = saved.dataJson.ris !== undefined ? saved.dataJson.ris : -1;
        }
      }

      const { buf, width, height } = renderData;
      const roomColorMap = {};
      rooms.forEach((r, i) => { roomColorMap[r.id] = i % SEGMENT_COLORS.length; });

      const rgba = Buffer.alloc(width * height * 4);
      // Track segment pixel positions for room label placement
      const segBounds = {};

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pi = MAP_HEADER_SIZE + (y * width + x);
          const px = buf[pi] || 0;
          const oi = ((height - 1 - y) * width + x) * 4;

          if (px === 0) continue; // Outside - transparent

          const pxType = this._getPixelType(px, renderFrameMap, renderSavedMapStatus);

          let col;
          switch (pxType.type) {
            case 'wall':
              col = WALL_COLOR;
              break;
            case 'floor':
              col = FLOOR_COLOR;
              break;
            case 'new_segment':
              col = NEW_SEGMENT_COLOR;
              break;
            case 'segment': {
              const colorIdx = roomColorMap[pxType.id] !== undefined
                ? roomColorMap[pxType.id]
                : (pxType.id - 1) % SEGMENT_COLORS.length;
              col = SEGMENT_COLORS[colorIdx];
              // Track bounds for room labels
              const flippedY = height - 1 - y;
              if (!segBounds[pxType.id]) segBounds[pxType.id] = { minX: x, maxX: x, minY: flippedY, maxY: flippedY, count: 0 };
              const b = segBounds[pxType.id];
              if (x < b.minX) b.minX = x;
              if (x > b.maxX) b.maxX = x;
              if (flippedY < b.minY) b.minY = flippedY;
              if (flippedY > b.maxY) b.maxY = flippedY;
              b.count++;
              break;
            }
            default:
              continue;
          }

          rgba[oi] = col[0]; rgba[oi + 1] = col[1]; rgba[oi + 2] = col[2]; rgba[oi + 3] = 255;
        }
      }

      // Build room label positions (center of each segment's bounding box)
      const roomLabels = [];
      for (const room of rooms) {
        const b = segBounds[room.id];
        if (b && b.count > 10) {
          roomLabels.push({
            id: room.id,
            name: room.name,
            x: Math.round((b.minX + b.maxX) / 2),
            y: Math.round((b.minY + b.maxY) / 2),
          });
        }
      }

      // Parse robot and charger positions + map metadata from header
      let robotPos = null;
      let chargerPos = null;
      let mapMeta = null;
      const headerBuf = renderData.buf;
      if (headerBuf.length >= MAP_HEADER_SIZE) {
        const gridSize = headerBuf.readInt16LE(17);
        const left = headerBuf.readInt16LE(23);
        const top = headerBuf.readInt16LE(25);
        const rX = headerBuf.readInt16LE(5);
        const rY = headerBuf.readInt16LE(7);
        const cX = headerBuf.readInt16LE(11);
        const cY = headerBuf.readInt16LE(13);
        if (gridSize > 0) {
          mapMeta = { gridSize, left, top };
        }
        if (rX !== 32767 && rY !== 32767 && gridSize > 0) {
          robotPos = {
            x: Math.round((rX - left) / gridSize),
            y: height - 1 - Math.round((rY - top) / gridSize),
          };
        }
        if (cX !== 32767 && cY !== 32767 && gridSize > 0) {
          chargerPos = {
            x: Math.round((cX - left) / gridSize),
            y: height - 1 - Math.round((cY - top) / gridSize),
          };
        }
      }

      return {
        width, height,
        pixels: rgba.toString('base64'),
        roomLabels,
        robotPos,
        chargerPos,
        mapMeta,
      };
    } catch (_) {
      return null;
    }
  }

  async onUninit() {
    if (this._tokenRefreshTimer) {
      this.homey.clearTimeout(this._tokenRefreshTimer);
      this._tokenRefreshTimer = null;
    }
    for (const client of this._mqtt.values()) {
      client.disconnect();
    }
    this._mqtt.clear();
  }

}

module.exports = DreameApp;
