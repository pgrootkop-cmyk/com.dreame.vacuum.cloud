# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The views are HTML pages that Homey renders in web views: the Homey mobile app (iOS and Android), the
Homey web app and Homey wall tablets. Homey injects its `Homey` object, stylesheet and theme variables,
and follows the system light/dark theme.

## Users

- **Primary: the owner during setup (confirmed 2026-11-29).** A Homey Pro owner with a Dreame robot
  vacuum that has no Matter support, so the Dreame cloud is the only way in. They pair the robot once,
  then name and hide rooms, set per-room cleaning defaults, pick the active floor, draw zones and place
  waypoints that their flows use, and keep an eye on consumables. Occasional, deliberate sessions,
  usually on a phone.
- The app also ships dashboard widgets that others in the household see daily (map, rooms,
  consumables). They are part of the product but rank after the setup experience.

## Product Purpose

Bring a Dreame robot vacuum into Homey: control, status, rooms, maps, zones, waypoints and consumables
through the Dreame Home cloud, so the robot can join flows and dashboards. Success: the owner can set
the robot up once (rooms, defaults, zones, waypoints) and then clean a named room from a flow or widget
without opening the Dreame app, and sees when a part needs replacing.

## Positioning

The Homey app that renders the robot's own Dreame map (rooms, live position, multi-floor) and lets the
owner edit on it: zones, waypoints, per-room defaults that every cleaning path honours. A competing app
(Dreame Rooms) covers room chips and consumables but has no map editor.

## Operating Context

- Five views: the app settings page (`settings/index.html`), the pairing login
  (`drivers/vacuum/pair/login.html`), and three dashboard widgets (`widgets/vacuum-map`,
  `widgets/rooms`, `widgets/consumables`).
- Widgets sit on the Homey dashboard next to other apps' widgets, with a fixed or content-driven height.
- Data comes from the app's Web API (`api.js`): vacuum state, rooms per floor, zones, waypoints,
  consumables with hours left, a rendered map (RGBA pixels, room labels, robot and charger positions).
- Strings come from `locales/*.json` (English, Dutch, German).

## Capabilities and Constraints

- Settings: vacuum picker, floor picker with an explicit "make active floor", rendered map with
  refresh, zone editor (draw a rectangle), waypoint editor (tap to place), status overview, room editor
  (alias, hide, default mode / suction / water / passes), consumables with a two-step reset.
- Widgets: map (colour scheme, label size, room names, status bar), consumables (optional reset),
  rooms (floor, mode, multi-select rooms, clean / dock / pause / resume / stop).
- Pairing: e-mail, password, server region (detect automatically, or EU, Americas, Asia-Pacific, China,
  Russia, South Korea).
- Nothing in today's layout or controls has to be kept; every function must keep working
  (confirmed 2026-11-29).
- Views must work on a local network: no external fonts, scripts or images at runtime.
- Robot-moving and destructive actions need a deliberate second step.
- The app is not affiliated with Dreame (README disclaimer): views must not present themselves as
  Dreame's own product.

## Brand Commitments

- **Dreame's official design is binding: its palette and its feel** (confirmed 2026-11-29). The user's
  brief: capture Dreame's official design (colours etc.) from Dreame's website and app screenshots, and
  design within Homey's SDK guidelines. "Feel" was confirmed as Dreame's overall character (for example
  its rounded cards and calm, premium tone), not only its colours.
- The app name is "Dreame" (approved for the Homey App Store).

## Evidence on Hand

- Dreame design tokens: `dev/design/tokens.css` (palette from Dreame's brand colours, store
  screenshots, dreametech.com CSS and Tasshack's Dreame map schemes).
- Homey platform rules for settings, pairing and widget views: `dev/design/HOMEY-UI-RULES.md`.
- A preview harness that runs the real views with a mock Homey and realistic data:
  `dev/design/preview/`.
- No user research, analytics or testimonials exist; none may be invented.

## Product Principles

1. **Setup is the main event.** The settings page is where the owner shapes how the robot behaves;
   it must make rooms, defaults, zones and waypoints feel direct and finishable in one sitting.
2. **The map is the product's proof.** Show the robot's own map faithfully and edit on it directly.
3. **State first.** Every view answers "what is the robot doing" before it offers actions.
4. **Dreame's look, Homey's rules.** Dreame's palette and feel carry the views; Homey's platform
   constraints (web view, theme, widget sizing, local-only assets) are respected.
5. **Safe by default.** Anything that moves the robot or deletes data asks for a second step.

## Accessibility & Inclusion

- WCAG 2.2 AA contrast in light and dark themes; touch targets of at least 44 × 44 px.
- Touch first; visible keyboard focus in the Homey web app.
- Respect `prefers-reduced-motion`.
