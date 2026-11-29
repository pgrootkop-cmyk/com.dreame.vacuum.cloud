---
name: Dreame for Homey
description: The robot's care label. Each room and each part carries its instructions in one glanceable strip.
colors:
  champagne: "#E8DEC1"
  champagne-press: "#CBB794"
  bronze: "#6E4E22"
  champagne-tint: "#F3ECDC"
  gold: "#9B7648"
  stitch: "rgba(110, 78, 34, 0.36)"
  ink: "#121212"
  ink-2: "#6B6B6B"
  page: "#F4F4F4"
  card: "#FFFFFF"
  fill: "rgba(120, 120, 128, 0.12)"
  line: "rgba(18, 18, 18, 0.08)"
  line-strong: "rgba(18, 18, 18, 0.22)"
  good-bar: "rgba(18, 18, 18, 0.62)"
  success: "#147A2E"
  warn: "#A85F0C"
  danger: "#C54242"
  dark-champagne: "#C9A971"
  dark-champagne-press: "#B39257"
  dark-on-champagne: "#1A140A"
  dark-champagne-tint: "#2B251B"
  dark-gold: "#D9C08F"
  dark-stitch: "rgba(217, 192, 143, 0.32)"
  dark-ink-2: "#A1A1A6"
  dark-page: "#131314"
  dark-card: "#1C1D1D"
  dark-line: "rgba(255, 255, 255, 0.1)"
  dark-line-strong: "rgba(255, 255, 255, 0.26)"
  dark-good-bar: "rgba(255, 255, 255, 0.7)"
  dark-success: "#32D74B"
  dark-warn: "#FF9F0A"
  dark-danger: "#FF6961"
typography:
  display-numeral:
    fontFamily: "inherit"
    fontSize: "32px"
    fontWeight: 700
    lineHeight: "40px"
    fontFeature: "tnum"
  headline:
    fontFamily: "inherit"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: "32px"
  title:
    fontFamily: "inherit"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: "28px"
  value:
    fontFamily: "inherit"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: "24px"
  body:
    fontFamily: "inherit"
    fontSize: "17px"
    fontWeight: 500
    lineHeight: "22px"
  body-sm:
    fontFamily: "inherit"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: "20px"
  label:
    fontFamily: "inherit"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: "16px"
    letterSpacing: "0.04em"
    fontFeature: "all-small-caps"
  caption:
    fontFamily: "inherit"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "18px"
rounded:
  slot: "8px"
  strip: "10px"
  control: "12px"
  tile: "14px"
  card: "16px"
  pill: "999px"
spacing:
  hair: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  row: "10px"
  lg: "12px"
  xl: "16px"
  section: "32px"
components:
  button-next:
    backgroundColor: "{colors.champagne}"
    textColor: "{colors.bronze}"
    rounded: "{rounded.control}"
    typography: "{typography.body-sm}"
    padding: "8px 12px"
  button-next-pressed:
    backgroundColor: "{colors.champagne-press}"
    textColor: "{colors.bronze}"
  button-next-dark:
    backgroundColor: "{colors.dark-champagne}"
    textColor: "{colors.dark-on-champagne}"
  button-secondary:
    backgroundColor: "{colors.fill}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "44px"
    padding: "0 16px"
  button-stop:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    rounded: "{rounded.control}"
    height: "44px"
    padding: "0 16px"
  reset-outlined:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    height: "32px"
    padding: "0 12px"
  reset-armed:
    backgroundColor: "{colors.danger}"
    textColor: "#FFFFFF"
    rounded: "{rounded.card}"
    height: "32px"
    padding: "0 12px"
  care-strip:
    backgroundColor: "{colors.champagne-tint}"
    textColor: "{colors.bronze}"
    rounded: "{rounded.strip}"
    height: "44px"
  care-strip-selected:
    backgroundColor: "{colors.champagne}"
    textColor: "{colors.bronze}"
  index-chip:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "36px"
    padding: "0 11px"
  room-badge:
    rounded: "{rounded.pill}"
    size: "28px"
    typography: "{typography.caption}"
  card:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.card}"
    padding: "12px 16px"
  card-dark:
    backgroundColor: "{colors.dark-card}"
---

# Design System: Dreame for Homey

## Overview

**Creative North Star: "The Care Label"**

Every view reads like the label sewn into an appliance: a woven champagne band with a stitched inner edge, carrying the instructions in pictograms that share one line weight. A room's cleaning defaults sit in one strip of four fixed slots, so the eye compares rooms down a column instead of opening each one. The robot's state reads like a rating plate: small-caps lettering over a large value.

The views live inside Homey (mobile app web view, web app, dashboard), so the type is Homey's own font and the controls are Homey's standard controls. Dreame's palette and calm, premium tone sit on top of them: white 16 px cards on a pale grey page, bronze text on champagne, and one champagne fill for the action that comes next. Density is moderate and touch-first. Every tappable thing is at least 44 px tall, including each slot of a strip.

Light and dark are one system with swapped values. Dark mode turns the champagne band to gold on near-black cards. Colour never carries meaning on its own: every state has a shape and a word, and every badge carries the number that the map shows.

**Key Characteristics:**
- Woven champagne bands with a dashed, stitched inner edge, inset 2 to 4 px.
- Care pictograms in one stroke weight (1.7 on a 24 grid, round caps).
- Four-slot care strips: mode, suction, water, passes.
- Champagne fill reserved for the next action.
- State shown by a 12 px shape plus a word, coloured second.
- Room badges with the map's number and the map's colour.
- Destructive and robot-stopping actions outlined until armed.

## Colors

A warm, quiet neutral system with one woven accent: Dreame champagne and its bronze lettering on white and pale grey.

### Primary
- **Woven Champagne** (`champagne`; dark `dark-champagne`): the solid band. It fills the next-action button (the plate's "next part due", Save on an edited room, Save zone, Clean in the rooms widget, Log in on pairing), and the care strip of the room being edited or selected. Pressed state steps down to **Pressed Champagne** (`champagne-press`).
- **Label Bronze** (`bronze`; dark `dark-on-champagne` on the band, `dark-gold` on the tint): text and pictograms on champagne and on the tint. Measured 5.6:1 on champagne.

### Secondary
- **Champagne Tint** (`champagne-tint`; dark `dark-champagne-tint`): the resting care strip, the consumables summary band, the pairing note, the selection highlight, and the flash on a part that the plate links to.
- **Thread Gold** (`gold`; dark `dark-gold`): focus rings (2 px, offset 2 px), the text caret, spinner heads, and the outline while drawing a zone. It is never a fill.
- **Stitch** (`stitch`; dark `dark-stitch`): the 1 px dashed inner edge of every band, and the 1 px dividers between strip slots.

### Tertiary
- **Status** (`success`, `warn`, `danger`; dark variants): state marks, part levels and bars, the room the robot is in, low battery, and the armed reset. On the champagne tint in light mode, warning and danger text step darker (#8A4D08 and #A33030) to keep AA.
- **Map room colours**: room badges take their fill from the map renderer's colour for that room (light or dark palette, matching the map on screen), with ink #121212 when luminance exceeds 0.55 and white otherwise. These colours are product data from the robot's colour scheme, not UI tokens.

### Neutral
- **Ink** (`ink`, from Homey's text colour when present): primary text.
- **Secondary Ink** (`ink-2`; dark `dark-ink-2`): labels, hints, sub-lines, empty values. Chosen at 5.3:1 because Dreame's own grey falls just under AA.
- **Page** (`page`; dark `dark-page`): the settings ground, set inline on `html` and `body` because Homey paints its own.
- **Card** (`card`; dark `dark-card`): panels, chips, tiles.
- **Fill** (`fill`): neutral control fill, track for part bars, icon discs, the map well, secondary buttons.
- **Line / Strong Line** (`line`, `line-strong`; dark variants): row dividers, and outlines for chips and resets.
- **Good Bar** (`good-bar`): a part bar that needs nothing is ink, not green.

### Named Rules
**The Next Action Rule.** A solid champagne fill marks the next action, plus the strip that action will apply to (the open room, the selected rooms). Everything else is the tint, a neutral fill or an outline. When two unrelated champagne buttons compete in one view, demote one.

**The Shape First Rule.** State is a shape plus a word, coloured last. Active is a filled circle, paused two bars, charging a bolt, docked a rounded square, error a triangle, idle a ring. Due chips and armed resets carry words too ("1 to replace", "Confirm").

**The Calm Bar Rule.** A part with nothing to report shows an ink bar. Warning and danger colours appear only when a part needs care.

## Typography

**Display Font:** Homey's platform font (inherited; no font is loaded)
**Body Font:** the same
**Label Font:** the same, set in true small caps

**Character:** One family in a few weights, so the views sit natively inside Homey. Rating-plate lettering in small caps and tabular numerals give it the appliance feel.

### Hierarchy
- **Display Numeral** (700, 32px/40px, tabular): the battery figure on the rating plate, with a 17 px unit.
- **Headline** (700, 24px/32px): the settings page title, beside the vacuum picker.
- **Title** (700, 20px/28px): section headings. Sections sit 32 px apart, with 10 px below each heading.
- **Value** (600, 17px/24px): rating-plate values. The state line clamps to two lines.
- **Body** (500, 17px/22px): room names in settings. Widgets use 15px/19px, clamped to two lines.
- **Body Small** (500 to 600, 15px/20px): part names, tile values, the next-action label.
- **Label** (600, 14px/16px, 0.04em, all small caps): rating-plate and tile labels.
- **Caption** (400, 13px/18px): hints, original names, hours left, saved notices. Widgets use 12 px for hours left.

Widgets read sizes from Homey's variables where they exist (`--homey-font-size-default` 17 px, `--homey-font-size-small` 14 px, Homey's medium and bold weights).

### Named Rules
**The Rating Plate Rule.** Field labels sit above their values in small caps, never as uppercase tracking and never as a line above a section heading.

**The Tabular Rule.** Every live number (battery, percentages, passes, counts, badge numbers) uses tabular figures.

## Layout

The settings page is a single column inside Homey's settings frame, from 393 px phones to a 720 px panel. Order: the title with the vacuum picker; the rating plate (two cells over a full-width "next part due" cell); a row of index chips that scrolls sideways with an edge fade when it overflows; Rooms; Parts; the map with its floor picker; zones and waypoints; status details.

Rooms are one card of rows split by 1 px lines. Each row is the badge, the name and a chevron, with the care strip indented 38 px under the name so strips line up down the column. One room's editor opens in place, and opening it closes other rooms that have no unsaved changes. In the editor, default fields sit in two columns and drop to one below 420 px.

Tiles (zones, waypoints, status) use an auto-fill grid with a 140 px minimum and an 8 px gap. Widget room grids use a 300 px minimum and a 6 px gap.

Spacing is an observed set, not a strict scale: 2, 4, 6, 8, 10, 12, 16 and 32 px. Card padding is 12 to 16 px, row padding about 10 px, gaps 8 px.

## Elevation & Depth

Mostly flat, with one ambient lift. Cards rest on the page with a faint two-layer shadow. Everything inside a card separates with 1 px lines or inset 1 px outlines, not shadows. The next-action button gets a small warm bronze glow, so the one champagne control sits slightly forward.

### Shadow Vocabulary
- **Card rest** (`box-shadow: 0 1px 2px rgba(18,18,18,0.04), 0 4px 14px rgba(18,18,18,0.05)`; dark `0 1px 2px rgba(0,0,0,0.3), 0 4px 14px rgba(0,0,0,0.25)`): settings panels.
- **Champagne lift** (`box-shadow: 0 2px 8px rgba(110,78,34,0.18)`; widget dark `0 2px 10px rgba(0,0,0,0.4)`): next-action buttons only.
- **Hairline outline** (`box-shadow: inset 0 0 0 1px` line or strong line): chips, tiles, resets and Stop.
- **Segment knob** (`box-shadow: 0 1px 3px rgba(0,0,0,0.14)`): the selected tab in the rooms widget's floor switcher.

### Named Rules
**The Flat Inside Rule.** Inside a card, depth comes from lines and tint, never a second shadow.

## Shapes

Rounded and soft, following Dreame's cards: cards 16 px, tiles and widget room rows 14 px, buttons and bands 12 px, strips 10 px (9 px in widgets), strip slots and the stitched edge 8 px, chips, badges and resets fully round. A stitched band's dashed edge is inset 2 px on strips and 3 to 4 px on larger bands, with its radius reduced by the inset.

Pictograms are drawn on a 24 grid with a 1.7 stroke, round caps and joins, in `currentColor`, at 14 to 18 px (22 px on pairing). A crossed pictogram adds one diagonal stroke from bottom left to top right. Level dots are 4 px circles 2 px apart: filled when on, a 1 px ring at 55 % when off. State marks are filled 12 px shapes on a 12 grid.

## Components

### Buttons
- **Next action** (champagne, bronze text, 12 px radius, champagne lift): the plate's "next part due" is a full-width row button (8 × 12 px padding, 15 px/600, trailing chevron). Homey's primary buttons take champagne through a class override (room Save, zone Save, pairing Log in). Pressed: pressed champagne. A disabled primary drops to the neutral fill with secondary ink and no shadow.
- **Secondary** (neutral fill, ink, 12 px radius, 44 px tall): Dock, Pause, Resume in the rooms widget. The settings room editor's "next room" uses the same fill at 36 px and 10 px radius.
- **Stop** (transparent, danger text, strong hairline outline, 44 px): stands 12 px apart from the other actions.
- **Press**: widget buttons scale to 0.98 over 120 ms.

### Resets (two-step)
Outlined pill, 32 px tall, 13 px (12 px in the widget) medium, strong hairline, labelled "Reset". The first tap arms it: solid danger with white text, reading "Confirm", with an aria label naming the part. It disarms after 4 s or when another reset is armed. The second tap within that window resets the part. Deleting a zone or waypoint and switching floors use the same two taps ("Delete", "Confirm"), never a native dialog.

### Index chips
Pills on the card colour with a strong hairline, 36 px tall, a 16 px pictogram and a live count ("7 rooms", "1 to replace", "1 zone"). A due chip turns warn or danger text and keeps its words. Chips link to their section.

### Cards / Containers
- **Corner Style:** 16 px.
- **Background:** card colour on the page ground.
- **Shadow Strategy:** card rest (see Elevation).
- **Internal Padding:** 12 to 16 px. Rows inside split with 1 px lines.
- **Tiles:** 12 px radius, 10 × 12 px padding, inset hairline instead of a shadow, small-caps label over a 15 px/600 value.

### Inputs / Fields
Homey's standard form inputs, selects and checkboxes, unrestyled except for a gold caret and the gold focus ring. The rooms widget's mode picker is a custom select on the neutral fill (36 px, 10 px radius) with a CSS-drawn chevron.

### Navigation
The rooms widget switches floors with a segmented control: a neutral fill track (10 px radius, 2 px padding), tabs 34 px tall, the selected tab raised on Homey's background with the segment knob shadow. The current floor carries a 6 px green diamond. The settings page has no in-page nav beyond the index chips.

### Care strip (signature)
A tint band, 10 px radius, with a dashed stitch inset 2 px, holding four fixed slots in this order: **mode** (vacuum and/or mop pictograms, joined by "+" or "→" for mop after vacuum), **suction** (fan pictogram plus 4 level dots), **water** (drop plus 3 level dots), **passes** ("×N"). In settings the four slots share the card's width equally. In the widget they are 50, 40, 34 and 22 px. Slots are split by 1 px stitch dividers. The grammar: a **crossed pictogram** means "not used by this mode" (suction when only mopping, water when only vacuuming), a field without a room default shows the **robot's current value at 60 %** (the value a room clean uses), and an en dash at 55 % means the value is unknown. In settings each slot is a 44 px button that opens the room with that setting ready. When the room is open, the strip turns solid champagne and the row stays white. In the rooms widget, selecting a room sweeps champagne across its strip left to right over 320 ms and edges the row and badge in pressed champagne.

### Room badge
A 28 px circle (24 px in widgets) with the room's map number in 13 px/700 tabular figures, filled with that room's map colour and inked for contrast, with a faint inset ring. Falls back to the neutral fill. The number and colour equal the map's badge, so a row can be found on the map at a glance.

### State mark and status
A 12 px state mark before the state in words, on the rating plate, the rooms widget header and the map widget's status bar. In the rooms widget, the active mark pulses a soft ring (2.4 s). Battery appears as a pill on the neutral fill in the widgets, and as the display numeral on the plate. It turns danger at 20 % or below when not charging.

### Part row
A 32 px icon disc on the neutral fill, the name, a bold tabular percentage, then a 6 px bar (3 px radius) with hours left in caption and the reset. Bar and percentage go warn at 30 % or below and danger at 10 % or below, or when the robot reports the part as low. The consumables widget leads with a stitched tint summary band.

### Motion
One easing throughout: `cubic-bezier(0.16, 1, 0.3, 1)`. Durations: chevron 250 ms, editor open 280 ms (fade plus 4 px rise), strip sweep 320 ms, bar width 400 ms, room row colour 200 ms, part flash 1.4 s, spinner 0.8 s linear. With reduced motion, animations and transitions are removed and spinners slow to 2 s.

## Do's and Don'ts

### Do:
- **Do** reserve the champagne fill for the next action and the strip it applies to. Bronze on champagne in light, near-black on gold in dark.
- **Do** keep the care strip's four slots in order and at fixed widths, so rooms compare down a column.
- **Do** use a crossed pictogram for "not used by this mode", the robot's current value at 60 % for a field without a room default, and an en dash only for an unknown value. Never leave a slot blank.
- **Do** pair every state colour with a shape and a word.
- **Do** give room badges the map's number and the map's colour, picking ink by luminance.
- **Do** draw new pictograms on the 24 grid at a 1.7 stroke with round caps, in `currentColor`.
- **Do** keep resets and Stop outlined until armed, with a 4 s window for the second tap.
- **Do** detect dark from Homey's background luminance and swap the `--dl-*` values under `body.dl-dark`. Set the settings ground inline from the page token.
- **Do** keep every tap target at least 44 px tall.

### Don't:
- **Don't** fill a secondary or destructive control with solid champagne.
- **Don't** use green for a part that needs nothing. Its bar stays ink.
- **Don't** load fonts, scripts or images from the network. The views must work on a local network.
- **Don't** restyle Homey's standard controls beyond the champagne primary override, the gold caret and the gold focus ring.
- **Don't** set labels in uppercase with wide tracking. Use true small caps at 0.04em.
- **Don't** add a second shadow inside a card.
- **Don't** present the views as Dreame's own product. The palette is Dreame's, the app is not.
