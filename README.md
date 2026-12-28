<p align="center">
  <img src="assets/images/large.png" width="150" />
</p>

# Dreame

Control your Dreame robot vacuum, SF25 WiFi food waste processor or FP10 air purifier with Homey via the Dreame Home cloud API.

> **Have a Matter-compatible Dreame vacuum?** Try [Dreame Matter Cleaner](https://homey.app/nl-be/app/com.dreame.cleaner.pro/Dreame-Matter-Cleaner/) first — it offers local control without cloud dependency. This app is mainly intended for older or non-Matter Dreame vacuums that can only be controlled via the Dreame Home cloud API.

## Usage

1. Install the app from the Homey App Store
2. Add a device and select **Dreame** > **Robot Vacuum**
3. Select your Dreame Home region, enter your email and password, and log in
4. Select your robot vacuum from the list

> **Important:** Only email/password login is supported. Third-party login (Google, Apple, etc.) is not supported.

### Setting up a password in the Dreame Home app

If you signed up using Google, Apple, or another third-party login, you need to set a password first:

1. Open the **Dreame Home** app on your phone
2. Go to **Profile** (bottom right) > **Settings** (gear icon)
3. Tap **Account and Security**
4. Tap **Password** and set a new password
5. Use your email and this password to pair in Homey

> **Tip:** We recommend using a separate Dreame Home account for Homey to avoid potential session conflicts.

## Supported Features

| Feature | Details |
|---------|---------|
| **Cleaning** | Start, Stop, Pause, Return to Dock |
| **Cleaning Modes** | Sweeping, Mopping, Sweeping & Mopping, Vacuum then Mop |
| **Suction Level** | Quiet, Standard, Strong, Turbo |
| **Water Volume** | Low, Medium, High |
| **CleanGenius** | Off, Routine Cleaning, Deep Cleaning (with auto-start) |
| **CleanGenius Mode** | Vacuum & Mop, Mop after Vacuum |
| **Cleaning Route** | Standard, Intensive, Deep, Quick |
| **Mop Wash Frequency** | By Room, every 5/10/15/20/25 m² |
| **Dock Features** | Auto Empty, Self Clean, Drying, Draining |
| **Consumables** | Main Brush, Side Brush, Filter, Mop Pad, Sensor (with reset) |
| **Sensors** | Battery, Cleaned Area, Cleaning Time, Total Cleaned Area, Error Status, Current Room |
| **Multi-floor** | Automatic detection of multi-floor capability. Per-floor rooms, zones, and waypoints. Floor selector in app settings. Floor-aware flow cards with auto-switch. Single-floor devices are unaffected |
| **Room Cleaning** | Room discovery via MQTT + cloud map download. Single/multi-room cleaning with autocomplete selection or manual room ID entry, per-room suction/water/repeats/mode. Multi-room cleaning also supports comma-separated room names, matched case-insensitively on the current map; unknown or ambiguous names cause an error. Cards with explicit settings temporarily turn off the Dreame app's customized (per-room) cleaning, which would otherwise override them, and turn it back on when the task ends. Simple room cleaning cards that use the vacuum's current settings, including customized cleaning. Per-room trigger cards (start/finish) |
| **Zone Cleaning** | Draw custom zones on the map in app settings. Clean zones via flow cards with configurable repeats. Zone cleaning finished trigger with optional zone name filter |
| **Waypoint Navigation** | Place waypoints on the map in app settings. Navigate the robot to any point via flow cards |
| **Dreame Shortcuts** | Run shortcuts configured in the Dreame Home app directly from Homey flow cards |
| **Cleaning Finished** | Trigger fires when the vacuum finishes cleaning and returns to the dock. Works with zone cleaning too. Mid-clean dock visits for mop washing are ignored while the robot reports an active task |
| **Live Tracking** | Real-time robot position on map widget and settings page during cleaning (~5s updates) |
| **Current Room** | Shows which room the robot is in — live during cleaning, dock room when charging |
| **Dashboard Widget** | Live vacuum map with 5 color schemes (Dreame Light/Dark, Mijia Light/Dark, Grayscale), configurable label sizes, robot & charger position |
| **Consumables Widget** | Dashboard widget with color-coded health bars for Main Brush, Side Brush, Filter, Mop Pad, and Sensor |
| **App Settings** | Device overview with rendered map, zone/waypoint editor, floor selector, status grid (incl. CleanGenius & multi-floor status), per-floor room list, and consumable health bars |
| **Carpet** | Carpet Boost toggle, Carpet Sensitivity (Low/Medium/High), Carpet Cleaning mode (Avoidance/Adaptation/Remove Mop/Vacuum & Mop/Ignore) |
| **Dock Settings** | Mop Wash Level, Water Temperature, Auto Empty Frequency, Mop Pressure, Drying Time, Volume |
| **Toggles** | Child Lock, Resume Cleaning, Tight Mopping, Silent Drying, DND |
| **Status** | Charging Status, Dock Cleaning Status, Drying Progress, Drainage Status, Detergent Status, Hot Water Status, Water Tank, Dirty Water Tank, Dust Bag, Dust Collection |
| **Real-time MQTT** | Persistent connection to Dreame MQTT broker for instant property updates and room discovery. All 35+ properties pushed via MQTT — ~80% fewer API calls |
| **Adaptive Polling** | Automatic poll interval adjustment: 60s idle / 15s cleaning with MQTT, 5s fallback without. MQTT health monitoring with automatic fast-poll recovery |
| **Mopping Type** | Standard, Deep, Quick — controls mop pad scrubbing intensity |
| **Flow Cards** | 38 action cards, 19 condition cards, 19 trigger cards |

Custom Dreame capabilities have icons for the standard Homey device widget; availability depends on the device and widget configuration.

The app's flow cards, capabilities, settings and widgets support English, Italian, French, German and Spanish. Default room names use Homey's language; custom room names are preserved.

For vacuum warning code 122, the app checks the cloud's detailed fault list and reports the first specific fault. Without a specific fault, 122 is only a notice (for example "mop pad cleaned") and is not reported as an error; lookup failures are logged. Error descriptions use community protocol mappings and may vary by model or firmware.

### Dreame SF25 WiFi

Add **Dreame SF25 WiFi** using the Dreame Home account already configured in this app, if any. This separate driver discovers model `dreame.fwd.u2527`; the vacuum driver and map widgets remain specific to robot vacuums. Reconnecting the account from the SF25 repair screen updates the shared credentials for all devices in the app.

The device tile shows status, program, remaining time, chamber temperature and humidity, cycle energy, filter life and days until filter cleaning, error code, lid state, child lock and silent mode. Energy is reported in kWh for the current cycle and may reset; it is not a lifetime consumption counter. Error code 0 means no error and 1 indicates an open lid; other codes are shown as reported by the device.

The **Start SF25 processing** Flow action starts the processing program directly. Other Flow cards can select processing or self-cleaning, stop the program, pause or resume a running program, change child lock or silent mode, check whether the device is running, and react to status changes. The status trigger's token is the protocol-independent value `working`, `standby` or `suspended`. Extra drying is started automatically by the appliance and cannot be started manually here. Remote lid opening is deliberately not supported.

The SF25 is polled through the cloud every 15 seconds; changes are not instantaneous and brief transitions may be missed. If the cloud acknowledges a read without returning its result, the read is retried once. Failed responses report only their types and numeric codes, not credentials or device identifiers. Missing readings are cleared rather than treated as current values. If the cloud reports the SF25 as unreachable (code 80001, e.g. while its WiFi is briefly offline), the last values are kept and the device is only marked unavailable after about one minute of consecutive failures; it becomes available again on the next successful poll. Commands rejected while the device is suspended attempt to wake it and are retried only after the device reports that it has woken; rejected or unconfirmed commands fail. This integration is based on [community protocol observations](https://github.com/maestrea76/HA-Dreame-SF25-WiFi-Integration), not an official Dreame specification.

### Dreame FP10 air purifier

Add **Dreame FP10** from the same Dreame Home account already used by the app. The separate driver discovers `dreame.airp.u2513` and polls the cloud every 30 seconds. It offers power, Auto/Sleep/Custom/Pet modes, custom fan speed, ambient light, child lock, key sound, filter self-cleaning and Flow cards. Setting fan speed selects Custom mode; changing light brightness disables the breathing effect.

**Standby is real standby, not a simulated low-speed mode.** Depending on the device and firmware it may disconnect from the cloud and require manual power-on. The power and self-cleaning commands are based on community observations and have not been tested with this app on physical hardware; a successful command response does not prove that the appliance acted on it.

The driver exposes the community-mapped air quality, PM2.5, humidity, temperature, HEPA and hair-filter readings when available. Community sources disagree about some sensor addresses and filter meanings on FP10 firmware, so compare these readings with Dreame Home before relying on them. A temperature of zero is treated as unavailable, as in one community integration. Missing or invalid readings are not presented as current measurements. See the [community FP10 mapping](https://github.com/iblur01/dreame-fp10-hacs) and [independent observations](https://github.com/rchen14b/ha-dreame-fp10) for protocol limitations.

## Not Supported

Some features available in the Dreame Home app or in [Tasshack/dreame-vacuum](https://github.com/Tasshack/dreame-vacuum) (Home Assistant) cannot be implemented on Homey due to platform limitations:

| Feature | Reason |
|---------|--------|
| **Interactive map / room selection** | The dashboard widget shows a rendered map with rooms, but tapping rooms to start cleaning is not possible. Use Flow cards for room cleaning. |
| **Live camera feed** | Homey does not support real-time video streams from devices. |
| **Virtual walls / no-go zones** | Requires interactive map editing — not possible on Homey. Configure these in the Dreame Home app. |
| **Furniture / obstacle detection** | Visual AI detection results require an image/map overlay. |
| **Cleaning history / statistics** | Homey has no UI for historical charts or session logs. Current session data (area, time) is available. |
| **Custom room schedules** | Dreame schedules are managed in the Dreame Home app. Use Homey Flows for time-based automations instead. |
| **OTA firmware updates** | Not relevant for a Homey app. |

> **In short:** Homey excels at automations (Flow cards), device control, and status monitoring. For map-based features, camera, or visual AI, use the Dreame Home app alongside Homey.

## Supported Devices

Should work with any robot vacuum controllable via the [Dreame Home](https://www.dreame.nl/pages/dreame-home) app, including the **X60**, **X50**, **X40**, **X30**, **L20**, **L10**, and other models. Currently only tested with the Dreame X40 Ultra.

## Where to Find the Settings

The app has settings in two different places:

- **App settings** (map, zones, waypoints, floor selector, status overview):
  Homey app → **More (…)** → **Apps** → **Dreame** → **Configure app**.
  This opens the app settings page with the rendered map, the zone/waypoint editor, the floor selector (multi-floor devices only), and consumable health bars.

- **Device settings** (poll interval, consumable alert threshold, server region, multi-floor management):
  Homey app → **Devices** → tap your vacuum → **gear icon** (top right) → **Advanced settings**.

## FAQ

**How do I disable (or re-enable) multi-floor management?**

Go to the **device settings** (Devices → your vacuum → gear icon → Advanced settings) and toggle **"Multi-floor management"** under the General group. When disabled, Homey stops managing floors entirely: the floor selector disappears from the app settings page, flow-card autocompletes no longer show floor labels, and the "Switch to floor" card is disabled. Use this if you prefer to manage maps in the Dreame Home app only, or if floor switching causes problems on your model. Re-enabling refreshes the floor list automatically. The toggle only has effect on vacuums that support multiple maps.

**Why don't my rooms/shortcuts show up in flow cards?**

Rooms and shortcuts are discovered from the Dreame cloud shortly after the app starts, while the vacuum is idle. Make sure the vacuum is docked, wait a minute, then re-open the flow card. If the list stays empty, restart the app (More → Apps → Dreame → ⋮ → Restart) and send a diagnostic report if it persists.

**The "Start vacuuming" ("Begin met stofzuigen") flow card doesn't sweep — it just starts the last cleaning task. Why?**

That card is generated by Homey itself from the vacuum device class — the app cannot rename it. Despite the wording, it is the generic "start" command: it starts (or resumes) a full clean with the currently selected cleaning mode, suction and water settings — the same as pressing play in the Dreame app. To explicitly vacuum without mopping, use **"Set cleaning mode to Sweeping"** before it, or use the room/zone cleaning cards which have their own cleaning-mode option.

**Sweeping and Sweeping & Mopping are swapped on my vacuum. What can I do?**

Different Dreame models (and firmwares) use opposite values for these two modes, and the cloud protocol is undocumented. The app detects the right mapping from the dock type, but if your vacuum still behaves inverted, go to the **device settings** (Devices → your vacuum → gear icon → Advanced settings) and change **"Sweeping / Sweeping & Mopping mapping"** from Auto to **Normal** or **Swapped**.

**Which region should I pick as an Australian user?**

Dreame has no dedicated Australian server — pick **Australia / Oceania (Singapore server)** when pairing (or **Singapore / Australia** in device settings).

## Disclaimer

This app is not affiliated with Dreame Technology. The Dreame Home API is reverse-engineered and may change without notice.

## Reporting Issues

Found a bug or have a feature request? Please open an [issue](https://github.com/pgrootkop-cmyk/com.dreame.vacuum.cloud/issues) and include:

1. **Your exact vacuum model** (e.g. Dreame X40 Ultra, L20 Ultra, L10 Pro)
2. **A description of the problem** — what happened and what you expected
3. **Send a diagnostic report** — in the Homey app, go to **More → Apps → Dreame**, tap the **menu icon (⋮)** in the top right, and select **Send diagnostic report**. This sends recent app logs directly to the developer.

## Roadmap

Features under consideration for future releases:

- **Map rotation** — rotate the map view in settings and widgets.

No timeline or guarantees — these depend on demand and Homey platform capabilities.

## Credits

The Dreame cloud API client in this app is inspired by [Tasshack/dreame-vacuum](https://github.com/Tasshack/dreame-vacuum), the Home Assistant integration for Dreame vacuums.

## License

[MIT](LICENSE)
