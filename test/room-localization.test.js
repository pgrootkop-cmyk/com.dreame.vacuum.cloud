'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const zlib = require('node:zlib');

const originalLoad = Module._load;
let Device;
let Driver;
try {
  Module._load = function (request, parent, isMain) {
    if (request === 'homey') return { Device: class {}, Driver: class {} };
    return originalLoad.call(this, request, parent, isMain);
  };
  Device = require('../drivers/vacuum/device');
  Driver = require('../drivers/vacuum/driver');
} finally {
  Module._load = originalLoad;
}

test('localizes cached current and floor rooms without changing custom or legacy names', () => {
  const device = new Device();
  let language = 'it';
  device.homey = { i18n: { getLanguage: () => language } };
  device._rooms = [
    { id: 1, name: 'Kitchen', type: 4, index: 0, customName: null },
    { id: 2, name: 'Bathroom 2', type: 6, index: 1, customName: null },
    { id: 3, name: 'Room 3', type: 0, index: 0, customName: null },
    { id: 4, name: 'Kitchen', type: 4, index: 0, customName: 'Kitchen' },
    { id: 5, name: 'Legacy name' },
  ];
  device._floorMaps = { 7: { rooms: device._rooms } };

  const names = rooms => rooms.map(room => room.name);
  assert.deepEqual(names(device.getRooms()), ['Cucina', 'Bagno 2', 'Stanza 3', 'Kitchen', 'Legacy name']);
  assert.deepEqual(names(device.getFloorRooms(7)), names(device.getRooms()));
  assert.deepEqual(device.getFloorRooms(8), []);
  language = 'en';
  assert.deepEqual(names(device.getRooms()), ['Kitchen', 'Bathroom 2', 'Room 3', 'Kitchen', 'Legacy name']);
  language = 'es';
  assert.deepEqual(names(device.getRooms()), ['Cocina', 'Baño 2', 'Habitación 3', 'Kitchen', 'Legacy name']);
  language = 'fr';
  assert.deepEqual(names(device.getRooms()), ['Cuisine', 'Salle de bain 2', 'Pièce 3', 'Kitchen', 'Legacy name']);
  language = 'de';
  assert.deepEqual(names(device.getRooms()), ['Küche', 'Badezimmer 2', 'Raum 3', 'Kitchen', 'Legacy name']);
  assert.equal(device._rooms[0].name, 'Kitchen');
});

test('flow selection and name-based cleaning use localized cached names', async () => {
  const device = new Device();
  let language = 'it';
  device.homey = { i18n: { getLanguage: () => language } };
  device._rooms = [{ id: 4, name: 'Kitchen', type: 4, index: 0, customName: null }];
  device.isMultiFloor = () => false;
  const calls = [];
  device.startMultiRoomCleaning = async (...args) => calls.push(args);

  const driver = new Driver();
  const listeners = new Map();
  const getCard = id => ({
    registerRunListener: listener => listeners.set(id, listener),
    registerArgumentAutocompleteListener: () => {},
  });
  driver.homey = { flow: { getActionCard: getCard, getConditionCard: getCard, getDeviceTriggerCard: getCard } };
  await driver.onInit();

  assert.equal(driver._getRoomAutocomplete('', { device })[0].name, 'Cucina (ID: 4)');
  await listeners.get('start_multi_room_cleaning_by_name')({
    device, room_names: 'cucina', repeats: 1, suction: 'quiet', water: 'low', mode: 'current',
  });
  assert.deepEqual(calls, [[[4], 1, 'quiet', 'low', { mode: null }]]);
  language = 'es';
  assert.equal(driver._getRoomAutocomplete('', { device })[0].name, 'Cocina (ID: 4)');
  await listeners.get('start_multi_room_cleaning_by_name')({
    device, room_names: 'cocina', repeats: 1, suction: 'quiet', water: 'low', mode: 'current',
  });
  assert.deepEqual(calls[1], [[4], 1, 'quiet', 'low', { mode: null }]);
});

test('autocomplete labels use the current Homey language', () => {
  const driver = new Driver();
  const autocomplete = require('../locales/it.json').autocomplete;
  driver.homey = { __: key => autocomplete[key.split('.')[1]] };
  const device = {
    isMultiFloor: () => false,
    getRooms: () => [{ id: 4, name: 'Cucina' }],
  };
  assert.equal(driver._getMultiRoomAutocomplete('', { device })[0].name, 'Tutte le stanze');
  device.getRooms = () => [];
  assert.equal(driver._getRoomAutocomplete('', { device })[0].name, 'Nessuna stanza rilevata');
  for (const [language, expected] of [['fr', 'Toutes les pièces'], ['de', 'Alle Räume'], ['es', 'Todas las habitaciones']]) {
    const translations = require(`../locales/${language}.json`).autocomplete;
    driver.homey.__ = key => translations[key.split('.')[1]];
    device.getRooms = () => [{ id: 4, name: 'Room' }];
    assert.equal(driver._getMultiRoomAutocomplete('', { device })[0].name, expected);
  }
});

for (const pixels of [false, true]) {
  test(`parses Italian room names with ${pixels ? 'pixel segments' : 'segment metadata only'}`, async () => {
    const header = Buffer.alloc(27);
    const image = pixels ? Buffer.from([1, 2, 3]) : Buffer.alloc(0);
    header.writeInt16LE(image.length, 19);
    header.writeInt16LE(1, 21);
    const data = {
      seg_inf: {
        1: { type: 4 },
        2: { type: 6, index: 1 },
        3: { type: 1, name: Buffer.from('My room').toString('base64') },
      },
    };
    const raw = zlib.deflateSync(Buffer.concat([header, image, Buffer.from(JSON.stringify(data))])).toString('base64');
    const device = new Device();
    device.homey = { i18n: { getLanguage: () => 'it' } };
    device._getApi = () => ({ getMapData: async () => Buffer.from(raw) });
    device.getStoreValue = () => '';
    device.setStoreValue = async () => {};
    device.isMultiFloor = () => false;
    await device._downloadMapData('map');
    assert.deepEqual(device.getRooms().map(room => room.name), ['Cucina', 'Bagno 2', 'My room']);
    assert.deepEqual(device._rooms.map(room => room.name), ['Cucina', 'Bagno 2', 'My room']);
  });
}
