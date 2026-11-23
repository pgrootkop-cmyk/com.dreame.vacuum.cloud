'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('all custom capabilities have existing icons consistent with the generated manifest', () => {
  const root = path.join(__dirname, '..');
  const directory = path.join(root, '.homeycompose', 'capabilities');
  const manifest = require('../app.json');
  const files = fs.readdirSync(directory).filter(file => file.endsWith('.json'));
  assert.ok(files.length > 0);

  for (const file of files) {
    const id = path.basename(file, '.json');
    const capability = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
    assert.match(capability.icon, /^\/assets\/capabilities\/[a-z-]+\.svg$/, id);
    assert.ok(fs.existsSync(path.join(root, ...capability.icon.split('/').filter(Boolean))), id);
    assert.deepEqual(manifest.capabilities[id], capability, id);
  }
});
