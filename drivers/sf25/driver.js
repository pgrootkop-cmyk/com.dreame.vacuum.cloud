'use strict';

const Homey = require('homey');
const DreameApi = require('../../lib/DreameApi');

class DreameSF25Driver extends Homey.Driver {
  async onInit() {
    this.homey.flow.getActionCard('sf25_start').registerRunListener(async args => {
      await args.device.setProgram('cycle');
    });
    this.homey.flow.getActionCard('sf25_set_program').registerRunListener(async args => {
      await args.device.setProgram(args.program);
    });
    this.homey.flow.getActionCard('sf25_pause').registerRunListener(async args => {
      await args.device.setRunning(false);
    });
    this.homey.flow.getActionCard('sf25_resume').registerRunListener(async args => {
      await args.device.setRunning(true);
    });
    this.homey.flow.getActionCard('sf25_set_child_lock').registerRunListener(async args => {
      if (!['on', 'off'].includes(args.enabled)) throw new Error('Invalid child lock setting');
      await args.device.setChildLock(args.enabled === 'on');
    });
    this.homey.flow.getActionCard('sf25_set_silent').registerRunListener(async args => {
      if (!['on', 'off'].includes(args.enabled)) throw new Error('Invalid silent mode setting');
      await args.device.setSilent(args.enabled === 'on');
    });
    this.homey.flow.getConditionCard('sf25_is_running').registerRunListener(async args => {
      const running = args.device.getCapabilityValue('sf25_running');
      if (!args.device.getAvailable() || running === null || running === undefined) throw new Error('SF25 running state is unavailable');
      return running;
    });
  }

  async onPair(session) {
    let api;
    let country;
    session.setHandler('login', async data => {
      country = data.region || 'eu';
      const username = this.homey.settings.get('username');
      const password = this.homey.settings.get('password');
      const existingCountry = this.homey.settings.get('country') || 'eu';
      if (username && (username !== data.username || password !== data.password || existingCountry !== country)) {
        throw new Error('Use the Dreame account already configured in this app');
      }
      if (username) {
        api = this.homey.app.getApi();
        if (!api) throw new Error('The configured Dreame account is unavailable');
        return true;
      }
      api = new DreameApi({ username: data.username, password: data.password, country });
      const result = await api.login();
      this.homey.app.setCredentials(data.username, data.password, country);
      if (result.refresh_token) this.homey.app.saveRefreshToken(result.refresh_token);
      if (result.uid) this.homey.app.saveUid(result.uid);
      return true;
    });
    session.setHandler('list_devices', async () => {
      const client = api || this.homey.app.getApi();
      if (!client) throw new Error('Not logged in');
      const devices = await client.getDevices();
      return devices.filter(device => device.model === 'dreame.fwd.u2527').map(device => ({
        name: device.customName || device.name || 'Dreame SF25 WiFi',
        data: { id: device.did },
        store: { model: device.model, bindDomain: device.bindDomain || '' },
      }));
    });
  }

  async onRepair(session) {
    session.setHandler('login', async data => {
      const username = this.homey.settings.get('username');
      if (username && username !== data.username) {
        throw new Error('Use the Dreame account already configured in this app');
      }
      const country = this.homey.settings.get('country') || 'eu';
      const api = new DreameApi({ username: data.username, password: data.password, country });
      await api.login();
      this.homey.app.setCredentials(data.username, data.password, country);
      const shared = this.homey.app.getApi();
      shared.accessToken = api.accessToken;
      shared.refreshToken = api.refreshToken;
      shared.tokenExpiry = api.tokenExpiry;
      shared.tenantId = api.tenantId;
      shared.uid = api.uid;
      shared.region = api.region;
      shared._notifyTokenUpdate();
      return true;
    });
  }
}

module.exports = DreameSF25Driver;
