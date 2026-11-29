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

  // X60 family uses map version 3 (forum #116, #119); known models get Tasshack's map_version
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r6001a').mapVersion, 3);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2449a').mapVersion, 2); // CLEANING_SEQUENCE_V2
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2423').mapVersion, 1);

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
  assert.strictEqual(info.mapVersion, null); // MapCodec detects the version from the map
  assert.strictEqual(info.moppingAfterSweeping, true);
});

test('"Vacuum, then mop" only on MOPPING_AFTER_SWEEPING models', () => {
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2423').moppingAfterSweeping, false);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2449a').moppingAfterSweeping, true);
  assert.strictEqual(M.getModelInfo('dreame.vacuum.r2253w').moppingAfterSweeping, true);
});

test('mop-wash area range mirrors Tasshack _calculate_self_clean_area_limits', () => {
  const area = (model, fw, state) => M.getModelInfo(`dreame.vacuum.${model}`, fw, state).selfCleanArea;
  // Default range: 10-35 with cleaning route, wetness models keep 35, a high wetness level lowers it
  assert.deepStrictEqual(area('r2449a'), { min: 10, max: 35, default: 20 });
  assert.deepStrictEqual(area('r2449a', null, { wetnessLevel: 27 }), { min: 10, max: 20, default: 20 });
  // r500b only sets a max (25) and a fixed default (18): the min is 10, so the model max is ignored
  assert.deepStrictEqual(area('r500b'), { min: 10, max: 35, default: 18 });
  assert.deepStrictEqual(area('r500b', null, { wetnessLevel: 27 }), { min: 10, max: 20, default: 18 });
  assert.strictEqual(area('r2527a', null, { wetnessLevel: 27 }).max, 25); // fixed default above 20
  // Models with their own minimum keep their range
  assert.deepStrictEqual(area('r2432'), { min: 5, max: 12, default: 10 });
  // Small water tank (firmware-gated on r2532a): 8-25, 8-15 above wetness 22
  assert.deepStrictEqual(area('r2489b'), { min: 8, max: 25, default: 15 });
  assert.deepStrictEqual(area('r2489b', null, { wetnessLevel: 23 }), { min: 8, max: 15, default: 12 });
  assert.deepStrictEqual(area('r2532a'), { min: 10, max: 35, default: 20 });
  assert.deepStrictEqual(area('r2532a', '4.3.9_1900'), { min: 8, max: 25, default: 15 });
  // Mopping-settings model without cleaning route: 10-30, 10-15 at mop humidity 3
  assert.deepStrictEqual(area('r2313', '4.3.9_1100'), { min: 10, max: 30, default: 20 });
  assert.deepStrictEqual(area('r2313', '4.3.9_1100', { mopPadHumidity: 3 }), { min: 10, max: 15, default: 15 });
});
