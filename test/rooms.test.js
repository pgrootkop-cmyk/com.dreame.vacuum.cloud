'use strict';

const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/rooms');

const raw = [
  { id: 1, name: 'Living room' }, { id: 2, name: 'Kitchen' }, { id: 3, name: 'Hall' },
  { id: 4, name: 'Bedroom' }, { id: 5, name: 'Badkamer' }, { id: 6, name: 'Gang' },
  { id: 7, name: 'Office' }, { id: 8, name: 'Laundry' }, { id: 9, name: 'Garage' },
];

test('room settings: alias, hidden and validated defaults', () => {
  const rooms = R.applyRoomSettings(raw, {
    2: { alias: 'Keuken', defaults: { suction: 'turbo', water: 'bogus', repeats: 2, mode: 'sweeping' } },
    9: { hidden: true },
  }, 77);
  const kitchen = rooms.find(r => r.id === 2);
  assert.strictEqual(kitchen.name, 'Keuken');
  assert.strictEqual(kitchen.originalName, 'Kitchen');
  assert.deepStrictEqual(kitchen.defaults, { mode: 'sweeping', suction: 'turbo', water: null, repeats: 2 });
  assert.strictEqual(kitchen.mapId, 77);
  assert.strictEqual(rooms.find(r => r.id === 9).hidden, true);
  assert.deepStrictEqual(R.sanitizeRoomSettings({ alias: '  x  ', hidden: 1, defaults: { repeats: 9 } }),
    { alias: 'x', hidden: true, defaults: { mode: null, suction: null, water: null, repeats: null } });
});

test('typed names resolve with aliases, accents, prefixes and ids', () => {
  const rooms = R.applyRoomSettings(raw, { 2: { alias: 'Keuken' } });
  const { rooms: hit, unmatched } = R.resolveRoomNames('keuken, HALL + living, 7, Zolder', rooms);
  assert.deepStrictEqual(hit.map(r => r.id), [2, 3, 1, 7]);
  assert.deepStrictEqual(unmatched, ['Zolder']);
  assert.strictEqual(R.matchRoom('kitchen', rooms).id, 2); // original name still works
  assert.strictEqual(R.matchRoom('ga', rooms), null); // ambiguous: Gang / Garage
});

test('multi-room suggestions: typed combination first, any size, no 8-room cap', () => {
  const rooms = R.applyRoomSettings(raw, {});
  const enc = ids => ids.join(',');
  const combo = R.multiRoomSuggestions('Kitchen, Hall, Office, Laundry, Gang', rooms, enc);
  assert.strictEqual(combo.length, 1);
  assert.strictEqual(combo[0].id, '2,3,7,8,6');
  assert.match(combo[0].name, /Kitchen \+ Hall \+ Office \+ Laundry \+ Gang/);
  // Plain query filters suggestions (9 rooms: no pairs)
  const plain = R.multiRoomSuggestions('', rooms, enc);
  assert.strictEqual(plain[0].name, 'All rooms');
  assert.ok(!plain.some(r => r.name.includes(' + ')));
  assert.ok(R.multiRoomSuggestions('kit', rooms, enc).every(r => r.name.toLowerCase().includes('kit')));
  // Hidden rooms are not suggested
  const hidden = R.applyRoomSettings(raw.slice(0, 4), { 4: { hidden: true } });
  assert.ok(!R.multiRoomSuggestions('', hidden, enc).some(r => r.name === 'Bedroom'));
  assert.ok(R.multiRoomSuggestions('', hidden, enc).some(r => r.name === 'Kitchen + Hall'));
});

test('room plan resolves room defaults and current settings', () => {
  const rooms = R.applyRoomSettings(raw.slice(0, 3), {
    1: { defaults: { suction: 'strong', water: 'high', repeats: 2, mode: 'sweeping_and_mopping' } },
  });
  const plan = R.resolveRoomPlan(rooms, { suction: 'room_default', water: 'room_default', repeats: 'room_default', mode: 'room_default' },
    { suction: 'quiet', water: 'low' });
  assert.deepStrictEqual(plan[0], { id: 1, suction: 'strong', water: 'high', repeats: 2, mode: 'sweeping_and_mopping' });
  assert.deepStrictEqual(plan[1], { id: 2, suction: 'quiet', water: 'low', repeats: 1, mode: null });
  const fixed = R.resolveRoomPlan(rooms, { suction: 'turbo', water: 'current', repeats: 3, mode: 'sweeping' }, { water: 'medium' });
  assert.deepStrictEqual(fixed[2], { id: 3, suction: 'turbo', water: 'medium', repeats: 3, mode: 'sweeping' });
  assert.strictEqual(R.planMode(plan), 'sweeping_and_mopping');
  assert.strictEqual(R.planMode([{ mode: null }]), null);
});

test('segment payload: index rule for customized cleaning robots', () => {
  const plan = [{ id: 3, suction: 'turbo', water: 'high', repeats: 2 }, { id: 5, suction: 'quiet', water: 'low', repeats: 9 }];
  assert.deepStrictEqual(R.buildSegmentSelects(plan, { customizedCleaning: true }), [[3, 2, 3, 3, 1], [5, 3, 0, 1, 1]]);
  assert.deepStrictEqual(R.buildSegmentSelects(plan, { customizedCleaning: false }), [[3, 2, 3, 3, 1], [5, 3, 0, 1, 2]]);
});
