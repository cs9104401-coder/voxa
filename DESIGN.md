# Voxa — Design System ("Apple Dark", via getdesign.md / apple)

Source system: getdesign.md `apple` (SF-style typography, Action Blue accent,
whitespace-led layouts, hairline cards, rounded controls, minimal shadows)
adapted to Voxa's dark dashboard. Tokens live in `renderer/tokens.css` (scoped
to `.dashboard-body`); component styles live in `renderer/dashboard.css`.
Overlays keep their own token set in `renderer/overlay-shell.css`.

## Principles

- **Whitespace and hierarchy carry the layout.** One centered column
  (`--vx-page-max: 720px`) per page, clear page title + subtitle, then stacked
  titled cards. No split panes, no dense dashboards on settings pages.
- **Three stepped dark surfaces.** Canvas `#000000` → card `#17171a` → raised
  control `#26262a`, each separated by a 1px hairline at ~8% white. Inset
  wells use `#0e0e10`.
- **One accent: Action Blue.** `#2997ff` for focus rings, links, icons, active
  nav icons and meter gradient; `#0071e3` fill for primary buttons and
  toggles-on. Nothing else is filled with an accent hue.
- **Flat cards, floating shadows.** Cards are surface + hairline, radius 12px,
  no shadow. Only tooltips, popovers, menus and modals cast a shadow.
- **Inter everywhere.** Headlines and titles 600 with tight tracking
  (`-0.016em`), labels 500, body 400. Fragment Mono only for logs, code and
  keycaps.
- **4/8 spacing, 4/8/12 radii.** `4px` for badges/keycaps, `8px` for controls
  and tooltips, `12px` for cards, `999px` for pills/toggles.
- **One consistent control height.** `--vx-control-h: 38px` for buttons,
  selects, inputs and icon buttons; minimum 32px hit area for every icon-only
  action (info tooltip buttons are 32×32, steppers 38px).
- **Motion is quiet.** 140ms hover/press, 220ms toggles, spring only on
  knobs, expo-out on enters. Everything respects `prefers-reduced-motion`.

## Colors (`renderer/tokens.css`)

| Token | Value | Use |
|---|---|---|
| `--vx-canvas` | `#000000` | app background, sidebar, top bar, dock |
| `--vx-surface` | `#17171a` | cards, panels |
| `--vx-surface-elevated` | `#26262a` | inputs, selects, buttons, active pill |
| `--vx-surface-card` | `#2c2c30` | raised tiles, active cards, tooltip bg |
| `--vx-surface-hover` | `#303035` | hover on raised controls |
| `--vx-well` | `#0e0e10` | inset wells, meter/progress tracks |
| `--vx-hairline` / soft / strong | `rgba(255,255,255,.08/.06/.16)` | borders, dividers |
| `--vx-wash-1/2/3` | `rgba(255,255,255,.04/.07/.10)` | hover washes |
| `--vx-ink` / `--vx-body` / `--vx-mute` / `--vx-ash` | `#f5f5f7` / `#d1d1d6` / `#a1a1a6` / `#8e8e93` | primary → tertiary text |
| `--vx-accent` / `--vx-accent-bright` | `#2997ff` / `#64d2ff` | focus rings, links, icons, meter end |
| `--vx-accent-fill` / hover / pressed | `#0071e3` / `#0066cc` / `#005bb5` | primary buttons, toggle-on |
| `--vx-accent-soft` | `rgba(41,151,255,.16)` | focus ring glow, active wash |
| `--vx-on-accent` | `#ffffff` | text/icons on accent fill |
| `--vx-toggle-off` | `#39393d` | toggle track off |
| `--vx-red` / `--vx-green` / `--vx-yellow` | `#ff453a` / `#30d158` / `#ffd60a` | status only |

Legacy token names (`--vx-line`, `--vx-card`, `--vx-raised`, `--vx-blue`,
`--vx-bad`, `--bg`, `--surface`, `--accent`, …) are aliased to these values so
existing widgets keep working.

Contrast: body/mute text is ≥ 4.5:1 on both `surface` and `surface-elevated`.

## Typography

Inter 400/500/600/700 (bundled `renderer/assets/fonts/`):

- page title 30px / 1.2 / 600 / `-0.02em` (`.page-heading h1`)
- card title 17px / 1.35 / 600 / `-0.016em`
- setting label 14px / 1.45 / 500
- body 14px / 1.55 / 400; description 13px / 1.5 mute
- caption 12px / 1.45; eyebrow 12px uppercase with +0.4px tracking

## Shapes & Spacing

Spacing scale `4 / 8 / 12 / 16 / 20 / 24 / 32 / 40`. Cards `padding: 24px` and
`display: grid; gap: 20px` in `.page-stack`. Radii: xs 4, sm 6, button/input 8,
card 12, xl 16, pill 999.

## Shared Components

- **Page heading:** sticky `.page-top` band on canvas with page h1 + subtitle,
  separated from content by a hairline; scrolls under `.page-scroll`.
- **Card:** `.card` = `surface` fill, 1px hairline, 12px radius, 24px padding,
  no shadow. Header pair: `.card-title` (h2/h3) + `.card-desc` (one-line plain
  summary), `.card-head` margin `0 0 4px`.
- **Setting row:** `.setting-row` = two-column grid
  `minmax(0, 1fr) minmax(0, 252px)`, label + short description left, control
  right-aligned vertically centered; 13px vertical padding, `min-height: 62px`.
  Hairlines appear only between visible siblings
  (`.setting-row:not([hidden]) ~ .setting-row:not([hidden])`), so hidden
  Whisper-only / optional-engine rows never leave stray rules. Collapses to one
  column below 720px. Variants: `.is-block` (full-width stacked control) and
  `.is-stack` (top-aligned control).
- **Info tooltip:** `.info-tip` 32×32 icon button placed beside a label
  (`.setting-label-line`). Static tips use `data-tip` rendered via `::after`;
  dynamic notes wrap `.info-bubble` containing live `.card-note` elements
  (`#asrEngineNote`, `#asrLanguageNote`, `#performancePresetNote`). Bubble =
  280px max-width, `#2c2c30` fill, hairline-strong border, 8px radius, pop
  shadow, 12px text; opens on `:hover` and `:focus-visible`, hidden by default
  (`display: none`) so it never widens the 32px button's scroll box.
- **Stepper:** `.stepper` = `−` button + numeric field with unit suffix + `+`
  button. Buttons 38×38 on elevated surface with hairline; field keeps
  `input[type=number]` semantics, spinner hidden, unit (`.stepper-unit`, e.g.
  "s") placed inside the field; focus-within shows accent border + 3px
  accent-soft ring. JS clamps to `min`/`max` and rounds on change.
- **Input with action:** `.input-action` joins a select/input and a 38×38
  `.icon-button` (microphone refresh) with 8px gap.
- **Meter:** `.meter-box` stacks the input level meter (`.input-meter`, 10px
  tall pill, `well` track, accent-fill → accent-bright gradient fill) with a
  12px right-aligned caption ("Speak to test").
- **Buttons:** `.button` min-height 38px, 8px radius, 0 16px padding; primary =
  accent-fill fill + white 600 label; default/`.ghost` = elevated or
  transparent with hairline border, hover wash; `.danger` = red label, red-soft
  hover. `.icon-button` is a 38×38 square. Press = `scale(.97)`. Disabled =
  opacity .45, no pointer events.
- **Toggle:** `.toggle` is 44×32 (track 24px tall, knob 16px white, 20px
  travel, spring 300ms); off = `toggle-off` `#39393d`, on = accent-fill
  `#0071e3`; hover border brightens, focus-visible outline accent.
- **Input / select / textarea:** elevated fill, 1px hairline, 8px radius,
  38px min-height; select has custom chevron `#a1a1a6` (no native arrow);
  hover brightens border + `surface-hover`, focus = accent border + 3px
  accent-soft ring, disabled opacity .5.
- **Sidebar nav:** `.nav-item` 38px row, 8px radius; active item = filled
  accent-soft pill (`rgba(41,151,255,.16)`) with accent icon and white label;
  hover = white wash; sidebar footer user chip is fully visible above the dock.
- **Dock:** canvas bar with hairline top border, 56px tall, primary "Talk now"
  pill in accent-fill; status dot green; keycaps as hairline chips.
- **Row lists, TTS engine cards, progress track, logs, badges, chips:** share
  the same surface ladder and Action Blue accent (`is-active` cards get accent
  border + accent-soft wash; progress fill uses accent gradient).

## Motion

- Enter/curves: `cubic-bezier(.22,1,.36,1)` expo-out; spring
  `cubic-bezier(.34,1.56,.64,1)` for knobs/toggles; durations 140ms / 220ms /
  420ms.
- Hover: background lifts one surface step + border to `hairline-strong`.
- Press: `scale(.97)`.
- Tooltips: 3px rise + fade at 140ms.
- `prefers-reduced-motion: reduce`: transitions/animations cut to ≤ 0.01ms.

## Do / Don't

- Do keep all color/radius/type/spacing values in `renderer/tokens.css`; raw
  literals in `renderer/dashboard.css` must exactly match a value in
  `tokens.css` (enforced by `scripts/ui-check.cjs` TokenScan).
- Do reuse the shared classes (`.card`, `.setting-row`, `.info-tip`,
  `.stepper`, `.input-action`, `.button`, `.toggle`, `.input`, `.select`) on
  every page rather than page-specific one-offs.
- Do keep one blue accent per view; status hues are for status only.
- Don't add card shadows, glow halos, or warm tints.
- Don't use a second accent hue for buttons, stones, meters, or nav.
- Don't use Syne or Instrument Sans in the dashboard; Inter everywhere.
- Don't leave hidden settings rows with stray dividers or unlabelled controls.
