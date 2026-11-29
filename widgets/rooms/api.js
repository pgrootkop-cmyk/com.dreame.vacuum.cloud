'use strict';

// Validation and device resolution live in the app API (/api.js).
const appApi = require('../../api');

module.exports = {
  // null when the selected vacuum no longer exists
  async getDeviceData(args) {
    return appApi.getDevice(args, { nullIfMissing: true });
  },

  // body: { did, roomIds, mode, mapId }
  async clean(args) {
    return appApi.clean(args);
  },

  // body: { did, mode }
  async cleanHome(args) {
    return appApi.cleanHome(args);
  },

  // body: { did, action: 'pause' | 'resume' | 'stop' | 'dock' | 'locate' }
  async command(args) {
    return appApi.command(args);
  },
};
