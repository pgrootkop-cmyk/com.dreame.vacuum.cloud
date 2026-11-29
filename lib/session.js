'use strict';

/**
 * Cleaning-session tracker: turns successive property snapshots into trigger events.
 * Pure (no Homey dependencies) so the trigger semantics can be unit tested with traces.
 *
 * Snapshot fields (all optional; null/undefined = unknown):
 *   homeyState      'cleaning'|'spot_cleaning'|'docked'|'charging'|'stopped'
 *   status          STATUS 4-1
 *   taskStatus      TASK_STATUS 4-7 (taskStatusSupported=false when the robot has no 4-7)
 *   atDock          robot physically at the dock
 *   returning       robot driving back to the dock
 *   currentRoomId   segment the robot is in (live position)
 *   activeSegments  room ids of the running job (map JSON "sa")
 *   completedRooms  room ids the map reports as cleaned (map JSON combine* keys)
 *   allRoomIds      every room of the active floor (job rooms of a whole-home clean)
 *   cleanedArea, cleaningTime
 *
 * Events: { type, ... }
 *   session_started   { session }
 *   room_started      { roomId, mapId }
 *   room_finished     { roomId, mapId }
 *   zone_finished     { zone, early }
 *   waypoint_arrived  { waypoint, stopAfter }
 *   session_finished  { session, cleanedArea, cleaningTime }
 *   returned_to_dock  {}
 */

const C = require('./constants');

const ACTIVE = new Set(['cleaning', 'spot_cleaning']);
const DEFAULTS = {
  dwellMs: 30 * 1000, // time in a room before it counts (ignores transit rooms)
  finishWhenStoppedMs: 2 * 60 * 1000, // task completed, robot idle away from the dock
  finishFallbackMs: 10 * 60 * 1000, // task completed but the dock is never reached
  minSessionMs: 60 * 1000, // legacy finish (no task status) needs at least this much activity
  commandTtlMs: 3 * 60 * 1000, // a Homey command must start the session within this time
  positionGraceMs: 2 * 60 * 1000, // no live position: fall back to start events for card rooms
};

function kindFromStatus(status) {
  switch (status) {
    case C.STATUS.SEGMENT_CLEANING: return 'rooms';
    case C.STATUS.ZONE_CLEANING: return 'zone';
    case C.STATUS.SPOT_CLEANING:
    case C.STATUS.PARTIAL_CLEANING: return 'spot';
    case C.STATUS.CRUISING_POINT: return 'waypoint';
    case C.STATUS.SHORTCUT: return 'shortcut';
    default: return 'full';
  }
}

class SessionTracker {

  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.now = opts.now || (() => Date.now());
    this.session = null;
    this._pending = null; // command armed by Homey, consumed when the session starts
    this._prev = {};
    this._lastAtDock = null;
  }

  /**
   * Arm the next session with what Homey asked for (rooms, zone, waypoint, mode...).
   * When a session is already running (e.g. the command was sent mid-clean) it is updated.
   * @param {{kind:string, rooms?:number[], mapId?:number|null, mode?:string|null,
   *          zone?:{id:string,name:string}, waypoint?:{id:string,name:string},
   *          stopAfter?:boolean, shortcut?:{id:any,name:string}}} command
   */
  arm(command) {
    this._pending = { ...command, at: this.now() };
    if (this.session && this.session.source === 'external') {
      this._applyCommand(this.session, this._pending);
      this._pending = null;
    }
  }

  /** Forget an armed command (e.g. the start command failed). */
  disarm() {
    this._pending = null;
  }

  /** True while the given room is the current job room being cleaned. */
  isCleaningRoom(roomId, mapId = null) {
    const s = this.session;
    if (!s || s.currentRoomId == null) return false;
    if (mapId != null && s.mapId != null && mapId !== s.mapId) return false;
    return String(s.currentRoomId) === String(roomId) && s.roomState.get(s.currentRoomId) === 'started';
  }

  update(snap) {
    const events = [];
    const t = this.now();
    const prev = this._prev;
    const active = ACTIVE.has(snap.homeyState);

    // ── Dock arrival edge (never on the first snapshot) ──
    let dockArrival = false;
    if (snap.atDock !== null && snap.atDock !== undefined) {
      dockArrival = this._lastAtDock === false && snap.atDock === true;
      this._lastAtDock = snap.atDock;
    }

    // ── Session start ──
    if (!this.session && active && !this._finishedRecently(t, snap)) {
      this.session = this._newSession(snap, t);
      events.push({ type: 'session_started', session: this.session });
    }

    const s = this.session;
    if (s) {
      if (snap.taskStatus !== null && snap.taskStatus !== undefined && snap.taskStatusSupported !== false) {
        s.taskStatusSeen = true;
        if (snap.taskStatus !== 0 && !C.NON_CLEANING_TASKS.has(snap.taskStatus)) s.taskActiveSeen = true;
      }
      if (active) s.lastActiveAt = t;

      // Rooms of the job reported by the map, for cleans not started from Homey
      if (s.source === 'external' && !s.roomsFixed && Array.isArray(snap.activeSegments) && snap.activeSegments.length) {
        this._setJobRooms(s, snap.activeSegments);
        s.roomsFromMap = true;
      }

      this._trackRooms(s, snap, t, events);
      this._trackZoneAndWaypoint(s, snap, prev, events);
      this._trackFinish(s, snap, prev, t, events);
    }

    // "Returned to the dock" only outside a running job (mid-clean mop washes and recharges
    // are part of the job; the end of a job fires together with session_finished)
    if (dockArrival && !this.session) events.push({ type: 'returned_to_dock' });

    this._prev = { ...snap };
    return events;
  }

  /** Time-based checks (call periodically, e.g. every 30 s). */
  tick() {
    const events = [];
    const s = this.session;
    if (!s) return events;
    const t = this.now();
    // No live position for card-started rooms: emit the old "started at the beginning" events
    if (s.source === 'homey' && s.kind === 'rooms' && !s.positionSeen && !s.startFallbackDone
      && t - s.startedAt >= this.opts.positionGraceMs) {
      s.startFallbackDone = true;
      for (const id of s.rooms) {
        if (s.roomState.get(id) === 'pending') {
          s.roomState.set(id, 'started');
          events.push({ type: 'room_started', roomId: id, mapId: s.mapId });
        }
      }
    }
    if (s.finishArmedAt && t - s.finishArmedAt >= this.opts.finishFallbackMs) {
      this._finish(s, this._prev, events);
    }
    return events;
  }

  // ── internals ──

  _finishedRecently(t, snap) {
    // A completed session is not restarted by a stale "cleaning" value from a lagging source
    return this._lastFinishedAt && t - this._lastFinishedAt < 15000 && snap.taskStatus === 0;
  }

  _newSession(snap, t) {
    const s = {
      id: `${t}`,
      startedAt: t,
      source: 'external',
      kind: kindFromStatus(snap.status),
      rooms: [],
      roomState: new Map(),
      roomsFixed: false,
      mapId: snap.mapId != null ? snap.mapId : null,
      mode: null,
      zone: null,
      waypoint: null,
      stopAfter: false,
      shortcut: null,
      currentRoomId: null,
      candidateRoomId: null,
      candidateSince: 0,
      lastStartedRoomId: null,
      positionSeen: false,
      taskStatusSeen: false,
      taskActiveSeen: false,
      finishArmedAt: null,
      zoneDone: false,
      waypointDone: false,
      lastActiveAt: t,
    };
    if (this._pending && t - this._pending.at <= this.opts.commandTtlMs) {
      this._applyCommand(s, this._pending);
    } else if (s.kind === 'full' && Array.isArray(snap.allRoomIds)) {
      this._setJobRooms(s, snap.allRoomIds);
    }
    this._pending = null;
    return s;
  }

  _applyCommand(s, cmd) {
    s.source = 'homey';
    s.kind = cmd.kind || s.kind;
    s.mode = cmd.mode || null;
    s.zone = cmd.zone || null;
    s.waypoint = cmd.waypoint || null;
    s.stopAfter = !!cmd.stopAfter;
    s.shortcut = cmd.shortcut || null;
    if (cmd.mapId != null) s.mapId = cmd.mapId;
    if (Array.isArray(cmd.rooms) && cmd.rooms.length) {
      this._setJobRooms(s, cmd.rooms);
      s.roomsFixed = true;
    }
  }

  _setJobRooms(s, ids) {
    const rooms = [...new Set(ids.map(Number).filter(n => Number.isFinite(n) && n > 0))];
    for (const id of rooms) {
      if (!s.roomState.has(id)) s.roomState.set(id, 'pending');
    }
    s.rooms = rooms;
  }

  _isJobRoom(s, id) {
    return s.rooms.length === 0 || s.rooms.includes(id);
  }

  _trackRooms(s, snap, t, events) {
    // Rooms the map reports as completed
    if (Array.isArray(snap.completedRooms)) {
      for (const raw of snap.completedRooms) {
        const id = Number(raw);
        if (s.roomState.get(id) === 'started') this._finishRoom(s, id, events);
      }
    }

    const room = snap.currentRoomId != null ? Number(snap.currentRoomId) : null;
    if (room !== null) s.positionSeen = true;
    s.currentRoomId = room;
    const cleaningHere = ACTIVE.has(snap.homeyState)
      && (snap.status === null || snap.status === undefined || C.ACTIVE_CLEANING_STATUSES.has(snap.status));
    if (room === null || !cleaningHere || !this._isJobRoom(s, room)) {
      s.candidateRoomId = null;
      return;
    }
    if (s.candidateRoomId !== room) {
      s.candidateRoomId = room;
      s.candidateSince = t;
    }
    if (t - s.candidateSince < this.opts.dwellMs) return;

    const state = s.roomState.get(room);
    if (state === 'finished' || state === 'started') {
      s.lastStartedRoomId = room;
      return;
    }
    // Entering a new job room after dwelling: the previous room is done
    if (s.lastStartedRoomId !== null && s.lastStartedRoomId !== room
      && s.roomState.get(s.lastStartedRoomId) === 'started') {
      this._finishRoom(s, s.lastStartedRoomId, events);
    }
    s.roomState.set(room, 'started');
    s.lastStartedRoomId = room;
    events.push({ type: 'room_started', roomId: room, mapId: s.mapId });
  }

  _finishRoom(s, id, events) {
    s.roomState.set(id, 'finished');
    events.push({ type: 'room_finished', roomId: id, mapId: s.mapId });
  }

  _trackZoneAndWaypoint(s, snap, prev, events) {
    const leftStatus = (status) => prev.status === status && snap.status !== status && snap.status !== null && snap.status !== undefined;
    // Zones and waypoints (waypoints run as a tiny zone) finish when the robot leaves zone
    // cleaning; firing here lets flows react before the robot is back at the dock.
    if ((s.kind === 'zone') && !s.zoneDone && leftStatus(C.STATUS.ZONE_CLEANING)) {
      s.zoneDone = true;
      events.push({ type: 'zone_finished', zone: s.zone, early: true, stopAfter: s.stopAfter });
    }
    if (s.kind === 'waypoint' && !s.waypointDone
      && (leftStatus(C.STATUS.ZONE_CLEANING) || leftStatus(C.STATUS.CRUISING_POINT)
        || (ACTIVE.has(prev.homeyState) && ['stopped', 'docked'].includes(snap.homeyState)))) {
      s.waypointDone = true;
      events.push({ type: 'waypoint_arrived', waypoint: s.waypoint, stopAfter: s.stopAfter });
    }
  }

  _trackFinish(s, snap, prev, t, events) {
    const supportsTask = s.taskStatusSeen && snap.taskStatusSupported !== false;
    if (supportsTask) {
      if (!s.finishArmedAt && s.taskActiveSeen && snap.taskStatus === 0) s.finishArmedAt = t;
      if (s.finishArmedAt && snap.taskStatus !== 0 && snap.taskStatus !== null && snap.taskStatus !== undefined) {
        s.finishArmedAt = null; // task resumed
      }
      if (!s.finishArmedAt) return;
      if (snap.atDock === true || snap.homeyState === 'charging') {
        this._finish(s, snap, events);
      } else if (snap.homeyState === 'stopped' && !snap.returning && t - s.finishArmedAt >= this.opts.finishWhenStoppedMs) {
        this._finish(s, snap, events); // stopped in place (stop card / stop-after-zone)
      }
      return;
    }
    // Robots without task status: the session ends at the dock (legacy behaviour). A minimum
    // session age guards against a lagging source reporting the pre-start state.
    if (t - s.startedAt < this.opts.minSessionMs) return;
    if (!ACTIVE.has(snap.homeyState) && (snap.atDock === true || snap.homeyState === 'charging')) {
      this._finish(s, snap, events);
    } else if (snap.homeyState === 'stopped' && t - s.lastActiveAt >= this.opts.finishFallbackMs) {
      this._finish(s, snap, events);
    }
  }

  _finish(s, snap, events) {
    if (s.kind === 'zone' && !s.zoneDone) {
      s.zoneDone = true;
      events.push({ type: 'zone_finished', zone: s.zone, early: false, stopAfter: false });
    }
    if (s.kind === 'waypoint' && !s.waypointDone) {
      s.waypointDone = true;
      events.push({ type: 'waypoint_arrived', waypoint: s.waypoint, stopAfter: false });
    }
    // Rooms still open: started ones always finish; card-selected rooms finish too (the
    // robot completed the task, as before), external cleans only report rooms seen.
    for (const [id, state] of s.roomState) {
      if (state === 'started' || (state === 'pending' && s.source === 'homey' && s.kind === 'rooms')) {
        this._finishRoom(s, id, events);
      }
    }
    events.push({
      type: 'session_finished',
      session: s,
      cleanedArea: snap && snap.cleanedArea != null ? snap.cleanedArea : null,
      cleaningTime: snap && snap.cleaningTime != null ? snap.cleaningTime : null,
    });
    this.session = null;
    this._lastFinishedAt = this.now();
  }
}

SessionTracker.kindFromStatus = kindFromStatus;
module.exports = SessionTracker;
