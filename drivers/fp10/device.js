'use strict';

const Homey = require('homey');

const POLL_INTERVAL = 30000;
const MODE = { auto: 0, sleep: 2, custom: 3, pet: 4 };
const MODE_BY_VALUE = { 0: 'auto', 2: 'sleep', 3: 'custom', 4: 'pet' };
const QUALITY = { 1: 'excellent', 2: 'good', 3: 'average', 4: 'poor' };
const BRIGHTNESS = { off: 0, low: 30, natural: 50, bright: 80 };
const BRIGHTNESS_BY_VALUE = { 0: 'off', 30: 'low', 50: 'natural', 80: 'bright' };
const SELF_CLEAN = { 1: 'running', 2: 'success', 3: 'anomaly' };
const PROPERTIES = [
  [2, 1, 'onoff'], [2, 3, 'fp10_mode'], [2, 4, 'fan_speed'],
  [3, 2, 'measure_humidity'], [3, 3, 'measure_temperature'], [3, 4, 'fp10_air_quality'],
  [3, 5, 'measure_pm25'], [4, 1, 'fp10_hepa_filter'], [4, 2, 'fp10_hepa_days'],
  [4, 5, 'fp10_hair_filter'], [4, 6, 'fp10_hair_days'],
  [6, 6, 'fp10_brightness'], [6, 10, 'fp10_child_lock'], [6, 12, 'fp10_breathe'],
  [6, 17, 'fp10_sound'], [7, 1, 'fp10_self_clean_status'],
];

class DreameFP10Device extends Homey.Device {
  async onInit() {
    this._did = String(this.getData().id);
    this._bindDomain = this.getStoreValue('bindDomain') || '';
    this._polling = null;
    this.registerCapabilityListener('onoff', value => this.setPower(value));
    this.registerCapabilityListener('fan_speed', value => this.setSpeed(Math.round(value * 10)));
    this.registerCapabilityListener('fp10_mode', value => this.setMode(value));
    this.registerCapabilityListener('fp10_brightness', value => this.setBrightness(value));
    this.registerCapabilityListener('fp10_child_lock', value => this.setSetting('child_lock', value));
    this.registerCapabilityListener('fp10_breathe', value => this.setSetting('breathe', value));
    this.registerCapabilityListener('fp10_sound', value => this.setSetting('sound', value));
    this._pollTimer = this.homey.setInterval(() => {
      this._refresh().catch(error => this.error('FP10 refresh failed:', error));
    }, POLL_INTERVAL);
    await this._refresh().catch(error => this.error('FP10 initial refresh failed:', error));
  }

  async onDeleted() {
    if (this._pollTimer) this.homey.clearInterval(this._pollTimer);
  }

  _rpc(method, params) {
    const api = this.homey.app.getApi();
    if (!api) throw new Error('Dreame API is not initialized; reconnect the device');
    return api.sendFP10Command(this._did, this._bindDomain, method, params);
  }

  async _write(properties) {
    const result = await this._rpc('set_properties', properties.map(property => ({ did: this._did, ...property })));
    if (!Array.isArray(result) || result.length !== properties.length) throw new Error('FP10 write was not acknowledged');
    for (let i = 0; i < properties.length; i++) {
      const item = result[i];
      const expected = properties[i];
      if (!item || item.code !== 0 || (item.siid !== undefined && item.siid !== expected.siid)
        || (item.piid !== undefined && item.piid !== expected.piid)
        || ((item.siid === undefined) !== (item.piid === undefined))) {
        throw new Error(`FP10 command ${expected.siid}.${expected.piid} was rejected`);
      }
    }
  }

  async _action(siid, aiid, inputs) {
    const params = { did: this._did, siid, aiid };
    if (inputs) params.in = inputs;
    const result = await this._rpc('action', params);
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.code !== 0) {
      throw new Error(`FP10 action ${siid}.${aiid} was not acknowledged`);
    }
  }

  async setPower(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid FP10 power setting');
    await this._action(2, 1, [{ piid: 1, value: on ? 1 : 0 }]);
  }

  async setMode(mode) {
    if (!Object.prototype.hasOwnProperty.call(MODE, mode)) throw new Error(`Unsupported FP10 mode: ${mode}`);
    await this._write([{ siid: 2, piid: 3, value: MODE[mode] }]);
  }

  async setSpeed(speed) {
    if (!Number.isInteger(speed) || speed < 1 || speed > 10) throw new Error('FP10 speed must be between 1 and 10');
    await this._write([{ siid: 2, piid: 3, value: 3 }, { siid: 2, piid: 4, value: speed }]);
  }

  async setBrightness(brightness) {
    if (!Object.prototype.hasOwnProperty.call(BRIGHTNESS, brightness)) throw new Error(`Unsupported FP10 brightness: ${brightness}`);
    await this._write([{ siid: 6, piid: 12, value: 0 }, { siid: 6, piid: 6, value: BRIGHTNESS[brightness] }]);
  }

  async setSetting(setting, enabled) {
    const properties = { child_lock: 10, breathe: 12, sound: 17 };
    if (!Object.prototype.hasOwnProperty.call(properties, setting) || typeof enabled !== 'boolean') {
      throw new Error('Invalid FP10 setting');
    }
    await this._write([{ siid: 6, piid: properties[setting], value: enabled ? 1 : 0 }]);
  }

  async startSelfClean() {
    await this._action(7, 1);
  }

  async _refresh() {
    if (this._polling) return this._polling;
    this._polling = this._poll();
    try {
      await this._polling;
    } finally {
      this._polling = null;
    }
  }

  async _poll() {
    try {
      const results = [];
      for (let i = 0; i < PROPERTIES.length; i += 15) {
        const params = PROPERTIES.slice(i, i + 15).map(([siid, piid]) => ({ did: this._did, siid, piid }));
        const batch = await this._rpc('get_properties', params);
        if (!Array.isArray(batch)) throw new Error('FP10 returned an invalid property response');
        results.push(...batch);
      }
      const valid = results.filter(item => item && item.code === 0 && item.value != null);
      if (!valid.length) throw new Error('FP10 returned no readable properties');
      const power = valid.find(item => item.siid === 2 && item.piid === 1);
      if (!power || ![1, 2].includes(power.value)) throw new Error('FP10 power state is unavailable');
      const modeItem = valid.find(item => item.siid === 2 && item.piid === 3);
      for (const [siid, piid, capability] of PROPERTIES) {
        const item = valid.find(entry => entry.siid === siid && entry.piid === piid);
        let value = item && item.value;
        if (typeof value !== 'number' || !Number.isFinite(value)) value = null;
        else if (capability === 'onoff') value = value === 1 ? true : value === 2 ? false : null;
        else if (capability === 'fp10_mode') value = MODE_BY_VALUE[value] || null;
        else if (capability === 'fan_speed') value = modeItem && modeItem.value === 3 && Number.isInteger(value) && value >= 1 && value <= 10 ? value / 10 : null;
        else if (capability === 'fp10_air_quality') value = QUALITY[value] || null;
        else if (capability === 'fp10_brightness') value = BRIGHTNESS_BY_VALUE[value] || null;
        else if (capability === 'fp10_self_clean_status') value = SELF_CLEAN[value] || null;
        else if (capability === 'fp10_child_lock' || capability === 'fp10_breathe' || capability === 'fp10_sound') value = value === 0 ? false : value === 1 ? true : null;
        else if (capability === 'measure_temperature' && value === 0) value = null;
        if (value === null && !item) this.error(`FP10 property ${siid}.${piid} unavailable`);
        await this.setCapabilityValue(capability, value);
      }
      await this.setAvailable();
    } catch (error) {
      await this.setUnavailable(error.message);
      throw error;
    }
  }
}

module.exports = DreameFP10Device;
