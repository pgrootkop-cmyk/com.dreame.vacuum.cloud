'use strict';

const mqtt = require('mqtt');
const crypto = require('crypto');
const EventEmitter = require('events');

const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_BASE_MS = 10000;
const RECONNECT_MAX_MS = 300000;
const CONNECT_TIMEOUT_MS = 15000;
const CONNECT_GUARD_MS = 25000; // hard upper bound for one connect attempt
// Connected (and subscribed) this long before the reconnect counter starts over: a broker that
// accepts the CONNECT and then drops the connection still reaches the attempt cap
const STABLE_CONNECTION_MS = 60000;

// Dreame's private MQTT root certificate (subject/issuer "GlobalSign Root CA", but NOT the
// public GlobalSign root). Shipped in the Dreamehome app as assets/cert/cacert.pem and pinned
// by Tasshack/dreame-vacuum v2.0.3 (protocol.py:46-63). Every regional broker chains to it,
// because the official app pins it too.
// SHA-256 fingerprint: 6D:B9:EA:84:C7:E4:C9:AE:C6:92:CD:54:0F:F5:23:81:F5:E3:7D:AE:47:DF:8E:BE:B9:48:A4:46:1A:EA:E4:25
const DREAME_MQTT_ROOT_CA = `-----BEGIN CERTIFICATE-----
MIIDDzCCAfegAwIBAgIJAPvMK3fFXUEgMA0GCSqGSIb3DQEBCwUAMB0xGzAZBgNV
BAMMEkdsb2JhbFNpZ24gUm9vdCBDQTAgFw02OTEyMzExNjAwMDBaGA8yOTY5MDUw
MjE2MDAwMFowHTEbMBkGA1UEAwwSR2xvYmFsU2lnbiBSb290IENBMIIBIjANBgkq
hkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtdVI+1rZpIpB8YlmnzWFnvJyGzlBbxEh
RwgSanox6OypwX27htEFFJzMxz5YGv9nABm3b3SUB+0zcAkJYw/Q9lZoT1w0m9Cr
5KJMxofpD8JjsZWFE5hvJ5NIyRS4tOgimGsIfvHGMzihZ9sLnq7kBtX7u5hIv/A5
eSvifaroS2NombTFMQrV6ZNIvpFALbMUbp02+mexm7P59c7OzJVupQAWJSFOepIu
UwhyYLe1oR/HTiKcIuzDSp49QxhSNYuLpSUOYo/YU4GTMoKEhXD7u+AyeOzuHrnV
H7+/U7TlXFtMkyt+ZwQw+s8+/jzi4v9jG5XL82uVbr2FN0EC0PEhrwIDAQABo1Aw
TjAdBgNVHQ4EFgQUQXiLQz2aun8vl2Hy1RCja8nZ4qMwHwYDVR0jBBgwFoAUQXiL
Qz2aun8vl2Hy1RCja8nZ4qMwDAYDVR0TBAUwAwEB/zANBgkqhkiG9w0BAQsFAAOC
AQEAaAuVj1RNRRXfV7wk2VtLr6aKPoi7mlG9OSijHxAbmwV1KMyGR6gUpqToBpe/
xQN+AjJK1Unex0hkN7+RZhpe8ajWqtniZ+oq9Xd+be0JW2KqZmA18r5arJj4DiCt
Asa557/RNxuiIMc/uwvPtVq2C9uPX562esS02e2bRODH+l+aKcFzeCKotccJGej7
NrfwypYpmoqrwko/4pe9cMBc3O1CLl2ZYy+YreHMFitmL6xGnC4a6HuTcZgK/ntj
zewB8u+e2dMQwnBclahtLtb8oMmCHCWlgMTVU1MrjlWldvULalpMnIE5gsHKNXeC
z0PJitlGIfun4TuQQhVCf5B2aA==
-----END CERTIFICATE-----
`;

const TLS_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID', 'CERT_SIGNATURE_FAILURE', 'CERT_UNTRUSTED', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function isAuthError(err) {
  const msg = String((err && err.message) || '').toLowerCase();
  const code = err && err.code;
  return msg.includes('not authorized') || msg.includes('bad user') || code === 4 || code === 5;
}

/**
 * Broker host and port for a device. KR devices report a 10100.mt.kr host that does not
 * resolve in DNS; the working broker is 10000.mt.kr (Tasshack protocol.py:1136-1137).
 */
function brokerFor(bindDomain, country) {
  const [rawHost, portStr] = String(bindDomain || '').split(':');
  let host = rawHost;
  if (country === 'kr' && host) host = host.replace('10100', '10000');
  return { host, port: parseInt(portStr, 10) || 8883 };
}

/**
 * Topics a device publishes on. The topic uses the device OWNER's uid (masterUid), which differs
 * from the logged-in uid for shared devices (Tasshack protocol.py:1058-1070). KR devices still
 * publish on the SG topic until Dreame updates their firmware, so subscribe to both.
 */
function topicsFor({ did, uid, masterUid, model, country, region }) {
  const owner = masterUid || uid;
  const countries = new Set([country]);
  if (region && region !== country) countries.add(region);
  if (country === 'kr' || region === 'kr') countries.add('sg');
  return [...countries].filter(Boolean).map(c => `/status/${did}/${owner}/${model}/${c}/`);
}

/**
 * MQTT client for ONE Dreame device (one broker connection per device, like Tasshack).
 *
 * Emits:
 *   'properties' (did, params) - properties_changed push from the device
 *   'message' (data)           - any other device message
 *   'connected'                - broker connection established and topics subscribed
 *   'disconnected'             - broker connection lost
 *   'auth_error' (err)         - broker refused the token (expired/invalid); the next attempt
 *                                is backed off like any other failure
 *   'gave_up'                  - max reconnect attempts reached
 * A listener that throws is logged; it never escapes into mqtt.js (that would crash the app).
 */
class DreameMqtt extends EventEmitter {

  /**
   * @param {{ logger?: Function, did?: string, connectAsync?: Function }} [opts] connectAsync
   *   replaces mqtt.connectAsync (tests)
   */
  constructor({ logger, did, connectAsync } = {}) {
    super();
    this._connectAsync = connectAsync || ((url, opts, allowRetries) => mqtt.connectAsync(url, opts, allowRetries));
    // Safety net: an 'error' event without listener would crash the app process
    this.on('error', () => {});
    this._log = logger || (() => {});
    this._did = did ? String(did) : '';
    this._client = null;
    this._clientId = 0; // monotonic id: events of superseded clients are ignored
    this._connected = false;
    this._connecting = null; // in-flight connect promise (connects are serialised)
    this._reconnectTimer = null;
    this._stableTimer = null;
    this._config = null;
    this._reconnectAttempts = 0;
    this._authRefusedUntil = 0; // after a token refusal: end of the backoff before the next attempt
    this._stopped = false;
    this._lastMessageAt = 0;
    this._topics = [];
    // Stable client id for this device instance: a reconnect takes over the previous session
    // on the broker instead of leaving an orphan behind (Tasshack uses a stable id too).
    this._mqttClientId = `p_${crypto.createHash('md5')
      .update(`${this._did}mqtt${crypto.randomBytes(16).toString('hex')}`).digest('hex')}`;
  }

  get connected() {
    return this._connected;
  }

  /** Epoch ms of the last message received on any subscribed topic (0 = never). */
  get lastMessageAt() {
    return this._lastMessageAt;
  }

  get topics() {
    return [...this._topics];
  }

  /**
   * Connect (or reconnect) to the broker. Calls are serialised; a call made while another
   * connect is in flight runs after it, with the newest config.
   * @param {Object} opts { uid, accessToken, bindDomain, did, model, country, region?, masterUid? }
   */
  connect(opts) {
    this._config = { ...(this._config || {}), ...opts };
    this._stopped = false;
    const run = () => this._doConnect();
    this._connecting = (this._connecting || Promise.resolve()).then(run, run);
    const current = this._connecting;
    // Clear the chain marker once the newest attempt settles
    current.finally(() => { if (this._connecting === current) this._connecting = null; }).catch(() => {});
    // Whoever started this attempt, a refused token backs off before the next one. Runs after
    // the marker is cleared and before the caller's own handler (which may refresh the token).
    current.catch((err) => { if (isAuthError(err)) this._onAuthRefused(); });
    return current;
  }

  async _doConnect() {
    const cfg = this._config;
    if (this._stopped || !cfg) return;
    const {
      uid, accessToken, bindDomain, did, model,
    } = cfg;
    if (!uid || !accessToken || !bindDomain || !did || !model) {
      throw new Error('MQTT connect requires uid, accessToken, bindDomain, did and model');
    }

    this._destroyClient();
    this._cancelReconnect();

    const { host, port } = brokerFor(bindDomain, cfg.country);
    const topics = topicsFor(cfg);
    const myClientId = ++this._clientId;

    const mqttOpts = {
      clientId: this._mqttClientId,
      username: String(uid),
      password: accessToken,
      reconnectPeriod: 0, // reconnects are handled here, with backoff
      connectTimeout: CONNECT_TIMEOUT_MS,
      keepalive: 60,
      clean: true,
      protocolVersion: 4,
      // Verify the broker chain against Dreame's pinned private root. The broker certificates
      // are not issued for the broker hostnames, so (like Tasshack and the Dreame app) only the
      // chain is verified, not the hostname.
      ca: [DREAME_MQTT_ROOT_CA],
      rejectUnauthorized: true,
      checkServerIdentity: () => undefined,
      servername: host,
    };

    // allowRetries=false: reject on a clean socket close before CONNACK instead of hanging
    // forever (mqtt@5 settles connectAsync only on connect/end/error otherwise).
    let guardTimer = null;
    const client = await Promise.race([
      this._connectAsync(`mqtts://${host}:${port}`, mqttOpts, false),
      new Promise((_, reject) => {
        guardTimer = setTimeout(() => reject(new Error('MQTT connect timed out')), CONNECT_GUARD_MS);
      }),
    ]).finally(() => clearTimeout(guardTimer));

    // A newer connect or a disconnect() happened while this one was in flight: discard it
    if (myClientId !== this._clientId || this._stopped) {
      try { client.end(true); } catch (_) { /* ignore */ }
      return;
    }

    this._client = client;
    this._connected = true;
    this._topics = topics;

    client.on('message', (topic, payload) => {
      if (myClientId !== this._clientId) return;
      this._lastMessageAt = Date.now();
      try {
        this._handleMessage(topic, payload);
      } catch (err) {
        this._log(`[MQTT] Message handling failed: ${err && err.message}`);
      }
    });

    client.on('error', (err) => {
      if (myClientId !== this._clientId) return;
      this._log(`[MQTT] Error: ${err.message}`);
      if (isAuthError(err)) {
        // The 'close' that follows schedules the reconnect with this backoff
        this._authRefusedUntil = Date.now() + this._backoffDelay();
        this._safeEmit('auth_error', err);
      }
      // Other errors are followed by 'close', which schedules the reconnect
    });

    client.on('close', () => {
      if (myClientId !== this._clientId) return; // superseded client
      this._clearStableTimer();
      const wasConnected = this._connected;
      this._connected = false;
      if (wasConnected) this._safeEmit('disconnected');
      if (!this._stopped) this._scheduleReconnect();
    });

    client.on('offline', () => {
      if (myClientId !== this._clientId) return;
      this._connected = false;
    });

    // mqtt.js takes a topic string, an array of topic strings or a { topic: { qos } } map
    let granted;
    try {
      granted = await client.subscribeAsync(topics, { qos: 0 });
    } catch (err) {
      if (myClientId !== this._clientId) return;
      // Connected without subscriptions looks healthy but receives nothing: start over
      this._destroyClient();
      throw new Error(`MQTT subscribe failed: ${err.message}`);
    }
    if (myClientId !== this._clientId) return;
    const refused = (granted || []).filter(g => g && g.qos === 128).map(g => g.topic);
    if (refused.length > 0) this._log(`[MQTT] Subscription refused by broker: ${refused.join(' ')}`);
    this._log(`[MQTT] Connected to ${host}:${port}, topics: ${topics.join(' ')}`);
    this._authRefusedUntil = 0;
    this._startStableTimer(myClientId);
    this._safeEmit('connected');
  }

  /**
   * New access token (after refresh or login). The token is only used when connecting, so an
   * established connection is kept. A disconnected client reconnects right away, except while
   * it backs off after the broker refused the previous token: the attempt that is already
   * scheduled uses the new token. (Reconnecting at once made a refresh -> refused -> refresh
   * loop without backoff.) The attempt counter is not reset here; see _startStableTimer.
   */
  updateToken(accessToken) {
    if (!this._config) return;
    this._config.accessToken = accessToken;
    if (this._stopped || this._connected || this._connecting) return;
    if (Date.now() < this._authRefusedUntil) return;
    this._cancelReconnect();
    this.connect({}).catch(e => this._handleConnectError(e));
  }

  /** Update device-specific settings used for the topic (e.g. masterUid learned later). */
  updateConfig(partial) {
    this._config = { ...(this._config || {}), ...partial };
  }

  disconnect() {
    this._stopped = true;
    this._authRefusedUntil = 0;
    this._cancelReconnect();
    this._destroyClient();
  }

  _destroyClient() {
    // Bump the id first so events from the old client (including its 'close') are ignored
    this._clientId++;
    this._connected = false;
    this._clearStableTimer();
    if (this._client) {
      const old = this._client;
      this._client = null;
      try { old.end(true); } catch (_) { /* ignore errors during force-close */ }
    }
  }

  _cancelReconnect() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  /** Delay before the next reconnect attempt: 10s, 20s, 40s, 80s, ... max 300s. */
  _backoffDelay() {
    return Math.min(RECONNECT_BASE_MS * (2 ** this._reconnectAttempts), RECONNECT_MAX_MS);
  }

  /** The reconnect counter starts over only once a connection has been up for a while. */
  _startStableTimer(myClientId) {
    this._clearStableTimer();
    this._stableTimer = setTimeout(() => {
      this._stableTimer = null;
      if (myClientId === this._clientId && this._connected) this._reconnectAttempts = 0;
    }, STABLE_CONNECTION_MS);
  }

  _clearStableTimer() {
    if (this._stableTimer) {
      clearTimeout(this._stableTimer);
      this._stableTimer = null;
    }
  }

  /**
   * The broker refused the token (CONNACK 4/5): schedule the next attempt with the normal
   * backoff, which also counts towards the attempt cap. Until it runs, updateToken() only
   * stores a new token.
   */
  _onAuthRefused() {
    this._connected = false;
    if (this._stopped) return;
    this._authRefusedUntil = Date.now() + this._backoffDelay();
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (this._reconnectTimer || this._stopped || this._connecting) return;

    if (this._reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this._log(`[MQTT] Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached, giving up`);
      this._stopped = true;
      this._safeEmit('gave_up');
      return;
    }

    const delay = this._backoffDelay();
    this._reconnectAttempts++;
    this._log(`[MQTT] Reconnect attempt ${this._reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} in ${delay / 1000}s`);

    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (!this._connected && !this._stopped && this._config) {
        this.connect({}).catch(e => this._handleConnectError(e));
      }
    }, delay);
  }

  /**
   * Handle a rejected connect() made by the reconnect machinery (or by callers that opt in).
   * Auth errors are reported to the owner (which refreshes the token); every failure backs off
   * (for auth errors connect() has already scheduled the attempt).
   */
  _handleConnectError(err) {
    this._connected = false;
    const code = err && err.code;
    if (isAuthError(err)) {
      this._log('[MQTT] Broker refused the access token');
      this._safeEmit('auth_error', err);
    } else if (TLS_ERROR_CODES.has(code)) {
      this._log(`[MQTT] TLS certificate verification failed (${code}): ${err.message}`);
    } else {
      this._log(`[MQTT] Connect failed: ${err && err.message}`);
    }
    if (!this._stopped) this._scheduleReconnect();
  }

  /**
   * Emit to the owner's listeners, each isolated. These events are emitted from mqtt.js
   * callbacks: an exception escaping from a listener is uncaught there and crashes the app.
   */
  _safeEmit(event, ...args) {
    for (const listener of this.rawListeners(event)) {
      try {
        listener.apply(this, args);
      } catch (err) {
        this._log(`[MQTT] '${event}' listener failed: ${err && err.message}`);
      }
    }
  }

  _handleMessage(topic, payload) {
    let msg;
    try {
      msg = JSON.parse(String(payload));
    } catch (e) {
      this._log(`[MQTT] Message parse error: ${e.message}`);
      return;
    }
    const data = (msg && msg.data) || msg;
    if (!data || typeof data !== 'object') return;
    if (data.method === 'properties_changed' && Array.isArray(data.params)) {
      // Route by the did in the topic (/status/<did>/...), falling back to the params
      const topicDid = String(topic || '').split('/')[2];
      const did = topicDid || (data.params[0] && data.params[0].did) || this._did;
      this._safeEmit('properties', String(did), data.params);
    } else if (data.method) {
      this._safeEmit('message', data);
    }
  }
}

DreameMqtt.brokerFor = brokerFor;
DreameMqtt.topicsFor = topicsFor;
DreameMqtt.isAuthError = isAuthError;
DreameMqtt.DREAME_MQTT_ROOT_CA = DREAME_MQTT_ROOT_CA;

module.exports = DreameMqtt;
