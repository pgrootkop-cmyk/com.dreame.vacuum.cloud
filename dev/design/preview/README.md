# View preview harness

One page that shows the app's five Homey views (app settings, pairing login, and the map, consumables and
rooms widgets) side by side in phone frames, with a mock `Homey` object, a mock backend and realistic
Contract A data. Nothing here ships: `dev/` is in `.homeyignore`.

## Open it

**Over HTTP (recommended).** Live files, any base path:

```sh
python3 -m http.server 8000            # in the repo root
open http://localhost:8000/dev/design/preview/
```

To compare git worktrees, serve the **main repo root**, because `.claude/worktrees/*` live inside it. The
"Presets" menu then offers "Main repo" and "UI agent worktree" next to "This checkout".

**From file://.** Browsers block `fetch()` on `file://`, so the harness reads a snapshot instead:

```sh
node dev/design/preview/bundle.mjs     # writes dev/design/preview/views.bundle.js
open dev/design/preview/index.html
```

The bundle holds this checkout's production views, `locales/en.json`, the widget manifests and every
variant. Other base paths need HTTP. Over HTTP the bundle is only a fallback when a fetch fails.

## Controls

| Control | What it does | URL parameter |
|---|---|---|
| Source | Production (files under a base path), Variant A / B / C, or Per view | `source=prod|a|b|c|mixed`, `mixed=settings:a,map:b,…` |
| Base path | Root of a checkout whose production views to load (`settings/index.html`, `widgets/*/public/index.html`, …) | `base=` |
| Scenario | Which fixture household the mock backend serves | `scenario=` |
| Widget vacuum | Which vacuum the widgets are bound to (scenarios with two vacuums) | |
| Theme | Light or dark: sets `homey-dark-mode` and the dark Homey variables inside every frame | `theme=light|dark` |
| Frames | 360 × 800, 375 × 667, 393 × 852, 412 × 915. One size puts all views in one row | `frames=360x800,412x915` |
| Views | Which views to show | `views=settings,pair,map,consumables,rooms` |
| Zoom | Scales the frames, not the content | `zoom=0.7` |
| Network | Latency (fast / normal / slow) and "Fail API calls" for error states | |
| Log | Every API call (with route checks), Homey call, warning and console error | |

Per frame: reload, widget settings (edit `getSettings()` values; the frame reloads), open the source file.

## Scenarios

| id | What it shows |
|---|---|
| `docked` | L20 Ultra on its dock; aliases, a hidden room, per-room defaults, mixed consumables |
| `cleaning` | Mid-clean in the Kitchen; position, progress, area, time and battery move every second |
| `paused` | A room clean paused in the Living Room |
| `multifloor` | X40 Ultra with two floors, charging at 38 %, CleanGenius on |
| `error` | "Robot is stuck" error plus a maintenance warning |
| `fresh` | Just paired: no map, no rooms, no consumables. "Refresh map & rooms" makes them appear after ~3 s |
| `two` | Two vacuums (X40 Ultra with floors, vacuum-only D10 Plus) for the settings picker |
| `many` | 14 rooms with long names, for wrapping and label density |

Commands change the shared state: start a clean in the rooms widget and the map widget starts tracking,
reset a part in one view and the others pick it up on their next poll. Pause, resume, stop, dock (returns,
then charges), locate (toast), switch floor, room settings, zones and waypoints all work.

Pairing test inputs: password `wrong` (bad credentials), an e-mail containing `offline` (network error),
region China (account not found). Anything else logs in and continues to Homey's `list_devices` template
(mocked), then `add_devices`.

## What the mock injects

Each view's HTML is fetched as text, `/homey.js` and `/homey-widget.css` references are removed, and three
things are put at the top of `<head>`: a `<base>` pointing at the view's folder, the emulated Homey
stylesheet, and a script that installs `Homey` before the view's own scripts run.

| View type | `Homey` API (as documented, see `../HOMEY-UI-RULES.md`) | Lifecycle |
|---|---|---|
| Settings | `get`, `set`, `unset`, `on`, `api` (callback, or Promise without a callback), `alert`, `confirm`, `popup`, `openURL`, `__`, `ready` | `onHomeyReady(Homey)` after DOMContentLoaded; the page stays hidden until `ready()` |
| Widget | `ready({height})`, `api` (Promise), `on`, `__`, `getWidgetInstanceId`, `getSettings`, `setHeight`, `popup`, `hapticFeedback`, `getDeviceIds` | same; Homey's loader shows until `ready()`; height from `widget.compose.json`, `ready({height})` or `setHeight` |
| Pairing | `emit` (Promise), `on`, `showView`, `nextView`, `prevView`, `done`, `alert`, `confirm`, `__`, `setTitle`, `setSubtitle`, `setNavigationClose`, `showLoadingOverlay`, `hideLoadingOverlay`, `getViewStoreValue`, `setViewStoreValue`, `getOptions`, `getZone`, `createDevice`, `getCurrentView`, `popup` | `Homey` is global at parse time |

`data-i18n` elements are filled automatically, like Homey does. Strings come from `<base>/locales/en.json`,
laid over a bundled snapshot (`lib/strings.js`), so real strings win and missing keys still resolve.

The harness flags, in the log:
- a widget calling a route its `widget.compose.json` does not declare ("needs a new route");
- reading a `Homey` property that is not in that view type's documented API (for example `Homey.confirm`
  in a widget);
- a missing `onHomeyReady`, `Homey.ready()` not called within 8 s, height set in both the manifest and
  `ready()`;
- console errors and uncaught exceptions inside any frame.

**The Homey stylesheet is emulated** (`lib/homey-theme.css`). Athom publishes the class and variable names
but not their values, so colours, radii and the font are stand-ins. Check final rendering on a real Homey.

## Data

- `lib/fixtures.js`: the scenarios, built from Contract A (`VacuumData`, `Room`, `Consumable`) in
  `docs/upgrade-2026-11/09-implementation-plan.md`. All names are synthetic.
- `lib/mapgen.js`: renders authored floor plans into the `getRenderedMap` shape (`pixels` as base64 RGBA,
  `width`, `height`, `dark`, `textColor`, `chargerPos`, `roomLabels`, `robotPos`, `mapMeta`), using
  Tasshack's colour schemes and the app's neighbour colour rule, with wood, tile and carpet textures and
  the cleaning path.
- `lib/backend.js`: every `api.js` route and the widget routes, with `api.errors.*` messages, latency,
  failure injection and a simulated clean.
- Proposed contract fields the fixtures already include: `Room.colorIndex`,
  `roomLabels[].id` / `colorIndex`, `robotPos.angle`.

## Files

```
preview/
  index.html          the harness page
  bundle.mjs          writes views.bundle.js for file:// use (zero dependencies)
  lib/harness.js      source loading, mock Homey, frames, dialogs, pairing templates
  lib/backend.js      mock app API
  lib/fixtures.js     scenarios
  lib/mapgen.js       map renderer
  lib/strings.js      English strings snapshot
  lib/homey-theme.css emulated Homey stylesheet (widget variables, Style Library classes)
  lib/harness.css     harness chrome
../variants/          the design variants, their meta.js files and the gallery (variants/index.html)
```
