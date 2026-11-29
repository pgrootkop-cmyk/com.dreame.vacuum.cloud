'use strict';

const crypto = require('crypto');

const PASSWORD_SALT = 'RAylYC%fmSKp7%Tq';
const BASIC_AUTH = 'ZHJlYW1lX2FwcHYxOkFQXmR2QHpAU1FZVnhOODg=';
const USER_AGENT = 'Dreame_Smarthome/2.1.9 (iPhone; iOS 18.4.1; Scale/3.00)';
// The legacy (b25) protocol sends this constant for China accounts
const CN_RLC = '1c80b3787b2266776bcdc481f37d8fa42ba10a30af81a6df-1';

const TOKEN_REFRESH_MARGIN_S = 300; // refresh when less than 5 minutes remain
const REQUEST_TIMEOUT_MS = 15000;
const MAP_DOWNLOAD_TIMEOUT_MS = 60000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
// After "wrong password", Dreame locks the account for ~15 min after 5 attempts. Never retry a
// rejected password login automatically sooner than this (one attempt per window cannot lock).
const WRONG_PASSWORD_COOLDOWN_MS = 30 * 60 * 1000;

// Dreame Home regions (Tasshack config_flow). 'de' is not a Dreame region (no DNS record).
const REGIONS = ['eu', 'us', 'sg', 'cn', 'ru', 'kr'];

// Properties whose values are large; each gets its own relay batch with at most 9 other
// properties (Tasshack types.py BULK_PROPERTIES, v2.0.2 fix for cloud error 80001).
const BULK_PROPERTY_KEYS = new Set(['2-51', '2-52', '2-53', '4-50', '4-48', '5-4', '4-22', '99-50', '3-3', '7-22', '10001-1']);
const MAX_BATCH = 15;
const MAX_BATCH_WITH_BULK = 10;

class DreameError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = this.constructor.name;
    Object.assign(this, details);
  }
}

/** The cloud rejected the credentials. Do not retry automatically. */
class DreameAuthError extends DreameError {}
/** Temporary failure (network, timeout, 5xx, 429). Safe to retry later. */
class DreameTransientError extends DreameError {}
/** The cloud or the robot rejected a command (e.g. 80001 robot offline, non-zero result code). */
class DreameCommandError extends DreameError {}

function normalizeRegion(region) {
  const r = String(region || '').trim().toLowerCase();
  if (r === 'de') return 'eu';
  return REGIONS.includes(r) ? r : 'eu';
}

function propKey(p) {
  return `${p.siid}-${p.piid}`;
}

/**
 * Split properties into relay batches: at most 15 per batch, and every bulk property in its
 * own batch with at most 9 normal properties.
 */
/** Cloud cache values are strings: numbers and booleans are converted, other text (JSON) is kept. */
function parseCloudValue(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return value;
}

function batchProperties(props) {
  const bulk = props.filter(p => BULK_PROPERTY_KEYS.has(propKey(p)));
  const normal = props.filter(p => !BULK_PROPERTY_KEYS.has(propKey(p)));
  const batches = [];
  for (const b of bulk) {
    batches.push([b, ...normal.splice(0, MAX_BATCH_WITH_BULK - 1)]);
  }
  while (normal.length) batches.push(normal.splice(0, MAX_BATCH));
  return batches;
}

/**
 * Turn a token-endpoint failure into a typed error with a user-facing message.
 * 401 limit_attempts_unauthorized "user password not match": wrong password (lockout after 5).
 * 400 invalid_user "username or password error": account unknown on this region's server.
 */
function classifyLoginFailure(status, data, region) {
  const error = (data && data.error) || '';
  const desc = (data && (data.error_description || data.message)) || '';
  const remains = data && data.remains !== undefined ? parseInt(data.remains, 10) : null;
  const details = { status, error, description: desc, remains, region };

  if (status === 401 || error === 'limit_attempts_unauthorized' || /password not match/i.test(desc)) {
    const locked = remains === 0;
    const msg = locked
      ? 'Too many failed logins: Dreame has locked this account for about 15 minutes. Wait, then try again with the correct password.'
      : 'Wrong password. If you signed up with Google or Apple, first set a password in the Dreame Home app (Profile > Settings > Account and Security).'
        + (Number.isInteger(remains) ? ` ${remains} attempt(s) left before Dreame locks the account for 15 minutes.` : '');
    return new DreameAuthError(msg, { ...details, kind: locked ? 'locked' : 'wrong_password' });
  }
  if (status === 400 || error === 'invalid_user') {
    return new DreameAuthError('This e-mail address is not known on the selected Dreame server region. Check the address, or pick another region (Asia-Pacific for Australia and Israel).',
      { ...details, kind: 'unknown_user' });
  }
  if (status === 403) {
    return new DreameAuthError(`Dreame refused the login (${desc || 'forbidden'}).`, { ...details, kind: 'forbidden' });
  }
  if (RETRYABLE_STATUS.has(status)) {
    return new DreameTransientError(`Dreame server unavailable (${status}). Try again later.`, details);
  }
  return new DreameAuthError(`Login failed (${status}${desc ? `: ${desc}` : ''}).`, { ...details, kind: 'other' });
}

class DreameApi {

  constructor({ username, password, country = 'eu' }) {
    this.username = String(username || '').trim();
    this.password = password;
    this.country = normalizeRegion(country);
    this.accessToken = null;
    this.refreshToken = null;
    this.tenantId = '000000';
    this.uid = null;
    this.region = this.country; // overwritten by the login response
    this.tokenExpiry = 0;
    this._authPromise = null; // single flight for login and refresh
    this._requestId = 0;
    this._failCount = 0;
    this._authFailure = null; // { error, at } latch after the cloud rejected the credentials
    this.onTokenUpdate = null;
    this.onAuthFailure = null;
    this.logger = null;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  _log(...args) {
    if (this.logger) this.logger(...args);
  }

  get baseUrl() {
    return `https://${this.country}.iot.dreame.tech:13267`;
  }

  /** The last login rejection, or null. Cleared by setCredentials(). */
  get authFailure() {
    return this._authFailure ? this._authFailure.error : null;
  }

  get isConnected() {
    return this._failCount < 5 && this.accessToken !== null && !this._authFailure;
  }

  _hashPassword(password) {
    return crypto.createHash('md5').update(String(password) + PASSWORD_SALT).digest('hex');
  }

  _nextRequestId() {
    this._requestId += 1;
    return this._requestId;
  }

  _commonHeaders() {
    const headers = {
      'Authorization': `Basic ${BASIC_AUTH}`,
      'Tenant-Id': this.tenantId,
      'User-Agent': USER_AGENT,
    };
    if (this.country === 'cn') headers['Dreame-Rlc'] = CN_RLC;
    return headers;
  }

  _authHeaders() {
    return {
      ...this._commonHeaders(),
      'Content-Type': 'application/json',
      'Dreame-Auth': this.accessToken,
    };
  }

  _notifyTokenUpdate() {
    if (this.onTokenUpdate) {
      try {
        this.onTokenUpdate({
          accessToken: this.accessToken,
          refreshToken: this.refreshToken,
          tokenExpiry: this.tokenExpiry,
          tenantId: this.tenantId,
          uid: this.uid,
          region: this.region,
        });
      } catch (e) {
        this._log(`[API] onTokenUpdate failed: ${e.message}`);
      }
    }
  }

  _applyTokenResponse(data) {
    this.accessToken = data.access_token;
    if (data.refresh_token) this.refreshToken = data.refresh_token;
    this.tenantId = data.tenant_id || this.tenantId;
    if (data.uid) this.uid = String(data.uid);
    if (data.region) this.region = String(data.region);
    this.tokenExpiry = Date.now() + ((parseInt(data.expires_in, 10) || 3600) * 1000);
    this._failCount = 0;
    this._authFailure = null;
    this._notifyTokenUpdate();
  }

  async _postToken(body) {
    let response;
    try {
      response = await fetch(`${this.baseUrl}/dreame-auth/oauth/token`, {
        method: 'POST',
        headers: {
          ...this._commonHeaders(),
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': '*/*',
          'Accept-Language': 'en-US;q=0.8',
          'Accept-Encoding': 'gzip, deflate',
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new DreameTransientError(`Cannot reach the Dreame server (${this.country}): ${err.cause ? err.cause.code || err.cause.message : err.message}`,
        { cause: err, region: this.country });
    }
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch (_) { /* non-JSON */ }
    return { status: response.status, ok: response.ok, data, text };
  }

  // ── Authentication ──────────────────────────────────────────────────────

  /**
   * Password login. Refuses (without contacting the cloud) while the credentials are latched as
   * rejected; pass { force: true } for an explicit user action (pairing, repair).
   */
  async login({ force = false } = {}) {
    if (!force) this._checkAuthLatch();
    if (this._authPromise) return this._authPromise;
    return this._singleFlight(() => this._doLogin());
  }

  /** Throw the latched auth error while automatic logins are not allowed. */
  _checkAuthLatch() {
    if (!this._authFailure) return;
    const { error, at } = this._authFailure;
    const coolingDown = error.kind !== 'wrong_password' && error.kind !== 'locked'
      ? true // unknown user / forbidden: only new credentials help
      : Date.now() - at < WRONG_PASSWORD_COOLDOWN_MS;
    if (coolingDown) throw error;
  }

  /** Run one login/refresh at a time; concurrent callers share the same promise. */
  async _singleFlight(fn) {
    const p = fn();
    this._authPromise = p;
    try {
      return await p;
    } finally {
      if (this._authPromise === p) this._authPromise = null;
    }
  }

  async _doLogin() {
    const body = new URLSearchParams({
      platform: 'IOS',
      scope: 'all',
      grant_type: 'password',
      username: this.username,
      password: this._hashPassword(this.password),
      type: 'account',
    }).toString();

    const res = await this._postToken(body);
    if (!res.ok || !res.data || !res.data.access_token) {
      const err = res.ok
        ? new DreameAuthError('Login failed: the Dreame server returned no access token.', { status: res.status, kind: 'other', region: this.country })
        : classifyLoginFailure(res.status, res.data, this.country);
      if (err instanceof DreameAuthError) {
        this._authFailure = { error: err, at: Date.now() };
        this.accessToken = null;
        if (this.onAuthFailure) {
          try { this.onAuthFailure(err); } catch (_) { /* ignore */ }
        }
      }
      throw err;
    }
    this._applyTokenResponse(res.data);
    return res.data;
  }

  /**
   * Refresh the access token. A rejected refresh token falls back to one password login; a
   * temporary failure keeps the refresh token and throws a transient error.
   */
  async refreshAccessToken() {
    if (this._authPromise) return this._authPromise;
    if (!this.refreshToken) return this.login();
    return this._singleFlight(() => this._doRefresh());
  }

  async _doRefresh() {
    const body = new URLSearchParams({
      platform: 'IOS',
      scope: 'all',
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
    }).toString();

    const res = await this._postToken(body);
    if (res.ok && res.data && res.data.access_token) {
      this._applyTokenResponse(res.data);
      return res.data;
    }
    if (RETRYABLE_STATUS.has(res.status)) {
      throw new DreameTransientError(`Token refresh failed (${res.status}), will retry later.`, { status: res.status });
    }
    // The refresh token itself was rejected (or a 200 without token): one password login,
    // inside the same single-flight promise (respecting the auth latch)
    this._log(`[API] Refresh token rejected (${res.status}), falling back to password login`);
    this.refreshToken = null;
    this._checkAuthLatch();
    return this._doLogin();
  }

  /** Make sure a valid access token is available (refresh first, password login if needed). */
  async ensureSession() {
    await this._ensureToken();
  }

  async _ensureToken() {
    if (this._authFailure && !this.accessToken) {
      return this.login(); // throws while latched
    }
    if (!this.accessToken) {
      if (this.refreshToken) {
        await this.refreshAccessToken();
      } else {
        await this.login();
      }
      return undefined;
    }
    if (Date.now() > this.tokenExpiry - (TOKEN_REFRESH_MARGIN_S * 1000)) {
      try {
        await this.refreshAccessToken();
      } catch (err) {
        // A transient refresh failure with a still-valid token is not fatal
        if (!(err instanceof DreameTransientError) || Date.now() >= this.tokenExpiry) throw err;
      }
    }
    return undefined;
  }

  // ── HTTP ────────────────────────────────────────────────────────────────

  /**
   * Authenticated JSON request with retries: network errors, timeouts and 429/5xx are retried
   * with backoff; a 401 refreshes the token once; other HTTP errors fail immediately.
   */
  async _request(path, body = null, { retries = 2, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    await this._ensureToken();
    const url = `${this.baseUrl}${path}`;
    let refreshed = false;
    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        await new Promise(r => setTimeout(r, Math.min(500 * (2 ** (attempt - 1)), 2000)));
      }
      let response;
      try {
        response = await fetch(url, {
          method: body ? 'POST' : 'GET',
          headers: this._authHeaders(),
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        lastError = new DreameTransientError(`Request failed: ${err.cause ? err.cause.code || err.cause.message : err.message}`, { cause: err, path });
        continue;
      }

      if (response.status === 401) {
        if (refreshed) {
          lastError = new DreameAuthError('Dreame rejected the session (401) after a token refresh.', { status: 401, kind: 'session', path });
          break;
        }
        refreshed = true;
        await this.refreshAccessToken();
        attempt--; // a 401 + refresh does not consume a retry
        continue;
      }
      if (RETRYABLE_STATUS.has(response.status)) {
        lastError = new DreameTransientError(`Dreame server error ${response.status}`, { status: response.status, path });
        continue;
      }
      if (!response.ok) {
        this._failCount += 1;
        throw new DreameCommandError(`API request failed: ${response.status} ${response.statusText}`, { status: response.status, path });
      }
      try {
        const data = await response.json();
        this._failCount = 0;
        return data;
      } catch (err) {
        lastError = new DreameTransientError(`Invalid response from Dreame (${err.message})`, { path });
      }
    }
    this._failCount += 1;
    throw lastError || new DreameTransientError('Request failed', { path });
  }

  // ── Devices ─────────────────────────────────────────────────────────────

  async getDevices() {
    const data = await this._request('/dreame-user-iot/iotuserbind/device/listV2', {});
    const result = data.data || data.result || {};
    if (Array.isArray(result)) return result;
    if (result.page && result.page.records) return result.page.records;
    if (result.records) return result.records;
    return [];
  }

  async getDeviceInfo(did) {
    const data = await this._request('/dreame-user-iot/iotuserbind/device/info', { did: String(did) });
    return data.data || data.result || {};
  }

  /** OTC info (firmware version "fw_ver"), merged into the device info by Tasshack. */
  async getDeviceOtcInfo(did) {
    const data = await this._request('/dreame-user-iot/iotstatus/devOTCInfo', { did: String(did) }, { retries: 0 });
    const d = data.data || data.result || {};
    return (d.otcInfo && d.otcInfo.params) || {};
  }

  _relayPath(bindDomain) {
    const host = bindDomain ? String(bindDomain).split('.')[0] : '';
    return `/dreame-iot-com${host ? `-${host}` : ''}/device/sendCommand`;
  }

  /**
   * Send a MIoT command through the cloud relay. Returns the relay's `data` object
   * ({ id, result, ... }). Throws DreameCommandError when the cloud reports a failure
   * (e.g. 80001: robot offline / command timed out) or returns no result.
   */
  async sendCommand(did, bindDomain, method, params, { retryEmpty = true } = {}) {
    const reqId = this._nextRequestId();
    const body = {
      did: String(did),
      id: reqId,
      data: {
        did: String(did), id: reqId, method, params,
      },
    };
    const data = await this._request(this._relayPath(bindDomain), body);

    const payload = data && data.data;
    if (!payload || payload.result === undefined || payload.result === null) {
      if (data && data.success === true && retryEmpty) {
        // Success without data: retry once (Tasshack protocol.send)
        return this.sendCommand(did, bindDomain, method, params, { retryEmpty: false });
      }
      const code = data && data.code;
      const msg = data && (data.msg || data.message);
      if (code === 80001) {
        throw new DreameCommandError('The vacuum did not respond (offline, asleep or busy).', { code, method });
      }
      throw new DreameCommandError(`Command ${method} failed${code !== undefined ? ` (${code}${msg ? `: ${msg}` : ''})` : ''}`, { code, method });
    }
    return payload;
  }

  /**
   * Read properties from the cloud cache (does NOT relay to the robot; safe while cleaning).
   * Results keep their `code` (non-zero = not in the cache).
   */
  /**
   * Read properties from the cloud cache (no robot round-trip). `keys` must be a comma-separated
   * "siid.piid" string (Dreame app, Tasshack); an array returns an empty list. Answers look like
   * [{ key: '2.1', value: '21', updateDate: 1795898827508 }] with string values. Keys without a
   * cached value are returned with code -1, like a relay miss.
   * @returns {Promise<Array<{siid:number, piid:number, value?:any, code:number, updatedAt?:number|null}>>}
   */
  async getPropertiesFromCloud(did, props) {
    const all = [];
    for (let i = 0; i < props.length; i += MAX_BATCH) {
      const batch = props.slice(i, i + MAX_BATCH);
      const keys = batch.map(p => `${p.siid}.${p.piid}`).join(',');
      const data = await this._request('/dreame-user-iot/iotstatus/props', { did: String(did), keys });
      const results = Array.isArray(data.data) ? data.data : [];
      const answered = new Set();
      for (const r of results) {
        const [siid, piid] = String((r && r.key) || '').split('.').map(Number);
        if (!Number.isInteger(siid) || !Number.isInteger(piid)) continue;
        answered.add(`${siid}.${piid}`);
        all.push({
          siid, piid, value: parseCloudValue(r.value), code: 0, updatedAt: Number(r.updateDate) || null,
        });
      }
      for (const p of batch) {
        if (!answered.has(`${p.siid}.${p.piid}`)) all.push({ siid: p.siid, piid: p.piid, code: -1 });
      }
    }
    return all;
  }

  /**
   * Read properties from the robot through the relay. Throws when a batch fails, so callers
   * never mistake "robot offline" for "property unsupported".
   */
  async getProperties(did, bindDomain, props) {
    const all = [];
    for (const batch of batchProperties(props)) {
      const params = batch.map(p => ({ did: String(did), siid: p.siid, piid: p.piid }));
      const payload = await this.sendCommand(did, bindDomain, 'get_properties', params);
      if (!Array.isArray(payload.result)) {
        throw new DreameCommandError('get_properties returned no property list', { method: 'get_properties' });
      }
      all.push(...payload.result);
    }
    return all;
  }

  /** Write properties. Throws when the robot rejects any of them. */
  async setProperties(did, bindDomain, props) {
    const params = props.map(p => ({
      did: String(did), siid: p.siid, piid: p.piid, value: p.value,
    }));
    const payload = await this.sendCommand(did, bindDomain, 'set_properties', params);
    const results = Array.isArray(payload.result) ? payload.result : [];
    const failed = results.filter(r => r && r.code !== undefined && r.code !== 0);
    if (failed.length > 0) {
      const f = failed[0];
      throw new DreameCommandError(`The vacuum rejected setting ${f.siid}-${f.piid} (code ${f.code})`, { code: f.code, results });
    }
    return results;
  }

  /** Call an action. Returns the result ({ code, out? }). Throws when code !== 0. */
  async callAction(did, bindDomain, siid, aiid, inParams = []) {
    const params = {
      did: String(did), siid, aiid, in: inParams,
    };
    const payload = await this.sendCommand(did, bindDomain, 'action', params);
    const result = payload.result;
    if (result && typeof result === 'object' && result.code !== undefined && result.code !== 0) {
      throw new DreameCommandError(`The vacuum rejected action ${siid}-${aiid} (code ${result.code})`, { code: result.code, siid, aiid });
    }
    return result;
  }

  // ── Map files ───────────────────────────────────────────────────────────

  /**
   * Download a map file from Dreame cloud storage.
   * @param {string} did
   * @param {string} objectName e.g. "ali_dreame/ZI944993/790067509/0" (without the ",key" suffix)
   * @param {string} model
   * @param {string} [masterUid] device owner uid (for the Oss1d endpoint)
   * @returns {Promise<Buffer>}
   */
  async getMapData(did, objectName, model, masterUid) {
    await this._ensureToken();
    const endpoints = [
      { path: '/dreame-user-iot/iotfile/getDownloadUrl', body: { did: String(did), model: model || '', filename: objectName, region: this.country } },
      { path: '/dreame-user-iot/iotfile/getOss1dDownloadUrl', body: { did: String(did), uid: masterUid || this.uid || '', model: model || '', filename: objectName, region: this.country } },
    ];

    let lastError = null;
    for (const ep of endpoints) {
      try {
        const data = await this._request(ep.path, ep.body, { retries: 1 });
        let downloadUrl = null;
        if (data.data && typeof data.data === 'string' && data.data.startsWith('http')) downloadUrl = data.data;
        else if (data.data && data.data.url) downloadUrl = data.data.url;
        if (!downloadUrl) {
          lastError = new DreameCommandError(`${ep.path}: no download URL (${data.code || ''} ${data.msg || ''})`);
          continue;
        }
        const mapResponse = await fetch(downloadUrl, { signal: AbortSignal.timeout(MAP_DOWNLOAD_TIMEOUT_MS) });
        if (!mapResponse.ok) {
          lastError = new DreameTransientError(`Map download failed: ${mapResponse.status}`);
          continue;
        }
        return Buffer.from(await mapResponse.arrayBuffer());
      } catch (e) {
        lastError = e;
        this._log(`[MAP-API] ${ep.path} failed: ${e.message}`);
      }
    }
    throw lastError || new Error('All map download endpoints failed');
  }

  // ── Credentials ─────────────────────────────────────────────────────────

  setCredentials({ username, password, country }) {
    this.username = String(username || '').trim();
    this.password = password;
    this.country = normalizeRegion(country || this.country);
    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiry = 0;
    this.uid = null;
    this.region = this.country;
    this.tenantId = '000000';
    this._failCount = 0;
    this._authFailure = null;
  }

  /** Copy a logged-in session from another instance (e.g. the pairing login). */
  adoptSession(other) {
    this.accessToken = other.accessToken;
    this.refreshToken = other.refreshToken;
    this.tokenExpiry = other.tokenExpiry;
    this.tenantId = other.tenantId;
    this.uid = other.uid;
    this.region = other.region;
    this._failCount = 0;
    this._authFailure = null;
    this._notifyTokenUpdate();
  }
}

DreameApi.REGIONS = REGIONS;
DreameApi.normalizeRegion = normalizeRegion;
DreameApi.batchProperties = batchProperties;
DreameApi.classifyLoginFailure = classifyLoginFailure;
DreameApi.DreameError = DreameError;
DreameApi.DreameAuthError = DreameAuthError;
DreameApi.DreameTransientError = DreameTransientError;
DreameApi.DreameCommandError = DreameCommandError;

DreameApi.parseCloudValue = parseCloudValue;
module.exports = DreameApi;
