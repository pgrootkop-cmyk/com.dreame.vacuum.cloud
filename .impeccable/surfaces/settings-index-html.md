---
version: 1
slug: "settings-index-html"
primary_target: "settings/index.html"
related_targets: ["widgets/rooms/public/index.html","widgets/vacuum-map/public/index.html","widgets/consumables/public/index.html","drivers/vacuum/pair/login.html"]
---

# Surface brief: Dreame settings page and companion views

## Scope and visitor mode
- Primary surface: the app settings page (`settings/index.html`), mode **Operate**.
- Same world, related surfaces: pairing login, Rooms, Map and Consumables widgets.
- Phone first (Homey mobile app web view, ~390 px wide), light and dark; the Homey web app at desktop width must not break.

## Audience, job, constraints
- The owner during setup: names and hides rooms, sets per-room defaults, checks status and parts (their two key tasks), draws zones and waypoints, picks the floor.
- Must not feel foreign inside Homey or busy on a phone (confirmed). Standard Homey controls only.
- Every current function keeps working: vacuum and floor picker, map refresh, zone and waypoint editors, room editor, consumables with two-step reset, status.

## Chosen direction and memorable moment
Care Label, chosen with all cards approved; the user handed the call to the roll. Memorable moment: each room reads as one care strip of pictograms, and tapping a pictogram changes that setting in place.

## Unresolved decisions
- Exact pictogram set (drawn in-house as inline SVG; no external assets).
- Widget densities are settled per widget during their builds.

## Direction contract
THESIS: The settings page is the robot's care label: each room and each part carries its instructions in one glanceable strip. It refuses the category default of grey grouped rows that hide every value behind a chevron.

OWN-WORLD: Dreame champagne #E8DEC1 woven bands with a stitched inner edge, bronze #6E4E22 text, ink #121212 on a calm #F4F4F4 page, and white rounded cards (16 px). Care pictograms share one line weight: a fan with level dots, a drop with level dots, vacuum and mop glyphs, and ×N for passes. Rating-plate labels are set in small caps. Champagne is reserved for the one next action. Dark mode uses gold #C9A971 bands on #1C1D1D cards.

STORY: The owner sees what the robot is doing and which part needs care, sets each room's strip by tapping its pictograms, and trusts that every cleaning path honours it.

FIRST VIEWPORT: The title with the vacuum picker. A rating plate card: model, state in words plus a shaped marker, battery, next part due as the only champagne action. Index chips with live counts. Four room rows, each with the map's badge number, the room name and its care strip. Parts start at the fold; the map card with numbered badges follows.

FORM: Care Label, grounded candidate 7 of 7, assigned by the roll; seed:1ed8484bdfe2966f. Raises, one per donor:
- Console: resets and robot-moving actions stand apart, outlined until armed.
- Feed: one room owns the editor sheet; the next room is one swipe away.
- Manual: index chips show the page's extent.
- Rail: state is carried by shape and words, never by colour alone.
- Wayfinding: champagne is reserved for the next action.
- Orienteering: map badge numbers equal the row numbers.
- Pick: the map card keeps its numbered badges.
- Canon: standard Homey controls only.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
