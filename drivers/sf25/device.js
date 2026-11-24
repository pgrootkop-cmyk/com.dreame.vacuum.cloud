'use strict';

const Homey = require('homey');

const POLL_INTERVAL = 15000;
// Consecutive cloud "device unreachable" (80001) polls tolerated before marking unavailable (~1 min)
const UNREACHABLE_LIMIT = 4;
const PROPERTIES = [
  [2, 1, 'sf25_status'], [2, 2, 'sf25_error'], [2, 3, 'sf25_program'],
  [2, 10, 'sf25_running'], [2, 11, 'sf25_remaining'],
  [3, 2, 'measure_humidity'], [3, 3, 'measure_temperature'], [3, 14, 'sf25_energy'],
  [4, 3, 'sf25_filter'], [4, 4, 'sf25_filter_days'],
  [6, 10, 'sf25_child_lock'], [6, 17, 'sf25_silent'], [6, 26, 'alarm_contact'],
];
const STATUS = { 1: 'working', 2: 'standby', 3: 'suspended' };
const PROGRAM = { '-1': 'idle', 0: 'cycle', 1: 'extra', 2: 'self_clean' };
const PROGRAM_VALUE = { idle: -1, cycle: 0, self_clean: 2 };

class DreameSF25Device extends Homey.Device {
  async onInit() {
    this._did = this.getData().id;
    this._bindDomain = this.getStoreValue('bindDomain') || '';
    this._polling = null;
    this.registerCapabilityListener('sf25_child_lock', value => this.setChildLock(value));
    this.registerCapabilityListener('sf25_silent', value => this.setSilent(value));
    this._pollTimer = this.homey.setInterval(() => {
      this._refresh().catch(error => this.error('SF25 refresh failed:', error));
    }, POLL_INTERVAL);
    await this._refresh().catch(error => this.error('SF25 initial refresh failed:', error));
  }

  async onDeleted() {
    if (this._pollTimer) this.homey.clearInterval(this._pollTimer);
  }

  _api() {
    const api = this.homey.app.getApi();
    if (!api) throw new Error('Dreame API is not initialized; reconnect the device');
    return api;
  }

  async _rpc(method, params) {
    return this._api().sendSF25Command(this._did, this._bindDomain, method, params);
  }

  async _read(properties) {
    const params = properties.map(([siid, piid]) => ({ did: `${siid}.${piid}`, siid, piid }));
    return this._rpc('get_properties', params);
  }

  async _write(siid, piid, value) {
    const params = [{ did: `${siid}.${piid}`, siid, piid, value }];
    let result = await this._rpc('set_properties', params);
    let item = result.find(entry => entry.siid === siid && entry.piid === piid);
    if (item && item.code === 1 && await this._wakeIfSuspended()) {
      result = await this._rpc('set_properties', params);
      item = result.find(entry => entry.siid === siid && entry.piid === piid);
    }
    if (!item || item.code !== 0) throw new Error(`SF25 command ${siid}.${piid} failed: ${item ? item.code : 'missing result'}`);
    if (this._polling) await this._polling;
    await this._refresh();
  }

  async _wakeIfSuspended() {
    const status = async () => {
      const result = await this._read([[2, 1]]);
      const item = result.find(entry => entry.siid === 2 && entry.piid === 1 && entry.code === 0);
      if (!item || ![1, 2, 3].includes(item.value)) throw new Error('SF25 status is unavailable');
      return item.value;
    };
    if (await status() !== 3) return false;
    try {
      const result = await this._rpc('action', { did: this._did, siid: 2, aiid: 1, in: [] });
      if (result && result.code !== undefined && result.code !== 0) {
        throw new Error(`SF25 wake failed: ${result.code}`);
      }
    } catch (error) {
      this.error('SF25 wake was not acknowledged:', error);
    }
    const deadline = Date.now() + 12000;
    do {
      if (await status() !== 3) return true;
      await new Promise(resolve => this.homey.setTimeout(resolve, 2000));
    } while (Date.now() < deadline);
    throw new Error('SF25 did not wake from suspension');
  }

  async setProgram(program) {
    if (!Object.prototype.hasOwnProperty.call(PROGRAM_VALUE, program)) throw new Error(`Unsupported SF25 program: ${program}`);
    await this._write(2, 3, PROGRAM_VALUE[program]);
  }

  async setRunning(running) {
    const result = await this._read([[2, 10]]);
    const item = result.find(entry => entry.siid === 2 && entry.piid === 10 && entry.code === 0);
    if (!item || item.value !== (running ? 0 : 1)) throw new Error(running ? 'SF25 is not paused' : 'SF25 is not running');
    await this._write(2, 10, running ? 1 : 0);
  }

  async setChildLock(enabled) {
    await this._write(6, 10, enabled ? 1 : 0);
  }

  async setSilent(enabled) {
    await this._write(6, 17, enabled ? 1 : 0);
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
    let result;
    try {
      result = await this._read(PROPERTIES);
    } catch (error) {
      if (error.code !== 'DEVICE_UNREACHABLE') {
        await this.setUnavailable(error.message);
        throw error;
      }
      this._unreachableCount = (this._unreachableCount || 0) + 1;
      if (this._unreachableCount === UNREACHABLE_LIMIT) {
        this.log(`SF25 unreachable via the Dreame cloud for ${this._unreachableCount} consecutive polls`);
        await this.setUnavailable(error.message);
      }
      return;
    }
    if (this._unreachableCount >= UNREACHABLE_LIMIT) this.log('SF25 reachable again');
    this._unreachableCount = 0;
    try {
      const valid = result.filter(item => item && item.code === 0 && item.value !== undefined);
      if (valid.length === 0) throw new Error('SF25 returned no readable properties');
      for (const [siid, piid, capability] of PROPERTIES) {
        const item = valid.find(entry => entry.siid === siid && entry.piid === piid);
        if (!item) {
          this.error(`SF25 property ${siid}.${piid} unavailable`);
          await this.setCapabilityValue(capability, null);
          continue;
        }
        let value = item.value;
        if (capability === 'sf25_status') value = typeof value === 'number' ? STATUS[value] : undefined;
        else if (capability === 'sf25_program') value = typeof value === 'number' ? PROGRAM[value] : undefined;
        else if (capability === 'sf25_running') value = [-1, 0, 1].includes(value) ? value === 1 : undefined;
        else if (capability === 'sf25_child_lock' || capability === 'sf25_silent') value = [0, 1].includes(value) ? value === 1 : undefined;
        else if (capability === 'alarm_contact') value = typeof value === 'number' ? value !== 0 : undefined;
        else if (typeof value !== 'number' || !Number.isFinite(value)) value = undefined;
        else if (capability === 'sf25_energy') value /= 1000;
        if (value === undefined) {
          this.error(`SF25 property ${siid}.${piid} has an invalid value`);
          await this.setCapabilityValue(capability, null);
          continue;
        }
        const previous = capability === 'sf25_status' ? this.getCapabilityValue(capability) : null;
        await this.setCapabilityValue(capability, value);
        if (capability === 'sf25_status' && previous != null && previous !== value) {
          await this.homey.flow.getDeviceTriggerCard('sf25_status_changed')
            .trigger(this, { status: value }).catch(error => this.error('SF25 status trigger failed:', error));
        }
      }
      await this.setAvailable();
    } catch (error) {
      await this.setUnavailable(error.message);
      throw error;
    }
  }
}

module.exports = DreameSF25Device;
