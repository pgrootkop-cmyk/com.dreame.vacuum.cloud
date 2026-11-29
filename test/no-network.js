'use strict';

// Loaded before every test file (npm test): a request that a test did not stub fails here
// instead of reaching a real server. Tests replace global.fetch and restore this guard.
globalThis.fetch = async (url) => {
  throw new Error(`Network disabled in tests (${url})`);
};
