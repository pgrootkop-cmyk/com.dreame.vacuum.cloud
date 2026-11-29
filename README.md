<p align="center">
  <img src="assets/images/large.png" width="150" />
</p>

# Dreame

Control your Dreame robot vacuum with Homey via the Dreame Home cloud API.

> **Have a Matter-compatible Dreame vacuum?** Try [Dreame Matter Cleaner](https://homey.app/nl-be/app/com.dreame.cleaner.pro/Dreame-Matter-Cleaner/) first — it offers local control without cloud dependency. This app is mainly intended for older or non-Matter Dreame vacuums that can only be controlled via the Dreame Home cloud API.

![The app settings page, and the Rooms, Map and Consumables widgets](.github/assets/overview.png)

## Usage

1. Install the app from the Homey App Store
2. Add a device and select **Dreame** > **Robot Vacuum**
3. Enter your Dreame Home e-mail address and password. Leave the server region on **Detect automatically** (or pick it yourself)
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
| **Cleaning** | Start, pause, resume, stop, return to dock, spot cleaning, clean the whole home with a chosen mode, suction and water level |
| **Cleaning Modes** | Sweeping, Mopping, Sweeping & Mopping, Mopping after Sweeping |
| **Suction Level** | Quiet, Standard, Strong, Turbo, plus Max+ on supported models |
| **Water Volume / Mop Humidity** | Low, Medium, High (written to the right property on every model, including humidity-based ones) |
| **CleanGenius** | Off, Routine Cleaning, Deep Cleaning, with Vacuum & Mop or Mop after Vacuum. Temporarily paused when a flow asks for specific settings and restored afterwards |
| **Cleaning Route** | Standard, Intensive, Deep, Quick (only the routes your model and mode allow) |
| **Mopping Type** | Daily, Accurate, Deep (models without cleaning route) |
| **Mop Wash Frequency** | By room, or every 5/8/10/15/20/25/30/35 m² (range depends on the model) |
| **Rooms** | Rooms are read from the robot's map, per floor. Clean any combination of rooms: pick suggestions or type names ("Kitchen, Hall, Office"). Give rooms an alias, hide rooms, and set default suction, water, passes and mode per room in the app settings. "Vacuum rooms" and "Mop rooms" cards, "Clean rooms by name" for tags/variables, and room-ID cards. Room started/finished triggers and an "is cleaning room" condition |
| **Multi-floor** | Automatic detection of multi-floor maps. Per-floor rooms, zones and waypoints. Room and zone cards switch to the right floor first. Floor selector in the app settings |
| **Zones & Waypoints** | Draw zones and place waypoints on the map in the app settings, then clean a zone or send the robot to a waypoint from a flow, optionally stopping there |
| **Dreame Shortcuts** | Run shortcuts from the Dreame Home app and trigger a flow when a (specific) shortcut finishes |
| **Base Station** | Self-clean the mop, start/stop drying, drying time, auto-empty and its frequency, draining, station cleaning, mop wash level, water temperature, auto-drying, off-peak charging (with time window) |
| **Consumables** | All parts your model reports (up to 18: brushes, filter, sensors, mop pad, silver ion, detergent, squeegee, deodorizer, scale inhibitor and more) with % and hours left, a "part is low" trigger, a "part needs replacing" condition and one reset card for every part |
| **Errors & Alarms** | Errors and warnings filtered like the Dreame app (no false alarms while docked), Homey alarms for problem, stuck and dust bin full, clean water empty and dirty water full, and a "clear warning" card |
| **Sensors** | Battery, cleaned area, cleaning time, progress, current room, last clean area/duration, total cleaned area, and the status of the dock, tanks, dust bag and mop pads |
| **Widgets** | Live map (5 color schemes, robot and charger position), Rooms (pick rooms and start cleaning from the dashboard), Consumables (all parts with time left, optional reset) |
| **App Settings** | Status with the next part due, every room as a care strip (mode, suction, water, passes; tap a symbol to change it), parts with a two-tap reset, the map per floor with numbered rooms, zone/waypoint editor, details |
| **Real-time updates** | Each vacuum has its own encrypted MQTT connection to Dreame for instant updates, with adaptive polling as a fallback |
| **Flow Cards** | 47 action cards, 21 condition cards, 23 trigger cards (plus deprecated cards that keep old flows working) |

## Not Supported

Some features available in the Dreame Home app or in [Tasshack/dreame-vacuum](https://github.com/Tasshack/dreame-vacuum) (Home Assistant) cannot be implemented on Homey due to platform limitations:

| Feature | Reason |
|---------|--------|
| **Interactive map editing** | The map widget shows rooms, the robot and the charger, and the Rooms widget starts room cleans, but dividing or merging rooms has to happen in the Dreame Home app. |
| **Live camera feed** | Homey does not support real-time video streams from devices. |
| **Virtual walls / no-go zones** | Requires interactive map editing — not possible on Homey. Configure these in the Dreame Home app. |
| **Furniture / obstacle detection** | Visual AI detection results require an image/map overlay. |
| **Cleaning history / statistics** | Homey has no UI for historical charts or session logs. Current session data (area, time) is available. |
| **Custom room schedules** | Dreame schedules are managed in the Dreame Home app. Use Homey Flows for time-based automations instead. |
| **OTA firmware updates** | Not relevant for a Homey app. |

> **In short:** Homey excels at automations (Flow cards), device control, and status monitoring. For map-based features, camera, or visual AI, use the Dreame Home app alongside Homey.

## Supported Devices

Should work with any robot vacuum controllable via the [Dreame Home](https://www.dreame.nl/pages/dreame-home) app, including the **X60**, **X50**, **X40**, **X30**, **L40**, **L20**, **L10**, and other models. Model-specific behaviour (which settings exist, map encryption, state codes) follows the device database of [Tasshack/dreame-vacuum](https://github.com/Tasshack/dreame-vacuum) (600+ models). Tested by the developer with a Dreame X40 Ultra, and by users with many other models.

## Where to Find the Settings

The app has settings in two different places:

- **App settings** (map, zones, waypoints, floor selector, status overview):
  Homey app → **More (…)** → **Apps** → **Dreame** → **Configure app**.
  This opens the app settings page with the rendered map, the zone/waypoint editor, the floor selector (multi-floor devices only), and consumable health bars.

- **Device settings** (consumable alert threshold, server region, multi-floor management, sweeping mode mapping):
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

**Which region should I pick?**

Leave it on **Detect automatically** when adding your vacuum: the app finds the server that holds your account and vacuums. Australian and New Zealand accounts live on the Singapore server, so pick **Singapore** if you choose manually.

**What do the symbols under each room mean?**

Each room has a care strip with four slots: cleaning mode, suction (dots), water (dots) and passes (×N). Full-strength symbols are the room's own defaults. Muted symbols are the robot's current settings, which a room clean uses when the room has no default of its own. A crossed symbol is not used by that mode (no suction when only mopping, no water when only vacuuming). Tap a symbol to change it.

**How do I delete a zone or waypoint?**

In the app settings, tap the × next to it and then **Delete** within 4 seconds. Switching floors is confirmed the same way.

**Can I clean several rooms with one card?**

Yes. In "Clean rooms", "Vacuum rooms" or "Mop rooms", type the room names separated by commas (for example `Kitchen, Hall, Office`) and pick the suggestion that combines them. To pass room names from a tag or variable, use **"Clean rooms by name"**.

## Disclaimer

This app is not affiliated with Dreame Technology. The Dreame Home API is reverse-engineered and may change without notice.

## Reporting Issues

Found a bug or have a feature request? First try the [test version](https://homey.app/a/com.dreame.vacuum.cloud/test/): it may already fix it. Still there? Open an [issue](https://github.com/pgrootkop-cmyk/com.dreame.vacuum.cloud/issues) or reply in the [forum topic](https://community.homey.app/t/152442), and include:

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
