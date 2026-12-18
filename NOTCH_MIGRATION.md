# Notch Migration — Step 1 Audit

Source UI: `D:\Projects\voxa-notch-gui\voxa-gui` (component `notch/voxa-notch.js`, `notch/notch.css`,
`assets/fonts.css`, `assets/fonts/*.woff2`, settings UI in `studio/index.html`).
Target: `my-voice-app` renderer overlay (`renderer/overlay.*`, `lib/overlay.cjs`, `main.cjs`).

Branch: `new-notch`. One commit per step. No pushes. No changes to voice/model/agent logic.

## 1. How the current overlay works

```
main.cjs  ──overlay.show()/setState()──▶ lib/overlay.cjs (720×640 transparent window, setShape)
   │                                         │ ipc overlay:state
   │ ipc overlay:*  ◀────────────────────────┘
   ▼
preload.cjs  window.voiceAgent  ──▶ renderer/overlay.js (glue, snapshot → kit)
                                        │
                                        ├─ window.VoxaNotch (renderer/notch-kit.js)
                                        └─ window.VoxaOverlayExtras (overlay-extras.js)
```

- Snapshot fields: `visible,status,mode,message,approval,canCopy,streaming,speaking,
  companionEnabled,style,slowMotion,dismiss,expand,stageMax,chatOpen,chatStreaming,chatPreview,
  notifications,feedPreview,download,media,panel,notchSize,notchScale,notchPosition,notchOffsetY,
  notchBehavior,notchCast,notchPalette,companionFollow`.
- Statuses produced by main: `idle,listening,thinking,executing,verifying,approval,answer,driving,
  error,done,chat,feed,media` (driving is the desktop turn, `main.cjs:3018`).
- Glue maps status → kit state (`viewFor`), owns chat state machine, markdown rendering, hit-rect
  batching, hover/pause/resume, hide acknowledgement, audio level (16 FFT bands), cursor.
- Extras layer (`overlay-extras.js`, unchanged by this plan) owns: quick rail, quick settings sheet
  (Look/Voice/Assistant/System), alerts panel, media panel, panel/hit-rect bookkeeping, appearance
  CSS (`--vxe-notch-scale`, `body[data-notch-position]`).
- Main owns: window placement at the display edge (`lib/overlay.cjs`), shape-based hit testing
  (`overlay:hit-rect`), auto-hide/stay-open, media snooze/peek, feed, chat sessions, approvals,
  downloads, clipboard (`overlay:copy`), settings persistence.
- Media already real: `lib/media-smtc.cjs` (SMTC watcher, `overlay:media-control` for
  toggle/next/previous). Today the overlay renders media as a text pill/card only.

## 2. New component API (what it gives us)

`VoxaNotch.mount(root,{fixed,style,cast,mascot:{character,palette,follow,autoBlink},onHitRect,renderText,onFold})`

- States: `idle, listening, thinking, executing, verifying, approval, answer, speaking, happy,
  error, sleep, paused, chat, media` (no `driving`).
- `show(state,{title,text,type,onTyped,mode,size,spoken,lingerMs})`, `applyState`, `setSize`,
  `setText`, `appendText`, `fold/hide`, `setLevel`, `setBands(16)`, `setCursor`, `setMode`,
  `setStyle(island|notch)`, `setCast(bob|girl|boy|couple)`, `setCompanion`, `getHitRect`.
- `pill(text,{progress,cancel,ms})`, `pillClear()`; cancel emits `onAction('download-cancel')`.
- `chat.add/append/clear/setStreaming`; Enter sends to `onChatSend`; Escape collapses.
- `media.set({app,title,artist,art,playing,position,duration})`, `media.clear`,
  `media.options({enabled,autoShow,equalizer,art,tint,hover,peekMs,include,ignore})`, `media.get`,
  `media.open`.
- Actions: `allow, deny, stop, copy (flashes only), retry, settings, collapse, send, media-toggle,
  media-prev, media-next, media-seek(value), download-cancel`.
- Approval Enter/Esc handled inside the component; chat focuses input after 350 ms; `stop` folds.
- New visuals: spring width/height on the root (inline `style.width/height/transform`), media card
  (art, equalizer, progress/seek, transport), compact mini player when playing
  (`[data-playing=true]`), pill exit animation.

## 3. Feature mapping

| Current behaviour | New component | Action |
|---|---|---|
| idle/listening/thinking/executing/verifying/approval/answer/speaking/happy/error/sleep/paused/chat | all present | keep |
| `driving` (desktop) + distinct mascot pose | missing | **state-parity patch**: port `STATES.driving`, `LABEL.driving`, `MASCOT.driving`, `DEFAULT_SIZE.driving`, add to stop regex |
| status→state mapping, titles, defaults, `compactWhenCollapsed` | unchanged names | keep `viewFor` with driving added |
| markdown rendering (`renderText`) | supported | keep renderer |
| chat history/streaming/cancel/preview | same API | keep glue functions as-is |
| approval allow/deny, stop, retry, collapse, settings | same actions | keep |
| copy answer | component only flashes; clipboard stays in main | keep (`overlay:copy`) |
| download/activity pill + cancel | same API | keep |
| feed notifications (pill + text card via idle expanded) | same primitives | keep |
| media text card | new `media` state + media API | swap to `show('media')` + `media.set`, `autoShow:false` (main stays authoritative) |
| media transport (main `overlay:media-control`) | component emits media actions incl. seek | wire `media-toggle/-prev/-next/-seek`; add seek to main + SMTC |
| appearance: style, cast, palette, companion, follow, scale, position, offsetY | setStyle/setCast/setCompanion/mascot.setPalette/setFollow; scale/position are app CSS | keep app CSS geometry, adapt transform hook (below) |
| hit testing | `onHitRect`/`getHitRect` | keep app shape path (plus extras rects) |
| audio level + 16 bands, speech level, cursor tracking | same API | keep |
| auto-hide/stay-open, pause, fold, panels | app-owned | keep; pause mascot/spring rAF while folded (small component hook) |
| quick rail/settings sheet/alerts/media panel | app extras | keep, adjust CSS selectors only |
| dashboard Notch card | exists (`dashboard.js` ~1685) | Step 4: extend into "Appearance / Notch" with studio appearance + media options, drop studio toys |

## 4. Blocking incompatibilities and decisions

1. **Root transform ownership.** The component writes inline `style.transform` (spring squash) and
   `width/height`. `overlay-extras.css` positions/scales via CSS `transform` on `.vx-notch` and
   `body[data-notch-position=left/right]`, so inline styles override the app's scale/edge rules and
   left/right would shift by half a notch.
   Decision: expose the spring as custom properties (`--vx-sx/--vx-sy`) instead of inline
   `transform`, and multiply them with `--vxe-notch-scale` in the app CSS (center keeps
   `translateX(-50%)`, left/right drop it, origins unchanged). Minimal component patch, no behavior
   rewrite; recorded in the report.
2. **No `driving` state.** Port the four state-map entries + stop regex (same 1:1 data as the old
   kit). No new animation code.
3. **Media metadata gap.** `normalizeMedia` returns only `title,artist,app,playing,canToggle,
   canNext,canPrev`; the new card needs `position,duration` (and optionally `art`).
   Step 3 extends the watcher (SMTC `GetTimelineProperties`) and passes values through; art is
   optional (card falls back to the note glyph). Seek: add `TryChangePlaybackPositionAsync`.
4. **Two media UIs.** Component card + extras media panel can coexist; the panel keeps main's
   `overlay:media-control`. Component `autoShow/hover` disabled so main's snooze/peek/stay-open
   remain the only show/hide authority.
5. **Pause when folded.** Mascot rAF and spring loop run continuously. Add `setPaused(on)` to the
   mascot/notch, called on fold/hide and on panel open; resume on show. Satisfies "pause animations
   when folded" without touching visuals.
6. **Fonts/tokens.** `notch.css` uses `Instrument Sans`, `--spring`, `--spring-bounce`, `--ease-out`,
   `--ember`, `--vx-accent`. Copy `assets/fonts.css` + 7 woff2 into `renderer/assets/`; add the demo
   token block to `overlay-shell.css`. CSP `script-src 'self'; img-src 'self' data:` already allows
   local fonts/scripts and data-URL art (no CSP change).
7. **Shape hit testing stays app-owned** (shape-based, not the demo's
   `setIgnoreMouseEvents`/mousemove toggle) because the app window hosts panels, chat input, and the
   rail.
8. **Extras CSS coupling.** Only `.vx-notch`/`.vx-pill` transform/position rules need edits plus
   hiding when a panel is open; `data-size`/`data-state` reads and rail geometry keep working.
9. **Compact mini player.** With real media, the component decorates a compact idle notch while
   playing; accepted as part of the new design (documented in the final report).

## 5. Step plan

**Step 2 — renderer swap**
- Copy `notch/voxa-notch.js` → `renderer/voxa-notch.js`, `notch/notch.css` → `renderer/notch.css`,
  `assets/` → `renderer/assets/`.
- Apply the four compatibility hooks: spring CSS vars, `driving` state, `setPaused`, nothing else.
- Rewrite `renderer/overlay.js` glue on the new API (same snapshot/chat/audio/cursor/hit paths);
  media state → `show('media')` + `notch.media.set`, `options({autoShow:false,hover:false})`.
- Update `renderer/overlay.html` (fonts.css + notch.css + new script), `overlay-shell.css` tokens,
  `overlay-extras.css` transform/position rules. Delete `notch-kit.js`/`notch-kit.css`.
- Keep extras DOM/panels untouched; verify rail geometry and pill placement under scale.
- Pause animations on fold/panel; resume on show.

**Step 3 — real media**
- Extend `lib/media-smtc.cjs`: watcher emits `position/duration` (seconds, from timeline), optional
  thumbnail left out; add `seek` command (`TryChangePlaybackPositionAsync`, 100 ns ticks).
- `main.cjs`: accept `overlay:media-control {action:'seek',value}`; keep toggle/next/previous.
- Glue: map snapshot media → `{app,title,artist,playing,position,duration}`; clear on no media;
  media actions → `api.overlay.mediaControl(...)`; no fake data paths.

**Step 4 — settings page**
- Open `renderer/settings.html`; add "Appearance / Notch" page section in `dashboard.js` (or new
  renderer asset) with: style, cast, palette, resting size, scale, position, offsetY, behavior,
  motion (on/system/off), companion, follow, fx/affection/equalizer/art/tint, media include/ignore,
  pill demo, state/size previews. `notchMotion` defaults to on and overrides the kit's blanket
  `prefers-reduced-motion` kill; `system` restores it. Reuse existing
  `overlay:settings-catalog`/`overlay:settings-save` and
  `settings:save`; no new IPC unless a field is missing.
- Do not port studio toys: Surprise me, Copy link, confetti, fake activity feed, fake level slider,
  code block, quick tour. No new frameworks; plain DOM like the rest of `dashboard.js`.

## 6. Verification

- `npm run verify` after each step.
- Manual (owner runs the app): every status incl. driving; approval Enter/Esc + buttons; stop/retry/
  copy; chat history/streaming/cancel/preview; download pill + cancel; notification pill + feed;
  media show/hide/transport/seek; style island/notch; scale 80–120; left/center/right; offset;
  auto/stay-open; paused; panels and rail; hit rect at every size/scale/position; reduced motion;
  motion on/system/off (on animates size and content, system follows Windows, off snaps);
  folded state animates nothing.
- Packaging: only `renderer/` additions; confirm fonts appear in the built asar and the overlay
  loads them offline.
