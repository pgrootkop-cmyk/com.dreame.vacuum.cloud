'use strict';

const test = require('node:test');
const assert = require('node:assert');
const M = require('../lib/models');

test('firmware build parsing', () => {
  assert.strictEqual(M.firmwareBuild('4.3.9_1881'), 1881);
  assert.strictEqual(M.firmwareBuild('1.0.0'), 1);
  assert.strictEqual(M.firmwareBuild(null), 1);
});

test('known models from the field', () => {
  const r2449a = M.getModelInfo('dreame.vacuum.r2449a');
  assert.strictEqual(r2449a.mapIv, 'NRwnBj5FsNPgBNbT');
  assert.strictEqual(r2449a.mopPadLifting, true);
  assert.strictEqual(r2449a.legacyWarnings, true);
  assert.deepStrictEqual(r2449a.ignoredWarnings, [84]);
  assert.strictEqual(r2449a.oldStateEnum, false);

  // L20 Ultra lifts its mop pads, so "Auto" swaps Sweeping and Sweeping & Mopping (forum #112)
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2253w').mopPadLifting, true);

  // X60 family uses map version 3 (forum #116, #119)
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r6001a').mapVersion, 3);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2449a').mapVersion, null);

  // Models without a map key are never decrypted (Tasshack #1950)
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2423').mapIv, null);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2216o').mapIv, '4sCv3Q2BtbWVBIB2');

  // Old state enum models
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2228o').oldStateEnum, true);
});

test('firmware-gated capabilities', () => {
  // r2253w: AUTO_EMPTY_MODE from firmware build 1207
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2253w', '4.3.9_1100').autoEmptyMode, false);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2253w', '4.3.9_1300').autoEmptyMode, true);
  // r9547h: intelligent auto-empty from build 2909
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r9547h', '4.3.9_3000').intelligentAutoEmpty, true);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r9547h').intelligentAutoEmpty, false);
});

test('unknown models get safe defaults', () => {
  const info = M.getModelInfo('dreame.vacuum.r9999z');
  assert.strictEqual(info.known, false);
  assert.strictEqual(info.mapIv, 'NRwnBj5FsNPgBNbT');
  assert.strictEqual(info.oldStateEnum, false);
  assert.strictEqual(info.mopPadLifting, false);
});
