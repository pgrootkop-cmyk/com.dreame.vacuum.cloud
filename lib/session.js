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
 *   activeSegments  room ids of the running job (map JSON "sa"; only used for segment jobs)
 *   completedRooms  room ids the map reports as cleaned (map JSON combine* keys)
 *   allRoomIds      every room of the active floor (job rooms of a whole-home clean)
 *   cleanedArea, cleaningTime
 *
 * Events: { type, ... }
 *   session_started   { session }  session.resumed: the job was already running (app start)
 *   room_started      { roomId, mapId }
 *   room_finished     { roomId, mapId }
 *   zone_finished     { zone, early, stopAfter }
 *   waypoint_arrived  { waypoint, stopAfter }
 *   session_finished  { session, cleanedArea, cleaningTime }
 *   returned_to_dock  {}
 */

const C = require('./constants');

const ACTIVE = new Set(['cleaning', 'spot_cleaning']);
const known = v => v !== null && v !== undefined;

/**
 * False for activities that are not a cleaning job although Homey may show them as cleaning:
 * monitoring / video cruise, remote control, mapping, mop changes, pet finding, item pickup...
 */
function isCleaningActivity(snap) {
  if (known(snap.taskStatus) && snap.taskStatusSupported !== false && C.NON_CLEANING_TASKS.has(snap.taskStatus)) return false;
  if (known(snap.state) && C.NON_CLEANING_STATES.has(snap.state)) return false;
  if (known(snap.status) && C.NON_CLEANING_STATUSES.has(snap.status)) return false;
  return true;
}

/**
 * A segment (room) job runs. The map data always carries the last active segments (Tasshack
 * device.py:3242-3247), so they only describe the running job while this is true.
 */
function isSegmentJob(snap) {
  if (known(snap.taskStatus) && snap.taskStatusSupported !== false) return C.SEGMENT_TASKS.has(snap.taskStatus);
  return snap.status === C.STATUS.SEGMENT_CLEANING;
}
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
    this._replaced = null; // { old, by, token }: session a mid-job command replaced (for disarm)
    this._prev = {};
    this._seenSnapshot = false;
    this._lastAtDock = null;
  }

  /**
   * Arm the next session with what Homey asked for (rooms, zone, waypoint, mode...).
   * A command sent while a job runs replaces that job (the robot drops it): the new command
   * starts a fresh session context right away, so the old job's rooms do not finish as if they
   * were cleaned and the new rooms, zone or waypoint are followed. The cleaning run itself goes
   * on, so the new context fires no second cleaning_started.
   * @param {{kind:string, rooms?:number[], mapId?:number|null, mode?:string|null,
   *          zone?:{id:string,name:string}, waypoint?:{id:string,name:string},
   *          stopAfter?:boolean, shortcut?:{id:any,name:string}}} command
   * @returns {object} token for disarm()
   */
  arm(command) {
    const t = this.now();
    const token = { ...command, at: t };
    this._pending = token;
    this._replaced = null;
    if (this.session) {
      const old = this.session;
      const s = this._newSession(this._prev, t); // consumes the pending command
      s.resumed = true;
      this.session = s;
      this._replaced = { old, by: s, token };
    }
    return token;
  }

  /**
   * Forget an armed command (the start command failed). A session context the command created
   * mid-job is rolled back to the job that keeps running. With a token, only that command is
   * undone (a stale token from an earlier command changes nothing).
   */
  disarm(token) {
    if (!token || this._pending === token) this._pending = null;
    const r = this._replaced;
    if (r && (!token || r.token === token)) {
      if (this.session === r.by) this.session = r.old;
      this._replaced = null;
    }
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
    const first = !this._seenSnapshot;
    this._seenSnapshot = true;

    // ── Dock arrival edge (never on the first snapshot) ──
    let dockArrival = false;
    if (snap.atDock !== null && snap.atDock !== undefined) {
      dockArrival = this._lastAtDock === false && snap.atDock === true;
      this._lastAtDock = snap.atDock;
    }

    // ── Session start (cleaning jobs only; monitoring, cruising, mapping... are no session) ──
    if (!this.session && active && isCleaningActivity(snap) && !this._finishedRecently(t, snap)) {
      this.session = this._newSession(snap, t);
      // Already running in the first snapshot: the app (re)started mid-job, not a new clean
      if (first) this.session.resumed = true;
      events.push({ type: 'session_started', session: this.session });
    }

    const s = this.session;
    if (s) {
      if (snap.taskStatus !== null && snap.taskStatus !== undefined && snap.taskStatusSupported !== false) {
        s.taskStatusSeen = true;
        if (snap.taskStatus !== 0 && !C.NON_CLEANING_TASKS.has(snap.taskStatus)) s.taskActiveSeen = true;
      }
      if (active) s.lastActiveAt = t;

      if (this._isPhantom(s, snap, active, t)) {
        // Never saw a cleaning task and the robot is idle again (stale or optimistic state,
        // or an activity that is not a cleaning job): drop it without a cleaning_finished
        this.session = null;
      } else {
        // Rooms of the job reported by the map, for segment cleans not started from Homey
        if (s.source === 'external' && !s.roomsFixed && isSegmentJob(snap)
          && Array.isArray(snap.activeSegments) && snap.activeSegments.length) {
          this._setJobRooms(s, snap.activeSegments);
          s.roomsFromMap = true;
        }

        this._trackRooms(s, snap, t, events);
        this._trackZoneAndWaypoint(s, snap, prev, events);
        this._trackFinish(s, snap, prev, t, events);
      }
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

  /** The session never saw a cleaning task, and the robot reports no cleaning task while idle. */
  _isPhantom(s, snap, active, t) {
    return s.taskStatusSeen && !s.taskActiveSeen && !active && snap.taskStatusSupported !== false
      && (snap.taskStatus === 0 || C.NON_CLEANING_TASKS.has(snap.taskStatus))
      && t - s.startedAt >= this.opts.minSessionMs;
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
      resumed: false,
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

  /**
   * Zones and waypoints (a waypoint runs as a tiny zone) finish when their task is done, before
   * the robot is back at the dock, so stop-after can stop it in place and flows react early.
   */
  _trackZoneAndWaypoint(s, snap, prev, events) {
    const zone = s.kind === 'zone' && !s.zoneDone;
    const waypoint = s.kind === 'waypoint' && !s.waypointDone;
    if ((!zone && !waypoint) || !this._zoneTaskDone(s, snap, prev)) return;
    if (zone) {
      s.zoneDone = true;
      events.push({ type: 'zone_finished', zone: s.zone, early: true, stopAfter: s.stopAfter });
    } else {
      s.waypointDone = true;
      events.push({ type: 'waypoint_arrived', waypoint: s.waypoint, stopAfter: s.stopAfter });
    }
  }

  /**
   * The zone task is done: the task status went back to completed (4-7 = 0), also when the robot
   * already heads home (status 3). Never while paused (1), charging (6) or in error (12): the job
   * is only interrupted there (pause, mid-job recharge or mop wash), and stop-after would cancel
   * it. Robots without a task status: BACK_HOME straight after zone cleaning, like Tasshack's
   * go-to-zone end (device.py:1430-1440).
   */
  _zoneTaskDone(s, snap, prev) {
    if (snap.hasError || [C.STATUS.PAUSED, C.STATUS.CHARGING, C.STATUS.ERROR].includes(snap.status)) return false;
    if (s.taskStatusSeen && snap.taskStatusSupported !== false) return s.taskActiveSeen && snap.taskStatus === 0;
    return (prev.status === C.STATUS.ZONE_CLEANING || prev.status === C.STATUS.CRUISING_POINT)
      && snap.status === C.STATUS.RETURNING;
  }

  _trackFinish(s, snap, prev, t, events) {
    const supportsTask = s.taskStatusSeen && snap.taskStatusSupported !== false;
    if (supportsTask) {
      if (!s.finishArmedAt && s.taskActiveSeen && snap.taskStatus === 0) s.finishArmedAt = t;
      if (s.finishArmedAt && snap.taskStatus !== 0 && snap.taskStatus !== null && snap.taskStatus !== undefined
        && !C.NON_CLEANING_TASKS.has(snap.taskStatus)) {
        s.finishArmedAt = null; // a cleaning task resumed (station cleaning etc. does not count)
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
SessionTracker.isCleaningActivity = isCleaningActivity;
SessionTracker.isSegmentJob = isSegmentJob;
module.exports = SessionTracker;
