/*
 * Fallback English strings for the preview harness: a snapshot that merges the UI agent's
 * locales/en.json (appSettings, widgets, api.errors) with main's pair.login keys.
 * The harness loads <base>/locales/en.json at runtime and lays it over this snapshot,
 * so real strings always win. Regenerate only if keys move.
 */
window.DreameStrings = {
  "pair": {
    "login": {
      "title": "Connect to Dreame",
      "hint": "Log in with the e-mail address and password of your Dreame Home app. Signed up with Google or Apple? Set a password first in the Dreame Home app: Profile > Settings > Account and Security > Password.",
      "account": "Dreame Home account",
      "email": "E-mail",
      "password": "Password",
      "region": "Server region",
      "region_label": "Region of your Dreame Home account",
      "region_auto": "Detect automatically",
      "region_eu": "Europe",
      "region_us": "Americas",
      "region_sg": "Asia-Pacific (incl. Australia and Israel)",
      "region_cn": "China",
      "region_ru": "Russia",
      "region_kr": "South Korea",
      "submit": "Log in",
      "missing": "Please enter your e-mail address and password.",
      "failed": "Login failed."
    }
  },
  "settings": {
    "poll_interval": "Poll interval",
    "country": "Server region"
  },
  "common": {
    "loading": "Loading…",
    "save": "Save",
    "saved": "Saved",
    "cancel": "Cancel",
    "reset": "Reset",
    "confirmReset": "Confirm",
    "resetLabel": "Reset __name__",
    "confirmResetLabel": "Confirm reset of __name__",
    "resetFailed": "Could not reset __name__: __message__",
    "none": "None",
    "unknown": "Unknown",
    "enabled": "Enabled",
    "disabled": "Disabled",
    "percent": "__value__%",
    "hoursLeft": "__count__ h left",
    "daysLeft": "__count__ days left",
    "repeats": "__count__×",
    "waterLevel": "Water: __level__",
    "deviceNotFound": "Vacuum not found. Edit the widget and select your vacuum again.",
    "loadFailed": "Could not load data."
  },
  "vacuumStates": {
    "cleaning": "Cleaning",
    "spot_cleaning": "Spot cleaning",
    "docked": "Docked",
    "charging": "Charging",
    "stopped": "Stopped",
    "paused": "Paused",
    "unknown": "Unknown"
  },
  "operationalStates": {
    "sweeping": "Sweeping",
    "mopping": "Mopping",
    "sweeping_and_mopping": "Sweeping and mopping",
    "idle": "Idle",
    "paused": "Paused",
    "error": "Error",
    "returning": "Returning to dock",
    "charging": "Charging",
    "drying": "Drying",
    "washing": "Washing",
    "auto_emptying": "Emptying dust bin",
    "fast_mapping": "Fast mapping",
    "spot_cleaning": "Spot cleaning",
    "shortcut": "Running shortcut",
    "monitoring": "Monitoring",
    "sanitizing": "Sanitizing",
    "remote_control": "Remote control",
    "draining": "Draining"
  },
  "modes": {
    "sweeping": "Vacuum",
    "sweeping_and_mopping": "Vacuum & mop",
    "mopping": "Mop",
    "mopping_after_sweeping": "Vacuum then mop",
    "room_default": "Each room's default",
    "current": "Current setting"
  },
  "suction": {
    "quiet": "Quiet",
    "standard": "Standard",
    "strong": "Strong",
    "turbo": "Turbo"
  },
  "water": {
    "low": "Low",
    "medium": "Medium",
    "high": "High"
  },
  "cleanGenius": {
    "off": "Off",
    "routine": "Routine cleaning",
    "deep": "Deep cleaning"
  },
  "consumables": {
    "main_brush": "Main brush",
    "side_brush": "Side brush",
    "filter": "Filter",
    "sensor": "Sensors",
    "mop_pad": "Mop pad",
    "tank_filter": "Water tank filter",
    "silver_ion": "Silver ion",
    "detergent": "Detergent",
    "squeegee": "Squeegee",
    "dirty_water_channel": "Dirty water channel",
    "onboard_dirty_water_tank": "Onboard dirty water tank",
    "deodorizer": "Deodorizer",
    "wheel": "Wheels",
    "scale_inhibitor": "Scale inhibitor",
    "fluffing_roller": "Fluffing roller",
    "roller_mop_filter": "Roller mop filter",
    "water_outlet_filter": "Water outlet filter",
    "track": "Track",
    "track_cleaning": "Track",
    "washboard": "Washboard",
    "washboard_cleaning": "Washboard",
    "filter_cleaning": "Filter cleaning"
  },
  "appSettings": {
    "device": {
      "title": "Vacuum",
      "noDevices": "No vacuums found. Add your Dreame vacuum in Homey first.",
      "loadFailed": "Could not load your vacuums. Try again later."
    },
    "floor": {
      "title": "Floor",
      "active": "Active floor",
      "optionActive": "__name__ (active)",
      "makeActive": "Make active floor",
      "viewOnly": "You are only viewing this floor. The robot keeps using its active floor until you make this one active.",
      "busy": "You can change the active floor when the robot is not cleaning.",
      "confirm": "Make __name__ the active floor? The robot loads this map, and room cleaning, zones and waypoints then use it.",
      "switched": "__name__ is now the active floor. The map updates in a few seconds.",
      "switchFailed": "Could not change the active floor: __message__"
    },
    "map": {
      "loading": "Loading map…",
      "none": "No map yet. Start a clean, or tap Refresh map & rooms.",
      "loadFailed": "Could not load the map.",
      "refresh": "Refresh map & rooms",
      "refreshRequested": "Map requested. The map and rooms update once the robot has sent them, usually within a minute.",
      "refreshFailed": "Could not refresh the map: __message__"
    },
    "zones": {
      "title": "Zones",
      "empty": "No zones yet",
      "nameLabel": "Zone name",
      "namePlaceholder": "Zone name (for example Under the table)",
      "draw": "+ Draw zone",
      "drawHint": "Drag across the map to draw a rectangle.",
      "nameFirst": "Enter a zone name first.",
      "mapNotLoaded": "The map is not loaded yet. Wait for the map to appear.",
      "tooSmall": "The zone is too small. Draw a larger rectangle on the map.",
      "saveFailed": "Could not save the zone: __message__",
      "delete": "Delete zone __name__",
      "confirmDelete": "Delete the zone __name__?",
      "deleteFailed": "Could not delete the zone: __message__",
      "otherFloor": "Make this floor active to add or delete its zones."
    },
    "waypoints": {
      "title": "Waypoints",
      "empty": "No waypoints yet",
      "nameLabel": "Waypoint name",
      "namePlaceholder": "Waypoint name (for example Kitchen corner)",
      "place": "+ Place on map",
      "placeHint": "Tap the map where the waypoint should go.",
      "nameFirst": "Enter a waypoint name first.",
      "saveFailed": "Could not save the waypoint: __message__",
      "delete": "Delete waypoint __name__",
      "confirmDelete": "Delete the waypoint __name__?",
      "deleteFailed": "Could not delete the waypoint: __message__",
      "otherFloor": "Make this floor active to add or delete its waypoints."
    },
    "status": {
      "title": "Status",
      "state": "State",
      "battery": "Battery",
      "suction": "Suction",
      "mode": "Mode",
      "progress": "Progress",
      "area": "Area",
      "time": "Time",
      "error": "Error",
      "warning": "Warning",
      "room": "Current room",
      "cleanGenius": "CleanGenius",
      "multiFloor": "Multi-floor",
      "areaValue": "__value__ m²",
      "timeValue": "__value__ min"
    },
    "rooms": {
      "title": "Rooms",
      "intro": "Rename or hide rooms, and choose how each room is cleaned by default.",
      "empty": "No rooms found yet. Tap Refresh map & rooms above.",
      "id": "ID __id__",
      "hiddenBadge": "Hidden",
      "originalName": "Dreame name: __name__",
      "name": "Name",
      "nameHint": "Leave empty to use the name from the Dreame app.",
      "hide": "Hide this room",
      "hideHint": "Hidden rooms are left out of flow card lists and widgets.",
      "defaultsTitle": "Default cleaning settings",
      "defaultsHint": "Used whenever this room is cleaned with its own defaults, for example from the Vacuum Rooms widget.",
      "mode": "Mode",
      "suction": "Suction",
      "water": "Water",
      "repeats": "Repeats",
      "useCurrent": "Use current setting",
      "saveFailed": "Could not save the room: __message__"
    },
    "consumables": {
      "title": "Consumables",
      "empty": "No consumable data yet."
    }
  },
  "widgets": {
    "map": {
      "noMap": "No map available",
      "loadFailed": "Could not load the map"
    },
    "consumables": {
      "empty": "No consumable data",
      "allGood": "All parts OK",
      "needsOne": "1 part needs replacing",
      "needsMany": "__count__ parts need replacing"
    },
    "rooms": {
      "floors": "Floors",
      "activeFloor": "Active floor",
      "mode": "Cleaning mode",
      "rooms": "Rooms",
      "cleanHome": "Clean whole home",
      "cleanFloor": "Clean all rooms",
      "cleanRoom": "Clean __name__",
      "cleanRooms": "Clean __count__ rooms",
      "dock": "Dock",
      "pause": "Pause",
      "resume": "Resume",
      "stop": "Stop",
      "statusDetail": "__state__ · __detail__",
      "battery": "Battery __value__%",
      "noRooms": "No rooms found yet. Open the app settings and tap Refresh map & rooms.",
      "commandFailed": "The command did not go through. Try again."
    }
  },
  "api": {
    "errors": {
      "invalidRequest": "Invalid request.",
      "missingDevice": "No vacuum selected.",
      "deviceNotFound": "Vacuum not found.",
      "invalidFloor": "Unknown floor.",
      "invalidRoom": "Unknown room.",
      "noRoomsSelected": "Select at least one room.",
      "invalidMode": "Unknown cleaning mode.",
      "invalidCommand": "Unknown command.",
      "invalidConsumable": "Unknown part.",
      "invalidName": "Names must be 1 to __max__ characters long.",
      "invalidZone": "This zone is not valid. Draw it again.",
      "invalidWaypoint": "This waypoint is not valid. Place it again.",
      "invalidSetting": "Invalid room setting.",
      "notActiveFloor": "Zones and waypoints can only be changed on the active floor.",
      "busyCleaning": "The robot is cleaning. Try again when it has finished."
    }
  }
};
