'use strict';

/**
 * Room helpers (pure): room settings (alias / hidden / per-room defaults), name matching for
 * typed room combinations, and the segment-cleaning payload (Tasshack clean_segment).
 */

const C = require('./constants');

const SEPARATORS = /\s*(?:,|\+|&|;|\/)\s*/;

function normalize(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Merge Dreame rooms with the user's room settings.
 * @param {Array<{id:number,name:string}>} rooms rooms from the map
 * @param {Object<string,{alias?:string,hidden?:boolean,defaults?:Object}>} settings keyed by room id
 * @param {number|null} mapId
 */
function applyRoomSettings(rooms, settings = {}, mapId = null) {
  return (rooms || []).map((r) => {
    const s = settings[String(r.id)] || {};
    const alias = typeof s.alias === 'string' ? s.alias.trim() : '';
    const d = s.defaults || {};
    return {
      ...r,
      mapId,
      originalName: r.name,
      name: alias || r.name,
      hidden: !!s.hidden,
      defaults: {
        mode: C.CLEANING_MODE_MAP[d.mode] !== undefined ? d.mode : null,
        suction: C.SUCTION_MAP[d.suction] !== undefined ? d.suction : null,
        water: C.WATER_VOLUME_MAP[d.water] !== undefined ? d.water : null,
        repeats: [1, 2, 3].includes(Number(d.repeats)) ? Number(d.repeats) : null,
      },
    };
  });
}

/** Validate and normalise a room-settings update coming from the UI. */
function sanitizeRoomSettings(input = {}) {
  const out = {};
  if (input.alias !== undefined) out.alias = String(input.alias || '').trim().slice(0, 40);
  if (input.hidden !== undefined) out.hidden = !!input.hidden;
  if (input.defaults !== undefined) {
    const d = input.defaults || {};
    out.defaults = {
      mode: C.CLEANING_MODE_MAP[d.mode] !== undefined ? d.mode : null,
      suction: C.SUCTION_MAP[d.suction] !== undefined ? d.suction : null,
      water: C.WATER_VOLUME_MAP[d.water] !== undefined ? d.water : null,
      repeats: [1, 2, 3].includes(Number(d.repeats)) ? Number(d.repeats) : null,
    };
  }
  return out;
}

/**
 * Find the room a typed name refers to: exact > starts with > contains (accent and case
 * insensitive, alias or original name). Returns null when ambiguous or unknown.
 */
function matchRoom(token, rooms) {
  const q = normalize(token);
  if (!q) return null;
  const byId = rooms.find(r => String(r.id) === q);
  if (byId) return byId;
  const names = (r) => [normalize(r.name), normalize(r.originalName)].filter(Boolean);
  const exact = rooms.filter(r => names(r).includes(q));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return exact.find(r => !r.hidden) || exact[0];
  const starts = rooms.filter(r => names(r).some(n => n.startsWith(q)));
  if (starts.length === 1) return starts[0];
  const contains = rooms.filter(r => names(r).some(n => n.includes(q)));
  if (contains.length === 1) return contains[0];
  return null;
}

/**
 * Resolve "Kitchen, Hall" (names or ids) to rooms.
 * @returns {{ rooms: object[], unmatched: string[] }}
 */
function resolveRoomNames(text, rooms) {
  const tokens = String(text || '').split(SEPARATORS).map(t => t.trim()).filter(Boolean);
  const matched = [];
  const unmatched = [];
  for (const token of tokens) {
    const room = matchRoom(token, rooms);
    if (room && !matched.some(m => m.id === room.id)) matched.push(room);
    else if (!room) unmatched.push(token);
  }
  return { rooms: matched, unmatched };
}

/** True when the autocomplete query lists several rooms ("Kitchen, Hall"). */
function isComboQuery(query) {
  return SEPARATORS.test(String(query || '').trim());
}

/**
 * Autocomplete results for multi-room cards. A typed combination comes first (any size);
 * then "All rooms", single rooms and, for small homes, room pairs. Hidden rooms are left out
 * of the generated suggestions (a typed name still matches them).
 * @param {string} query
 * @param {object[]} rooms rooms with settings applied
 * @param {(ids:number[])=>string} encodeId builds the autocomplete id for a set of rooms
 * @param {string} [suffix] e.g. ' (Floor 2)'
 * @param {object} [labels] translated texts: allRooms, roomId(id), roomIds(ids), notFound(names)
 */
const DEFAULT_LABELS = {
  allRooms: 'All rooms',
  roomId: id => `Room ID: ${id}`,
  roomIds: ids => `Room IDs: ${ids.join(', ')}`,
  notFound: names => `Not found: ${names.join(', ')}`,
};

function multiRoomSuggestions(query, rooms, encodeId, suffix = '', labels = {}) {
  const L = { ...DEFAULT_LABELS, ...labels };
  const visible = rooms.filter(r => !r.hidden);
  const results = [];
  if (isComboQuery(query)) {
    const { rooms: picked, unmatched } = resolveRoomNames(query, rooms);
    if (picked.length > 0) {
      results.push({
        name: `${picked.map(r => r.name).join(' + ')}${suffix}`,
        description: unmatched.length ? L.notFound(unmatched) : L.roomIds(picked.map(r => r.id)),
        id: encodeId(picked.map(r => r.id)),
      });
    }
    return results;
  }
  if (visible.length > 1) {
    results.push({
      name: `${L.allRooms}${suffix}`,
      description: visible.map(r => r.name).join(', '),
      id: encodeId(visible.map(r => r.id)),
    });
  }
  for (const r of visible) {
    results.push({ name: `${r.name}${suffix}`, description: L.roomId(r.id), id: encodeId([r.id]) });
  }
  if (visible.length > 2 && visible.length <= 8) {
    for (let i = 0; i < visible.length; i++) {
      for (let j = i + 1; j < visible.length; j++) {
        results.push({
          name: `${visible[i].name} + ${visible[j].name}${suffix}`,
          description: L.roomIds([visible[i].id, visible[j].id]),
          id: encodeId([visible[i].id, visible[j].id]),
        });
      }
    }
  }
  const q = normalize(query);
  return q ? results.filter(r => normalize(r.name).includes(q)) : results;
}

/**
 * Per-room values for a segment clean. Each argument may be a fixed value, 'current' (use the
 * robot's current setting) or 'room_default' (the room's own default, else current).
 * @returns {Array<{id:number, suction:string, water:string, repeats:number, mode:string|null}>}
 */
function resolveRoomPlan(rooms, { suction = 'current', water = 'current', repeats = 'current', mode = 'current' } = {}, current = {}) {
  const pick = (arg, roomValue, currentValue) => {
    if (arg === 'room_default') return roomValue != null ? roomValue : currentValue;
    if (arg === 'current' || arg === null || arg === undefined) return currentValue;
    return arg;
  };
  return rooms.map((r) => {
    const d = r.defaults || {};
    return {
      id: Number(r.id),
      suction: pick(suction, d.suction, current.suction || 'standard'),
      water: pick(water, d.water, current.water || 'medium'),
      repeats: Math.max(1, Math.min(3, Number(pick(repeats === 'current' ? 1 : repeats, d.repeats, 1)) || 1)),
      mode: pick(mode, d.mode, null),
    };
  });
}

/**
 * START_CUSTOM (status 18) payload for a segment clean (Tasshack device.py clean_segment).
 * The 5th field must be 1 on customized-cleaning robots (4-26 present): any other value breaks
 * 5th-gen devices. Other robots receive the cleaning order.
 */
function buildSegmentSelects(plan, { customizedCleaning = false } = {}) {
  return plan.map((p, i) => [
    p.id,
    Math.max(1, Math.min(3, p.repeats || 1)),
    C.SUCTION_MAP[p.suction] !== undefined ? C.SUCTION_MAP[p.suction] : 1,
    C.WATER_VOLUME_MAP[p.water] !== undefined ? C.WATER_VOLUME_MAP[p.water] : 2,
    customizedCleaning ? 1 : i + 1,
  ]);
}

/** The single cleaning mode for a plan (the robot has one mode per job); null = keep current. */
function planMode(plan) {
  const modes = [...new Set(plan.map(p => p.mode).filter(Boolean))];
  if (modes.length === 0) return null;
  if (modes.length === 1) return modes[0];
  // Mixed per-room modes: the most capable mode covers every room
  for (const m of ['sweeping_and_mopping', 'mopping_after_sweeping', 'mopping', 'sweeping']) {
    if (modes.includes(m)) return m;
  }
  return modes[0];
}

module.exports = {
  normalize,
  applyRoomSettings,
  sanitizeRoomSettings,
  matchRoom,
  resolveRoomNames,
  isComboQuery,
  multiRoomSuggestions,
  resolveRoomPlan,
  buildSegmentSelects,
  planMode,
};
