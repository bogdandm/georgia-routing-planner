# UI design guidelines

The workspace contract in [Features and workspace UX](./features.md) is authoritative
for layout, feature placement, and interaction hierarchy. These guidelines define the
default treatment for presentation details and keep adjacent feature surfaces visually
coherent.

## Place controls with their feature

- Put a control in the contextual feature panel where its result is visible. Reserve
  Settings for application-wide preferences that do not belong to one feature.
- Do not expose the same control in both Settings and a feature panel.
- Group controls by the source or capability they affect. Use the provider or data
  source as the section heading when that context helps users understand the result.
- Place a dependent control immediately after its parent. For example, isoline distance
  follows the Elevation isolines toggle.
- Put advanced repair, diagnostic, or exceptional-behavior controls at the end of their
  group unless they must be handled before the primary controls.

## Maintain a clear visual hierarchy

Use the existing MUI typography variants consistently:

| Element                    | Treatment                        |
| -------------------------- | -------------------------------- |
| Panel title                | Existing shell heading treatment |
| Section or source heading  | `subtitle2`, bold                |
| Control title              | `body2`, regular                 |
| Description or helper copy | `caption`, secondary text color  |

Control labels must not be larger or visually stronger than their section heading.
Descriptions align with the text of the control they explain, not with the checkbox or
switch edge.

Compact checkboxes use a small glyph with no root padding and an 8 px gap before their
label. The glyph aligns with the section content edge; any description aligns with the
label text.

Buttons use the shared theme hover treatment: text and outlined variants receive a
clearly visible color-aware background, outlined buttons strengthen their border, and
contained buttons darken with a stronger shadow. Feature code must not weaken this
feedback without a reviewed interaction-specific reason.

Keep a section's heading and source description on the panel content edge. Put the
section's interactive content in a deliberate, balanced 8 px horizontal inset; checkbox
padding must not create that indentation accidentally. Full-width spatial controls such
as the acquisition calendar are explicit exceptions when an inset would reduce clarity
or usable width.

Use checkboxes for independent boolean options, including layer visibility, rendering
options, corrective processing, and developer controls. Reserve switches for the single
on/off state of a service or object, such as sync, public track sharing, or showing a
marker's weather on the map. Do not mix both kinds in one group.

## Use consistent metric iconography

- Use the horizontal double arrow (`SwapHoriz`) for route distance everywhere. Do not
  substitute a ruler or a one-way arrow in charts, tooltips, summaries, or list rows.
- Use a neutral terrain icon for elevation. Elevation icons do not inherit grade-band
  colors.
- Use northeast and southeast arrows for ascent and descent.
- Use a triangle for grade, rotating it downward for a negative grade. Pair the icon
  directly with the signed percentage; omit redundant `Grade` and `Average` labels in
  compact metric rows.
- Snow has three icons: a snowflake for modelled total depth, a smaller snowflake with a
  clock for fresh snow of the last 72 hours where the total is unknown, and a
  struck-through snowflake for no snow on the ground. Each carries a tooltip with its
  meaning, so values need no text prefix.
- Keep the same metric-to-icon mapping across panels. A compact row may wrap as complete
  icon-value pairs, but an icon must never become separated from its value.
- A formatted quantity such as `8 ч 2 мин` or `3,9 km/h` never wraps inside itself: the
  shared track formatters join its parts with non-breaking spaces, and value cells of
  report tables stay on one line.
- Percents are written without a space before the sign in every locale (`-27%`, not the
  `-27 %` that `Intl` produces for Russian); format them through
  `src/presentation/formatPercent.ts`.

## Use a 4 px spacing grid

Prefer MUI `Stack` spacing and theme units over unrelated one-off margins. Use half
steps of the theme's 8 px unit when 4 px precision is necessary.

- Separate major sections by 16 px and a divider when the source or responsibility
  changes.
- Separate a stack of collapsible sections, such as the open track's details, with a
  full-width divider and 8 px on either side, like the satellite scene list, so a
  collapsed stack still reads as distinct blocks.
- Draw a collapsible section's heading actions, such as add or recalculate, in the
  heading's text color like its chevron, not in MUI's muted default icon color.
- Keep a section heading close to its description, then leave 8 px before its controls.
- Use 12 px between repeated control-and-description rows.
- Use 8 px between a parent control and a compact dependent row.
- Keep a label, slider, and current value on one line when they fit without crowding.
- Do not render empty layout wrappers with margins or gaps; conditional wrappers must be
  conditional with their content.
- Check spacing at the actual panel width. A mathematically consistent gap can still be
  visually excessive when a slider or MUI control contributes internal height.
- Dense spatial grids such as the acquisition calendar may use a tighter internal gap,
  but their surrounding section spacing still follows the 4 px grid.

## Keep contextual panels stable

- Contextual sidebars share one responsive width: 420 px normally and 464 px at the
  extra-large breakpoint (`WorkspaceSidebar.tsx`).
- Switching feature tabs must not move the map because adjacent panels use arbitrary
  widths.
- A different width requires a concrete workflow need and visual review against the
  neighboring panels.

## Style panel header actions consistently

Contextual panel headers (`WorkspaceSidebar.tsx`) use one action style:

- Enabled icon, toggle, and text actions use the primary ink (`primary.main`), never the
  default grey of MUI icon and toggle buttons. Grey is reserved for disabled actions.
  The header applies this color once; do not override it per button.
- The main creation action, such as **New marker** or **Plan route**, is the only
  contained button.
- Mode toggles use outlined 36 px `ToggleButton`s. A one-shot icon action placed in that
  row, such as **Refresh forecast**, takes the same outline and size. Overflow menus
  stay borderless.
- Keep related actions together: an action that belongs to another control, such as
  **Refresh marker weather** next to the weekday button, sits directly beside it, and a
  16 px gap separates that group from the next action.

## Use disclosure for secondary controls

- Put infrequent tuning controls behind a collapsed MUI disclosure when the primary
  workflow does not require them.
- Place the disclosure at the end of the section so it does not interrupt primary
  controls.
- Give the summary a specific name, expose `aria-expanded`, and keep the contents out of
  the accessibility tree while collapsed.
- Do not hide primary actions, required error recovery, or a control users need to
  understand the current map state.

## Keep helper text useful

- Keep helper copy only when it prevents a likely mistake, explains a non-obvious
  consequence, or communicates a limitation.
- Remove text that merely repeats selected values, nearby labels, visible ordering, or
  obvious slider behavior.
- Prefer one concise sentence. Avoid stacking several low-value help lines between
  controls.
- Keep provider and capability wording concrete; avoid generic labels when the data
  source matters.
- Write user-visible copy through Lingui macros so it reaches the `en` and `ru` catalogs
  in `src/locales`, and format numbers and dates with the active `i18n.locale`.

## Review presentation changes

For a changed contextual panel:

1. Compare it with the adjacent feature panel at the same viewport.
2. Confirm panel widths, heading hierarchy, label sizes, text insets, and repeated-row
   spacing.
3. Exercise collapsed and expanded disclosures and verify keyboard access and accessible
   names.
4. Check that removed or moved help copy has not left an empty gap.
5. Capture browser evidence and inspect console errors before handoff.

Prefer focused interaction tests for placement, accessible names, disclosure state, and
ordering. Avoid assertions against generated MUI class names.
