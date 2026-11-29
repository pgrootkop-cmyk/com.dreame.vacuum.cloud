'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('npm test blocks real network requests', async () => {
  await assert.rejects(fetch('https://eu.iot.dreame.tech:13267/'), /Network disabled in tests/);
});
