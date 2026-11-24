'use strict';

const Homey = require('homey');
const DreameApi = require('../../lib/DreameApi');

class DreameFP10Driver extends Homey.Driver {
  async onInit() {
    this.homey.flow.getActionCard('fp10_power_on').registerRunListener(args => args.device.setPower(true));
    this.homey.flow.getActionCard('fp10_power_off').registerRunListener(args => args.device.setPower(false));
    this.homey.flow.getActionCard('fp10_set_mode').registerRunListener(args => args.device.setMode(args.mode));
    this.homey.flow.getActionCard('fp10_set_speed').registerRunListener(args => args.device.setSpeed(args.speed));
    this.homey.flow.getActionCard('fp10_set_brightness').registerRunListener(args => args.device.setBrightness(args.brightness));
    this.homey.flow.getActionCard('fp10_set_setting').registerRunListener(args => {
      if (!['on', 'off'].includes(args.enabled)) throw new Error('Invalid FP10 setting value');
      return args.device.setSetting(args.setting, args.enabled === 'on');
    });
    this.homey.flow.getActionCard('fp10_self_clean').registerRunListener(args => args.device.startSelfClean());
    this.homey.flow.getConditionCard('fp10_is_on').registerRunListener(args => {
      const value = args.device.getCapabilityValue('onoff');
      if (!args.device.getAvailable() || value == null) throw new Error('FP10 power state is unavailable');
      return value;
    });
  }

  async onPair(session) {
    let api;
    session.setHandler('login', async data => {
      const country = data.region || 'eu';
      const username = this.homey.settings.get('username');
      const password = this.homey.settings.get('password');
      const existingCountry = this.homey.settings.get('country') || 'eu';
      if (username && (username !== data.username || password !== data.password || existingCountry !== country)) {
        throw new Error('Use the Dreame account already configured in this app');
      }
      if (username) {
        api = this.homey.app.getApi();
        if (!api) throw new Error('The configured Dreame account is unavailable');
      } else {
        api = new DreameApi({ username: data.username, password: data.password, country });
        const result = await api.login();
        this.homey.app.setCredentials(data.username, data.password, country);
        if (result.refresh_token) this.homey.app.saveRefreshToken(result.refresh_token);
        if (result.uid) this.homey.app.saveUid(result.uid);
      }
      return true;
    });
    session.setHandler('list_devices', async () => {
      const client = api || this.homey.app.getApi();
      if (!client) throw new Error('Not logged in');
      const devices = await client.getDevices();
      return devices.filter(device => device.model === 'dreame.airp.u2513').map(device => ({
        name: device.customName || device.name || 'Dreame FP10',
        data: { id: device.did },
        store: { model: device.model, bindDomain: device.bindDomain || '' },
      }));
    });
  }

  async onRepair(session) {
    session.setHandler('login', async data => {
      const username = this.homey.settings.get('username');
      if (username && username !== data.username) throw new Error('Use the Dreame account already configured in this app');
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

module.exports = DreameFP10Driver;
