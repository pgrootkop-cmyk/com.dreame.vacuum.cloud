'use strict';

// Validation and device resolution live in the app API (/api.js).
const appApi = require('../../api');

module.exports = {
  // null when the selected vacuum no longer exists
  async getDeviceData(args) {
    return appApi.getDevice(args, { nullIfMissing: true });
  },

  // body: { did, key }
  async resetConsumable(args) {
    return appApi.resetConsumable(args);
  },
};
