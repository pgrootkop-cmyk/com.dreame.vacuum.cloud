'use strict';

// Validation, device resolution and caching live in the app API (/api.js).
const appApi = require('../../api');

module.exports = {
  // null when the selected vacuum no longer exists
  async getDeviceData(args) {
    return appApi.getDevice(args, { nullIfMissing: true });
  },

  // query: did, colorScheme (legacy 'Dreame Light' style values are accepted)
  async getMapData(args) {
    return appApi.getRenderedMap(args);
  },

  async getRobotPosition(args) {
    return appApi.getRobotPosition(args);
  },
};
