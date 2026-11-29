'use strict';

// Minimal Homey SDK3 stub to drive drivers/vacuum/device.js without a Homey (adapted from the
// v1.1.0 review harness). Not a test file itself: required by test/device-*.test.js.
const path = require('path');
const Module = require('module');

class StubDevice {

  constructor({
    data = { id: '123' }, store = {}, settings = {}, caps = {},
  } = {}) {
    this.__data = data;
    this.__store = { ...store };
    this.__settings = { ...settings };
    this.__caps = { ...caps }; // id -> value
    this.__listeners = {};
    this.__available = true;
    this.capLog = [];
    this.storeLog = [];
    this.logs = [];
  }

  getData() { return this.__data; }

  getStoreValue(k) { return this.__store[k]; }

  async setStoreValue(k, v) {
    this.storeLog.push([k, v]);
    this.__store[k] = v;
  }

  async unsetStoreValue(k) {
    this.storeLog.push([k, undefined]);
    delete this.__store[k];
  }

  getSetting(k) { return this.__settings[k]; }

  async setSettings(s) { Object.assign(this.__settings, s); }

  hasCapability(c) { return Object.prototype.hasOwnProperty.call(this.__caps, c); }

  async addCapability(c) { if (!this.hasCapability(c)) this.__caps[c] = null; }

  async removeCapability(c) { delete this.__caps[c]; }

  getCapabilityValue(c) {
    if (!this.hasCapability(c)) throw new Error(`Invalid Capability: ${c}`);
    return this.__caps[c];
  }

  async setCapabilityValue(c, v) {
    if (!this.hasCapability(c)) throw new Error(`Invalid Capability: ${c}`);
    this.capLog.push([c, v]);
    this.__caps[c] = v;
  }

  async setCapabilityOptions() {}

  registerCapabilityListener(c, fn) { this.__listeners[c] = fn; }

  log(...a) { this.logs.push(a.join(' ')); }

  error(...a) { this.logs.push(`ERR ${a.join(' ')}`); }

  getAvailable() { return this.__available; }

  async setAvailable() { this.__available = true; }

  async setUnavailable() { this.__available = false; }

}

function loadDevice() {
  const originalLoad = Module._load;
  Module._load = function load(request, ...rest) {
    if (request === 'homey') return { Device: StubDevice, Driver: class {}, App: class {} };
    return originalLoad.call(this, request, ...rest);
  };
  try {
    return require(path.join(__dirname, '..', 'drivers/vacuum/device.js'));
  } finally {
    Module._load = originalLoad;
  }
}

/** Homey runtime stub: timers are recorded (never run by themselves), triggers are collected. */
function makeHomey({ api, mqtt = null } = {}) {
  const timers = [];
  const triggers = [];
  const calls = [];
  const homey = {
    platform: 'cloud',
    setTimeout: (fn, ms) => { const t = { fn, ms, kind: 'timeout' }; timers.push(t); return t; },
    setInterval: (fn, ms) => { const t = { fn, ms, kind: 'interval' }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    clearInterval: (t) => { if (t) t.cleared = true; },
    i18n: { getLanguage: () => 'en' },
    flow: {
      getDeviceTriggerCard: id => ({ trigger: async (dev, tokens, state) => { triggers.push({ id, tokens, state }); } }),
    },
    app: {
      getApi: () => api,
      getMqtt: (did) => { calls.push(['getMqtt', did]); return mqtt; },
      getRegion: () => 'eu',
      releaseMqtt: (did) => { calls.push(['releaseMqtt', did]); },
      changeRegion: async () => {},
    },
  };
  return {
    homey, timers, triggers, calls,
  };
}

/**
 * API stub. `cloud` holds cloud-cache values and `cloudAt` their updatedAt (default: an hour
 * ago); setCloud() changes values like the cloud does when the robot reports. `relay` answers
 * relay reads.
 */
function makeApi({
  cloud = {}, relay = {}, failActions = false, failSet = false, withUpdatedAt = true, authFailure = null,
} = {}) {
  const calls = [];
  const T0 = Date.now() - 60 * 60 * 1000;
  const cloudAt = Object.fromEntries(Object.keys(cloud).map(k => [k, T0]));
  const answer = (src, props, times) => props.map((p) => {
    const k = `${p.siid}-${p.piid}`;
    if (!Object.prototype.hasOwnProperty.call(src, k)) return { siid: p.siid, piid: p.piid, code: -1 };
    const r = {
      siid: p.siid, piid: p.piid, code: 0, value: src[k],
    };
    if (times) r.updatedAt = times[k] || T0;
    return r;
  });
  const api = {
    calls,
    cloud,
    cloudAt,
    relay,
    failActions,
    failSet,
    authFailure,
    uid: 'u',
    accessToken: 't',
    refreshes: 0,
    setCloud(values, at = Date.now()) {
      for (const [k, v] of Object.entries(values)) {
        cloud[k] = v;
        cloudAt[k] = at;
      }
    },
    async ensureSession() {},
    async login() {},
    async refreshAccessToken() { api.refreshes++; },
    async getDeviceInfo() { return { bindDomain: 'bd', masterUid: 'm' }; },
    async getDeviceOtcInfo() { return {}; },
    async getPropertiesFromCloud(did, props) {
      calls.push(['cloud', props.map(p => `${p.siid}-${p.piid}`).join(',')]);
      return answer(cloud, props, withUpdatedAt ? cloudAt : null);
    },
    async getProperties(did, bd, props) {
      calls.push(['relay', props.map(p => `${p.siid}-${p.piid}`).join(',')]);
      return answer(relay, props, null);
    },
    async setProperties(did, bd, list) {
      calls.push(['set', list.map(p => `${p.siid}-${p.piid}=${p.value}`).join(';')]);
      if (api.failSet) throw new Error('set failed (network)');
      return list.map(p => ({ ...p, code: 0 }));
    },
    async callAction(did, bd, siid, aiid, params) {
      calls.push(['action', `${siid}-${aiid}`, JSON.stringify(params)]);
      if (api.failActions) throw new Error('action failed (robot offline)');
      return { code: 0, out: [] };
    },
    async getMapData() { throw new Error('no map'); },
  };
  return api;
}

const flush = () => new Promise(r => setImmediate(r));
async function settle(n = 30) { for (let i = 0; i < n; i++) await flush(); }

const Device = loadDevice();

const BASE_STORE = {
  model: 'dreame.vacuum.r2253w',
  firmwareVersion: '4.3.9_1881',
  bindDomain: 'bd',
  masterUid: 'm',
  probeVersion: 8,
  probeComplete: true,
  unsupportedProps: ['13-1'], // a lidar robot: no MAP_SAVING
};

// Docked and charged, CleanGenius on, grouped 4-23: sweeping & mopping (lifting swap), 20 m², water 2
const DOCKED = {
  '2-1': 13,
  '2-2': 0,
  '3-1': 100,
  '3-2': 3,
  '4-1': 6,
  '4-7': 0,
  '4-25': 0,
  '4-23': 0x021400,
  '4-4': 1,
  '4-50': JSON.stringify([{ k: 'SmartHost', v: 1 }]),
};

/** A booted device on the stubs. */
async function boot({
  cloud = DOCKED, relay = {}, store = {}, caps = {}, settings = {}, apiOpts = {}, mqtt = null,
} = {}) {
  const api = makeApi({ cloud: { ...cloud }, relay, ...apiOpts });
  const {
    homey, timers, triggers, calls,
  } = makeHomey({ api, mqtt });
  const dev = new Device({ store: { ...BASE_STORE, ...store }, caps, settings });
  dev.homey = homey;
  await dev.onInit();
  await settle(60);
  return {
    dev, api, homey, timers, triggers, calls,
  };
}

const sets = api => api.calls.filter(c => c[0] === 'set').map(c => c[1]);
const actions = api => api.calls.filter(c => c[0] === 'action').map(c => (c[2] && c[2] !== '[]' ? `${c[1]} ${c[2]}` : c[1]));
const capHistory = (dev, cap) => dev.capLog.filter(([c]) => c === cap).map(([, v]) => v);

module.exports = {
  Device, StubDevice, makeHomey, makeApi, settle, boot, BASE_STORE, DOCKED, sets, actions, capHistory,
};
