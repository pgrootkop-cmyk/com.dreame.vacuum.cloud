'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const languages = ['fr', 'de', 'es'];

function jsonFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return jsonFiles(file);
    return entry.name.endsWith('.json') ? [file] : [];
  });
}

function verifyManifestTranslations(value, file) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.en === 'string') {
    const tokens = value.en.match(/\[\[[^\]]+\]\]/g) || [];
    const conditions = value.en.match(/!\{\{[^{}|]+\|[^{}|]+\}\}/g) || [];
    for (const language of languages) {
      assert.equal(typeof value[language], 'string', `${file}: ${value.en} (${language})`);
      assert.ok(value[language].trim(), `${file}: empty ${language} translation`);
      assert.deepEqual((value[language].match(/\[\[[^\]]+\]\]/g) || []).sort(), [...tokens].sort(), `${file}: tokens (${language})`);
      assert.equal((value[language].match(/!\{\{[^{}|]+\|[^{}|]+\}\}/g) || []).length, conditions.length, `${file}: condition syntax (${language})`);
    }
  }
  for (const child of Object.values(value)) verifyManifestTranslations(child, file);
}

test('Homey manifest and compose strings include translations and preserve flow tokens', () => {
  const files = [
    ...jsonFiles(path.join(root, '.homeycompose')),
    path.join(root, 'drivers', 'vacuum', 'driver.compose.json'),
    path.join(root, 'widgets', 'consumables', 'widget.compose.json'),
    path.join(root, 'widgets', 'vacuum-map', 'widget.compose.json'),
    path.join(root, 'app.json'),
  ];
  for (const file of files) verifyManifestTranslations(JSON.parse(fs.readFileSync(file, 'utf8')), file);
});

test('locale files contain every English runtime string', () => {
  const en = require('../locales/en.json');
  for (const language of languages) {
    const translation = require(path.join(root, 'locales', `${language}.json`));
    function verify(source, target, key) {
      for (const [name, value] of Object.entries(source)) {
        const current = `${key}.${name}`;
        if (typeof value === 'string') {
          assert.equal(typeof target?.[name], 'string', `${language}: ${current}`);
          assert.ok(target[name].trim(), `${language}: ${current}`);
        } else {
          assert.ok(target?.[name] && typeof target[name] === 'object', `${language}: ${current}`);
          verify(value, target[name], current);
        }
      }
    }
    verify(en, translation, 'locale');
  }
});
