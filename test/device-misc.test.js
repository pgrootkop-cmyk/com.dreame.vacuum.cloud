'use strict';

// Device settings, MQTT handling and multi-floor maps (v1.1.0 review findings).
const test = require('node:test');
const assert = require('node:assert/strict');
const MapCodec = require('../lib/MapCodec');
const Models = require('../lib/models');
const B = require('./fixtures/map/builder');
const {
  boot, settle, DOCKED, sets,
} = require('./device-harness');

const FLOORS = {
  multiFloor: true,
  floorMigrated: true,
  currentMapId: 1,
  floorMaps: { 1: { mapId: 1, name: 'Ground', rooms: [] }, 2: { mapId: 2, name: 'Upstairs', rooms: [] } },
};

/** Run fn with a codec that decodes 'MAP<n>' as saved map n. */
async function withCodec(fn) {
  const saved = {
    decode: MapCodec.decode, decodeSaved: MapCodec.decodeSaved, extractMapId: MapCodec.extractMapId, extractRooms: MapCodec.extractRooms,
  };
  Object.assign(MapCodec, {
    decode: (s) => {
      const m = /^MAP(\d+)/.exec(String(s));
      return m ? { json: {}, id: Number(m[1]) } : null;
    },
    decodeSaved: () => null,
    extractMapId: d => (d && d.id != null ? d.id : null),
    extractRooms: () => [{ id: 1, name: 'Kitchen' }],
  });
  try {
    await fn();
  } finally {
    Object.assign(MapCodec, saved);
  }
}

test('drying time works without silent drying, and switches silent drying off on the robot (review #11)', async () => {
  const plain = await boot({ store: { unsupportedProps: ['28-27'] } });
  assert.equal(plain.dev.hasCapability('dreame_silent_drying'), false);
  plain.api.calls.length = 0;
  await plain.dev.setDryingTime(3);
  assert.deepEqual(sets(plain.api), ['4-40=3']);

  const silent = await boot({ cloud: { ...DOCKED, '28-27': 1 } });
  assert.equal(silent.dev.getCapabilityValue('dreame_silent_drying'), true);
  silent.api.calls.length = 0;
  await silent.dev.setDryingTime(3);
  assert.deepEqual(sets(silent.api), ['4-40=3', '28-27=0']);
  assert.equal(silent.dev.getCapabilityValue('dreame_silent_drying'), false);
});

test('carpet recognition 3 ("off, boost remembered") counts as off (review #17)', async () => {
  const { dev, api } = await boot({
    cloud: {
      ...DOCKED, '4-33': 3, '4-36': 2, '4-12': 0,
    },
  });
  assert.equal(dev.getCapabilityValue('dreame_carpet_cleaning'), 'ignore');
  api.calls.length = 0;
  await dev.setCarpetCleaning('adaptation');
  assert.deepEqual(sets(api), ['4-33=1', '4-12=1', '4-36=2']);

  // Off while carpet boost is on: 3 and boost off (Tasshack set_carpet_recognition)
  const boosted = await boot({
    cloud: {
      ...DOCKED, '4-33': 1, '4-36': 2, '4-12': 1,
    },
  });
  boosted.api.calls.length = 0;
  await boosted.dev.setCarpetCleaning('ignore');
  assert.deepEqual(sets(boosted.api), ['4-33=3', '4-12=0']);
});

test('custom-mopping-route robots get wetness 100 / 200 / 400 (review #21)', async () => {
  const model = { model: 'dreame.vacuum.r2438a', firmwareVersion: '4.3.9_2000' };
  const route = await boot({
    store: model,
    cloud: { ...DOCKED, '4-50': JSON.stringify([{ k: 'SmartHost', v: 0 }, { k: 'MopEffectSwitch', v: 0 }]) },
  });
  route.api.calls.length = 0;
  await route.dev.setWaterVolume('high');
  assert.deepEqual(sets(route.api), ['4-50={"k":"MopEffectState","v":3}', '28-1=400']);

  // Custom mopping mode on: the usual levels
  const custom = await boot({
    store: model,
    cloud: { ...DOCKED, '4-50': JSON.stringify([{ k: 'SmartHost', v: 0 }, { k: 'MopEffectSwitch', v: 1 }]) },
  });
  custom.api.calls.length = 0;
  await custom.dev.setWaterVolume('high');
  assert.deepEqual(sets(custom.api), ['28-1=27']);
});

test('vacuum-then-mop is hidden and refused on models without it (review #26)', async () => {
  const withIt = await boot(); // r2253w has MOPPING_AFTER_SWEEPING
  assert.ok(withIt.dev.getSupports().cleaningModes.includes('mopping_after_sweeping'));
  const without = await boot({ store: { model: 'dreame.vacuum.r2438a', firmwareVersion: '4.3.9_2000' } });
  assert.deepEqual(without.dev.getSupports().cleaningModes, ['sweeping', 'mopping', 'sweeping_and_mopping']);
  without.api.calls.length = 0;
  await assert.rejects(without.dev.setCleaningMode('mopping_after_sweeping'), { message: 'Vacuum, then mop is not available on your vacuum.' });
  assert.deepEqual(sets(without.api), []);
  // Before the model data had the flag (undefined): still offered
  without.dev._model = { ...without.dev._model, moppingAfterSweeping: undefined };
  assert.ok(without.dev.getSupports().cleaningModes.includes('mopping_after_sweeping'));
});

test('no MQTT client is created for a device removed while connecting (review #19)', async () => {
  const { dev, api, calls } = await boot();
  let release;
  api.ensureSession = () => new Promise((r) => { release = r; });
  calls.length = 0;
  const connecting = dev._connectMqtt();
  dev.onDeleted();
  release();
  await connecting;
  assert.deepEqual(calls.filter(c => c[0] === 'getMqtt'), []);
});

test('a refused MQTT token is refreshed at most once per 5 minutes (review #24)', async () => {
  const mqtt = {
    updates: 0, lastMessageAt: 0, updateToken() { this.updates++; }, on() {}, removeListener() {},
  };
  const { dev, api, timers } = await boot({ mqtt });
  assert.equal(dev._handleMqttAuthError(), true);
  await settle();
  assert.equal(dev._handleMqttAuthError(), false); // the fresh token is refused again
  await settle();
  assert.equal(api.refreshes, 1);
  assert.equal(mqtt.updates, 1);
  // A refused token in the connect path: the MQTT client backs off by itself, so no retry timer
  // and no refresh here (that was an endless refresh + connect loop every 30 s)
  mqtt.connect = async () => {
    const e = new Error('Connection refused: Not authorized');
    e.code = 5;
    throw e;
  };
  const timeoutsBefore = timers.filter(t => t.kind === 'timeout').length;
  await dev._connectMqtt();
  assert.equal(timers.filter(t => t.kind === 'timeout').length, timeoutsBefore);
  assert.equal(api.refreshes, 1);
  // Other connect errors still retry in 30 s
  mqtt.connect = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
  await dev._connectMqtt();
  assert.equal(timers.filter(t => t.kind === 'timeout' && !t.cleared).pop().ms, 30000);
  dev._lastAuthRefreshAt -= 5 * 60 * 1000;
  assert.equal(dev._handleMqttAuthError(), true);
  await settle();
  assert.equal(api.refreshes, 2);
});

test('a released MQTT client (getMqtt returns null) is handled without errors', async () => {
  const { dev, api, timers } = await boot({ mqtt: null });
  const timeoutsBefore = timers.length;
  await dev._connectMqtt();
  assert.equal(timers.length, timeoutsBefore); // no retry for a released vacuum
  dev._handleMqttAuthError();
  await settle();
  assert.equal(api.refreshes, 1);
  assert.deepEqual(dev.logs.filter(l => l.startsWith('ERR')), []);
});

test('a vacuum starting while the account is latched shows Repair right away', async () => {
  const { dev, api } = await boot({ apiOpts: { authFailure: new Error('The password is wrong.') } });
  assert.equal(dev.getAvailable(), false);
  assert.deepEqual(api.calls.filter(c => c[0] === 'cloud'), []); // no polling either
});

test('a failed saved-map download does not delete that floor (review #13)', async () => {
  const { dev, api } = await boot({ store: FLOORS });
  await withCodec(async () => {
    api.getMapData = async (did, obj) => {
      if (obj === 'list') {
        return Buffer.from(JSON.stringify({ server: 1, curr_id: 1, mapstr: [{ rismobj: 'f1', name: 'Ground' }, { rismobj: 'f2', name: 'Upstairs' }] }));
      }
      if (obj === 'f1') return Buffer.from('MAP1');
      throw new Error('timeout');
    };
    await dev._applyMapList(JSON.stringify({ object_name: 'list', md5: 'a' }));
    assert.deepEqual(Object.keys(dev._floorMaps).sort(), ['1', '2']);
    assert.equal(dev._mapListKey, null); // incomplete: fetched again next time
  });
});

test('the map list is only fetched again when its name or md5 changed (review #18)', async () => {
  const { dev, api } = await boot({ store: FLOORS });
  await withCodec(async () => {
    let fetches = 0;
    api.getMapData = async (did, obj) => {
      if (obj !== 'list') throw new Error(`unexpected download ${obj}`);
      fetches++;
      return Buffer.from(JSON.stringify({ curr_id: 1, mapstr: [{ map: 'MAP1', name: 'Ground' }, { map: 'MAP2', name: 'Upstairs' }] }));
    };
    const list = JSON.stringify({ object_name: 'list', md5: 'a' });
    await dev._applyMapList(list);
    await dev._applyMapList(list);
    assert.equal(fetches, 1);
    // The current floor's map is mapRawBase64 only; the copies are for the other floors
    assert.equal(dev.getStoreValue('floorMapRaw_1'), undefined);
    assert.equal(dev.getStoreValue('floorMapRaw_2'), 'MAP2');
    await dev._applyMapList(JSON.stringify({ object_name: 'list', md5: 'b' }));
    assert.equal(fetches, 2);
  });
});

test('current-floor downloads are stored once; a floor change keeps the old map (review #18)', async () => {
  const { dev } = await boot({ store: { ...FLOORS, floorMapRaw_1: 'OLD COPY', floorMapRaw_2: 'MAP2', mapRawBase64: 'RAW1' } });
  await dev._updateFloorFromMap(1, 'obj1', { mapId: 1, raw: 'RAW1' });
  assert.equal(dev.getStoreValue('floorMapRaw_1'), undefined); // duplicate of mapRawBase64 dropped
  // The user switches floors in Homey
  await dev._activateFloor(2);
  assert.equal(dev.getStoreValue('mapRawBase64'), 'MAP2');
  assert.equal(dev.getStoreValue('floorMapRaw_1'), 'RAW1');
  assert.equal(dev.getStoreValue('floorMapRaw_2'), undefined);
  // The robot changes back to floor 1 by itself (a download of floor 1's map)
  await dev._updateFloorFromMap(1, 'obj1', { mapId: 2, raw: 'MAP2 LIVE' });
  assert.equal(dev.getStoreValue('floorMapRaw_2'), 'MAP2 LIVE');
  assert.equal(dev.getStoreValue('floorMapRaw_1'), undefined);
  assert.equal(dev.getCurrentMapId(), 1);
});

test('map version: 0 for robots that report MAP_SAVING 13-1 (no lidar), else the model version; 0 stays 0', async () => {
  const mapRawBase64 = B.encodeMap(B.legacyHouse());
  const modelVersion = Models.getModelInfo('dreame.vacuum.r2253w', '4.3.9_1881').mapVersion;
  assert.ok(modelVersion >= 1);

  const lidar = await boot({ store: { mapRawBase64 } }); // probe: 13-1 unsupported
  assert.strictEqual(lidar.dev.getMapOptions().mapVersion, modelVersion);
  assert.strictEqual(lidar.dev._mapCache.decoded.version, modelVersion);

  const noLidar = await boot({ store: { mapRawBase64, unsupportedProps: [] } }); // 13-1 answered
  assert.strictEqual(noLidar.dev.getMapOptions().mapVersion, 0);
  assert.strictEqual(noLidar.dev._mapCache.decoded.version, 0); // not "unknown" (was `|| undefined`)

  const unknown = await boot({ store: { model: 'dreame.vacuum.zz999z' } });
  assert.strictEqual(unknown.dev.getMapOptions().mapVersion, null); // MapCodec detects it
});

test('the probe that finds MAP_SAVING decodes the cached map again as version 0', async () => {
  const store = { probeComplete: false, unsupportedProps: [], mapRawBase64: B.encodeMap(B.legacyHouse()) };
  // First start: the robot does not answer, so the probe stays pending (lidar assumed)
  const first = await boot({ store });
  assert.notStrictEqual(first.dev._mapCache.decoded.version, 0);
  const probeCall = first.api.calls.find(c => c[0] === 'relay');
  assert.ok(probeCall && probeCall[1].split(',').includes('13-1'), 'the probe asks for 13-1');
  // Next start: the robot answers every property, 13-1 included
  const relay = Object.fromEntries(probeCall[1].split(',').map(k => [k, 0]));
  Object.assign(relay, { '2-1': 13, '3-1': 100 });
  const { dev } = await boot({ store, relay });
  assert.strictEqual(dev._probeComplete, true);
  assert.strictEqual(dev.getMapOptions().mapVersion, 0);
  assert.strictEqual(dev._mapCache.decoded.version, 0);
});

test('the cloud-cache coverage line is a warning only when properties are missing', async () => {
  const coverage = dev => dev.logs.filter(l => l.includes('[POLL] Cloud cache answered'));
  // DOCKED answers a few properties only: warning with the missing ones
  const partial = await boot();
  const [warning] = coverage(partial.dev);
  assert.match(warning, /^\[DIAG:WARN\] \[POLL\] Cloud cache answered \d+\/\d+ properties; no value for /);
  // A cache that answers every requested property: a plain log line, no warning
  const requested = partial.api.calls.find(c => c[0] === 'cloud')[1].split(',');
  const full = await boot({ cloud: { ...Object.fromEntries(requested.map(k => [k, 0])), ...DOCKED } });
  assert.deepEqual(coverage(full.dev), [`[POLL] Cloud cache answered all ${requested.length} properties`]);
});

test('the [INIT] line shows the multi-floor state Homey uses, not only the robot flag', async () => {
  const init = dev => dev.logs.find(l => l.startsWith('[INIT]'));
  const off = await boot({ store: { ...FLOORS }, settings: { multi_floor_enabled: false } });
  assert.match(init(off.dev), /multiFloor=false \(robot: on, off in device settings\),/);
  const on = await boot({ store: { ...FLOORS } });
  assert.match(init(on.dev), /multiFloor=true,/);
  const single = await boot();
  assert.match(init(single.dev), /multiFloor=false,/);
});

test('rendered map: one render per map and palette; a new map or renamed room renders again', async () => {
  const mapRawBase64 = B.encodeMap(B.legacyHouse());
  const { dev } = await boot({ store: { mapRawBase64 } });
  const light = dev.getRenderedMap('dreame_light');
  assert.ok(light && light.width > 0 && light.pixels);
  assert.strictEqual(dev.getRenderedMap('dreame_light'), light, 'same map and palette: the cached render');
  const dark = dev.getRenderedMap('dreame_dark');
  assert.notStrictEqual(dark, light);
  // A new map (download or floor switch) replaces the cache
  dev._processMap(mapRawBase64, { source: 'cache' });
  assert.notStrictEqual(dev.getRenderedMap('dreame_light'), light);
  // Room names are drawn on the map: a rename renders again
  const before = dev.getRenderedMap('dreame_light');
  const rooms = dev.getRooms();
  dev.getRooms = () => rooms.map((r, i) => (i === 0 ? { ...r, name: `${r.name} (renamed)` } : r));
  assert.notStrictEqual(dev.getRenderedMap('dreame_light'), before);
});

test('auto-empty: 1.0.4 flow values still work on frequency (15-2) models', async () => {
  const { dev, api } = await boot();
  dev._model = { ...dev._model, autoEmptyMode: false, intelligentAutoEmpty: false };
  await dev.setAutoEmptyFrequency('high');
  await dev.setAutoEmptyFrequency('low');
  await dev.setAutoEmptyFrequency('standard');
  await dev.setAutoEmptyFrequency('intelligent');
  await dev.setAutoEmptyFrequency('every_3');
  assert.deepEqual(sets(api), ['15-2=1', '15-2=2', '15-2=1', '15-2=1', '15-2=3']);
  assert.equal(dev.getCapabilityValue('dreame_auto_empty_frequency'), 'every_3');
  await assert.rejects(dev.setAutoEmptyFrequency('custom'), /not available/);
});

test('Ultra mop washing: only with automatic water refilling; written and read back like Tasshack', async () => {
  const plumbed = await boot({ cloud: { ...DOCKED, '4-51': 1, '4-46': 1, '28-22': 1 } });
  plumbed.dev._model = { ...plumbed.dev._model, ultraCleanMode: true, smartMopWashing: true };
  plumbed.api.calls.length = 0;
  await plumbed.dev.setMopWashLevel('ultra');
  assert.deepEqual(sets(plumbed.api), ['4-50={"k":"SuperWash","v":1}', '28-22=0']);
  assert.equal(plumbed.dev.getCapabilityValue('dreame_mop_wash_level'), 'ultra');
  // The robot reports SuperWash on: Ultra stays shown, also when 4-46 is reported again
  await plumbed.dev._applyAutoSwitch(JSON.stringify([{ k: 'SuperWash', v: 1 }]));
  await plumbed.dev._syncMopWashLevel();
  assert.equal(plumbed.dev.getCapabilityValue('dreame_mop_wash_level'), 'ultra');
  // Back to a normal level: SuperWash off first
  plumbed.api.calls.length = 0;
  await plumbed.dev.setMopWashLevel('deep');
  assert.deepEqual(sets(plumbed.api).slice(0, 2), ['4-50={"k":"SuperWash","v":0}', '4-46=2']);

  const tank = await boot({ cloud: { ...DOCKED, '4-51': 0 } });
  tank.dev._model = { ...tank.dev._model, ultraCleanMode: true, smartMopWashing: true };
  await assert.rejects(tank.dev.setMopWashLevel('ultra'), /automatic water refilling/);
});

test('current room without live frames: a map downloaded while cleaning gives the robot position (GitHub #63)', async () => {
  const mapRawBase64 = B.encodeMap(B.legacyHouse());
  const { dev } = await boot({ store: { mapRawBase64 } });
  const room = dev.getRooms()[0];
  // Put the robot in the first room of the decoded map: use the room's map centre
  const center = MapCodec.segmentCenter(dev._mapCache.base, room.id);
  const d = dev._mapCache.base;
  const world = { x: d.left + center.x * d.gridSize, y: d.top + center.y * d.gridSize };
  const codec = MapCodec.decode;
  MapCodec.decode = (raw, opts) => ({ ...codec(raw, opts), robot: world });
  try {
    dev._lastLiveFrameAt = 0;
    dev._processMap(mapRawBase64, { source: 'download' });
  } finally { MapCodec.decode = codec; }
  assert.equal(dev._robotCurrentRoomId, room.id);
  assert.deepEqual(dev._robotWorld, world);
});
