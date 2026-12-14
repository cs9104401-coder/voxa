# Voxa audit

Baseline: 2026-10-22. This pass read `main.cjs`, `preload.cjs`, every file under `renderer/`, `whisper-server/`, `lib/`, `package.json`, `package-lock.json`, `.gitignore`, and `README.md`. Generated dependency trees (`node_modules`, `whisper-server/.venv`, `__pycache__`) are excluded.

Runtime evidence was also taken from the existing Windows user data at `%APPDATA%\my-voice-app` (`activation.log`, `settings.json`). The log confirms the notch was shown with a fixed `bounds: 460x240`, that microphone capture and Whisper transcription do work, and that every physical keystroke system-wide is written to the activation log.

Status meanings: **Open** = confirmed in the audited source, **Fixed** = changed and statically checked, **Partial** = mitigated but limited by Windows/Electron, **Unresolved** = intentionally unchanged with the reason recorded.

## Critical

| ID | Finding | Location |
|---|---|---|
| C1 | `microphoneEnumerationResolve` is never declared. The assignment creates an accidental global. A timeout or a new request can clear it while another request is pending, so `microphone:enumerate` can hang until its own timeout or resolve the wrong caller. | `main.cjs:126-138` |
| C2 | Normal startup never shows the dashboard. `createSettingsWindow(galleryMode)` passes `show=false` outside gallery mode, and `ready-to-show` only calls `show()` when that flag is true. The `--hidden` login argument exists but is never honored. | `main.cjs:72-75,112` |
| C3 | The tray icon is built with `nativeImage.createFromDataURL()` from an SVG data URL. Electron's `nativeImage` decodes PNG/JPEG, not SVG, so the tray image is empty and `new Tray(icon)` can throw or render no icon. | `main.cjs:81-83` |
| C4 | The 300 ms release tail is stored in one timer. A new activation clears that timer, so the previous `recorder:stop` is never sent. The recorder's `start()` then silently returns while already recording, and the next release submits the previous session's audio. | `main.cjs:97-98`, `renderer/recorder.js:7-8` |
| C5 | `MediaRecorder.onstop` reads mutable outer `recorder`, `stream`, `track`, and `dev` after awaits. A restart can replace them before the callback builds the blob/stats. | `renderer/recorder.js:7` |
| C6 | `saveUi()` always derives `chatProvider`, `activeMode`, and `lastCloudProvider` from optional DOM controls. Saving a dictation toggle, dashboard toggle, hotkey, or memory note saves `activeMode: 'local'` (or switches to cloud) even though the user never changed providers. | `renderer/dashboard.js:28` |
| C7 | The global hook logs every key down/up, for every application, into `activation.log` and IPC. The existing log is 137 KB of ordinary typing. This is both a privacy leak and a performance problem. | `main.cjs:100` |
| C8 | The notch window is fixed at 460×240 while the card is content-sized. The CSS mask is a 440×150 shape stretched to a variable height, with several conflicting `max-height` rules. This produces the black empty area below the card and clipping at larger content sizes. | `main.cjs:44`, `renderer/style.css:2-11` |
| C9 | `hideOverlay()` schedules an untracked 200 ms `setTimeout`. Showing a new state during that window does not cancel it, so the new state can be hidden immediately by the stale hide. | `main.cjs:67` |
| C10 | A new activation can begin between the release tail and `audio:transcribe` setting `turnRunning`, so two recorder sessions or two turns can overlap. The recorder also ignores `start()` while active. | `main.cjs:97-99,155`, `renderer/recorder.js:7` |
| C11 | `ui:save-settings` merges any renderer-supplied object into settings with no schema. Unknown fields, malformed provider URLs, non-boolean approvals, and inconsistent cloud/local state are persisted. | `main.cjs:151` |
| C12 | `npm run selftest -- --static-only` never writes `selftest-report.txt`. The JS collector also descends into `whisper-server/.venv`, so static checks scan generated third-party code. | `selftest.cjs:16-34,89-95` |
| C13 | A second app instance only exits when it is a self-test worker. A normal second launch keeps running and can create a duplicate tray, windows, and global hook. | `main.cjs:14-18` |

## High

| ID | Finding | Location |
|---|---|---|
| H1 | Missed native key-up events leave `pressedKeys` stuck. There is no modifier-state resync from subsequent events and no stale-key recovery. | `main.cjs:100-101` |
| H2 | The hotkey parser only supports A-Z, Space, and F9. The settings editor accepts F10-F12 and digits, then `ui:save-settings` rejects the result with a generic error. | `main.cjs:93-95`, `renderer/dashboard.js:29` |
| H3 | `Alt+...` shortcuts still activate the focused application's menu on Windows. `uiohook` is an observe-only hook and cannot suppress the key. Voxa removes its own menu but cannot stop other apps. | `main.cjs:95-100,112` |
| H4 | Every settings save calls `saveSettings()`, which calls `registerHotkey()`. If a recording is active, `registerHotkey()` cancels it. Changing mic/model/volume while holding cancels the recording. | `main.cjs:91,100,151` |
| H5 | Microphone requests race: `nav()` starts monitoring and enumeration at the same time; enumeration starts/stops a stream; `ensureStream()` returns an in-flight promise even when a different device was requested. | `renderer/dashboard.js:27`, `renderer/recorder.js:5-6` |
| H6 | The recorder uses a 500 ms minimum recording length in addition to the main process's 300 ms tail, so a 250 ms hold records for roughly 800 ms instead of the documented 250+300 ms. | `renderer/recorder.js:8` |
| H7 | The "audio chunks" log reports analyser RMS/peak after the stream has been stopped, so it shows near-zero levels even when the earlier stats show real speech. The log contradicts the audio that is sent. | `renderer/recorder.js:7` |
| H8 | The mic test has no re-entry guard. Clicking again can start while a test is running, reset the stop timer, and extend/corrupt the test. | `main.cjs:136`, `renderer/recorder.js:10` |
| H9 | Chat completion requests have no timeout. A hung Ollama/cloud request leaves `turnRunning` true indefinitely. | `main.cjs:35,168` |
| H10 | Anthropic message conversion calls `JSON.parse()` on model tool arguments without a guard; malformed tool JSON throws outside the request error path. | `main.cjs:35` |
| H11 | Tool arguments and identifiers are only loosely validated at the model/IPC boundary. Parse failures become `{}`, unknown names fall through, and `refresh_apps` is outside the approval map by design. | `main.cjs:168-173` |
| H12 | An approval promise can hang when the overlay is closed or the request is replaced. `requestApproval()` overwrites `approvalPending` without resolving the previous promise and has no timeout. | `main.cjs:79,105` |
| H13 | Ollama model matching treats different tags as equal (`qwen3:8b` matches `qwen3:14b`) because it compares the part before `:`. Health can report a model installed when it is not. | `main.cjs:187,197` |
| H14 | Whisper startup polls the full health check, including Ollama, once per second. It hardcodes port 8000 instead of the configured transcription URL, discards process stderr, and never clears `whisperReady` when the process exits. | `main.cjs:163,208-209` |
| H15 | The settings page silently loses the microphone list after any save/render. `dictation()` always renders only "System default", and `renderAll()` does not re-enumerate. | `renderer/dashboard.js:18,25,28` |
| H16 | `wire()` gives many async handlers no `.catch` (refresh mic, health, provider test, save memory, clear history, refresh apps, save profile, test overlay, window actions). Failures become unhandled rejections. | `renderer/dashboard.js:30` |
| H17 | History search re-renders and re-wires the entire history page on every keystroke. This is expensive, loses scroll position, and manually restores focus/selection. | `renderer/dashboard.js:30` |
| H18 | Overlay event handlers assume payloads are present. `approval:show` dereferences `payload.detail` without a guard; hover IPC promises are unhandled. A malformed/replayed event can throw. | `renderer/overlay.js:6,10` |
| H19 | The answer streaming interval is not cleared on idle/hide. A stale interval can keep writing after the notch has been dismissed. | `renderer/overlay.js:8-9` |
| H20 | The overlay state replay is partial. `send()` queues only content/approval/test events; a state change before the renderer loads relies on a later replay, and other events can be dropped. | `main.cjs:36-37,45` |
| H21 | `preload.cjs` exposes unrestricted `recorderSend(channel, ...)` and `on(channel, ...)` bridges. Any renderer can emit or listen to any IPC channel, including logger and recorder channels. | `preload.cjs:3-7` |
| H22 | IPC handlers do not validate the sender. A compromised/sandboxed renderer can invoke settings, secrets, and tool-related channels intended for another window. | `main.cjs:121-162` |
| H23 | `waitForPageLoad()` treats any `did-fail-load` as a main-frame failure, including subframe failures. | `main.cjs:40` |
| H24 | Console-message handlers use the legacy `(event, level, message)` signature. Electron 45 can pass a single event object with `level` and `message`, so errors may be missed or logged incorrectly. | `main.cjs:41,45,74` |
| H25 | The theme feature is dead: `ui:theme` persists `settings.theme`, but no page applies it and there is no theme control. It also re-registers hotkeys on every theme call. | `main.cjs:150`, `renderer/dashboard.js:32` |
| H26 | `requestApproval()` resolves only through IPC. Closing the overlay, hiding the window, or quitting leaves the tool loop waiting. | `main.cjs:79` |
| H27 | `keyStatus` decrypts the secrets file once per provider on every `ui:settings` call. | `main.cjs:121` |
| H28 | The `ensureWhisper()` retry uses full health checks and wakes Ollama needlessly; a Whisper-only health endpoint exists. | `main.cjs:208-209` |
| H29 | `warmModels()` is called on every settings save (even when only the mic or UI changed) and has no abort timeout. | `main.cjs:151,210` |
| H30 | Microphone silence/error reporting depends on string matching (`includes("didn't hear anything")`) and on renderer-supplied `durationMs`/`rms`. There is no structured error code. | `main.cjs:137,140,155` |
| H31 | The self-test's runtime dashboard load has a race: it checks `isLoading()` immediately after creation and may execute JS against `about:blank`. | `main.cjs:199-202` |
| H32 | The self-test permission check only confirms that a recorder session exists, not that request/check handlers were installed. It also does not test Whisper transcription directly when `sttProvider` is cloud. | `main.cjs:195,204` |

## Medium

| ID | Finding | Location |
|---|---|---|
| M1 | `readJson()` silently treats a corrupt settings/history file as empty defaults. It logs non-ENOENT errors now, but does not back up the corrupt file or tell the user in the UI. | `main.cjs:28` |
| M2 | `writeJson()` writes in place, so a crash or full disk can leave a truncated settings/history file. | `main.cjs:29` |
| M3 | `refreshApps()` has an empty catch for `extra-apps.json` and does not log malformed entries consistently. | `main.cjs:177` |
| M4 | `foregroundWindow()`, `pasteIntoTarget()`, and `sendKeys()` shell out to PowerShell for every operation, have no cancellation, and do not verify that the target window still exists. | `main.cjs:178-181` |
| M5 | Dictation pastes an unbounded transcript and does not preserve/restore the clipboard. | `main.cjs:179` |
| M6 | `cleanError()` strips everything after the first `" at "`, including legitimate text, and truncates at 400 chars. | `main.cjs:185` |
| M7 | `logActivation()` truncates every detail through `cleanError()` and treats all logs as errors in some paths. | `main.cjs:26` |
| M8 | The activation log has no correlation/turn ID, making overlapping or retried turns hard to diagnose. | `main.cjs:26,155-169` |
| M9 | `main.cjs` and `renderer/dashboard.js` are dense one-line mega-functions mixing window setup, IPC, templates, persistence, and DOM wiring. | entire files |
| M10 | The notch CSS accumulates conflicting overrides for idle visibility, pointer events, min/max height, mask size, and card heights. | `renderer/style.css:2-22` |
| M11 | `overlay.js` and `dashboard.js` have no `error`/`unhandledrejection` forwarding, so renderer failures are only visible in DevTools. | `renderer/overlay.js`, `renderer/dashboard.js` |
| M12 | The notch is click-through by default, but hover-to-interactive relies on `forward: true`. If the renderer or mouse-leave event fails, the window can remain interactive or non-interactive. | `main.cjs:46,157`, `renderer/overlay.js:6` |
| M13 | `overlayWindow.setVisibleOnAllWorkspaces()` and `screen-saver` always-on-top level are stronger than needed and are not restored on hide. | `main.cjs:45,57` |
| M14 | The notch display watcher polls the cursor every 350 ms and moves the window while visible. This can cause visible jumps and does not debounce display changes. | `main.cjs:113` |
| M15 | The test-overlay cycle creates multiple uncoordinated timeouts and a 15-second hide timer that can outlive the test or a new state. | `main.cjs:69` |
| M16 | The tray context menu is rebuilt on every refresh; labels for "Talk now"/"Stop talking" can be stale while the menu is open. | `main.cjs:85-88` |
| M17 | `setMode()` saves and re-registers hotkeys instead of using a narrow settings update path. | `main.cjs:90` |
| M18 | The settings editor only warns about `Ctrl+Shift` in prose and only detects a `Ctrl+Space` conflict in the modal. It does not validate duplicate mode shortcuts. | `renderer/dashboard.js:29`, `main.cjs:151` |
| M19 | `settings.dictationHotkey`/`agentHotkey` can be identical. The native hook starts the first matching mode, so the second mode is unreachable. | `main.cjs:100,151` |
| M20 | The logs page shows only the last 500 lines and has no filter/clear control; errors are mixed with key noise. | `renderer/dashboard.js:23` |
| M21 | The Whisper server is a single blocking endpoint: `model.transcribe()` runs on the event loop, so `/health` and concurrent requests stall during inference. | `whisper-server/server.py:17-30` |
| M22 | The Whisper server loads the model at import time; any model download/load failure makes the process exit before `/health` can report a useful state. | `whisper-server/server.py:11` |
| M23 | The Whisper request handler accepts any content type/filename and relies on the decoder, with no explicit local-only check; oversized uploads are stopped after reading 25 MB+1. | `whisper-server/server.py:17-24` |
| M24 | `requirements.txt` is unpinned, so a future dependency update can break the local service. | `whisper-server/requirements.txt` |
| M25 | `postinstall` runs a floating `npx --yes @electron/rebuild` and does not declare `@electron/rebuild` in `devDependencies`; the lockfile has no rebuild package. | `package.json:11` |
| M26 | PowerShell app discovery runs at startup with two 30-second processes and no cancellation. | `main.cjs:110,177` |
| M27 | The dashboard calls `window.voiceAgent.microphoneMonitor()` from every `nav()`, including rapid navigation, with no sequencing. | `renderer/dashboard.js:27` |
| M28 | `renderAll()` replaces all page markup, including the currently focused input, on every IPC state change (`hotkey-status`, `mode-status`, `health`, etc.). | `renderer/dashboard.js:25,32` |
| M29 | `settings:refresh` calls `load()`, which re-fetches settings and re-renders everything; there is no dirty-state or unsaved-change protection. | `renderer/dashboard.js:32` |
| M30 | `provider:test` and `provider:models` produce different error shapes/messages; `provider:models` can reject with a raw URL parse error. | `main.cjs:123-124` |
| M31 | `ui:save-profile` strips the display name to 50 chars but does not reject control characters; the community URL is validated only for HTTPS. | `main.cjs:161` |
| M32 | Hotkey logging includes every configured mode for every key event, duplicating each line. | `main.cjs:100` |
| M33 | `overlay:turn-finished` is sent only if `overlayState.status==='answer'`, so the collapse timer is not rescheduled after a long spoken reply. | `main.cjs:155` |
| M34 | The self-test static scan only looks at `renderer/*.js` for listeners and `main.cjs` for handlers; extracted modules or additional senders can be missed. | `selftest.cjs:36-62` |
| M35 | The self-test writes the report only on the full path; a static-only run prints but leaves no artifact. | `selftest.cjs:89-95` |
| M36 | The self-test's generated speech sample assumes `System.Speech` and a running Whisper server; failures do not distinguish missing venv, model download, or transcription errors. | `main.cjs:204` |
| M37 | Error catches in key paths are inconsistent: some log, some return generic text, some use empty callbacks. | multiple |

## Low

| ID | Finding | Location |
|---|---|---|
| L1 | Mojibake and malformed punctuation remain in source (`today?s`, `â€¹`, `â€º`). | `main.cjs:86`, `renderer/dashboard.js:15` |
| L2 | The recorder window has no visible/documentation page and relies on hidden-window media capture; there is no health indicator for the recorder renderer. | `renderer/recorder.html` |
| L3 | The recorder's `AudioContext` and analyser are closed/created repeatedly without awaiting `close()`. | `renderer/recorder.js:5-6,12-13` |
| L4 | The recorder sends a level IPC every 80 ms even when no UI is listening, and logs every key event regardless of relevance. | `renderer/recorder.js:4`, `main.cjs:100` |
| L5 | The mic-test result is displayed as plain text and does not show peak/RMS/duration details. | `renderer/dashboard.js:30` |
| L6 | `activation.log` is capped to 500 displayed lines but grows on disk without rotation. | `lib/logger.cjs`, `main.cjs:147` |
| L7 | `.gitignore` did not include `selftest-report.txt` or test temp artifacts. | `.gitignore` |
| L8 | README claims the notch is "sized to the answer card" and that all self-test coverage exists; the implementation did not match those claims. | `README.md:9,50-58` |
| L9 | The Whisper server file starts with a UTF-8 BOM. | `whisper-server/server.py:1` |
| L10 | Several magic numbers (250/300/500 ms, 0.002 RMS, 25 MB, 15 s, 4 tool rounds) are duplicated without named constants. | multiple |

## Verification limits

Static inspection cannot prove Windows media privacy access, native ABI compatibility, real DPI scaling, or per-page renderer console cleanliness. `npm run selftest` must be run from a normal PowerShell to exercise those checks and write `selftest-report.txt`.

## Resolution status

Repair pass completed on 2026-10-22. Static verification was run with `node selftest.cjs --static-only`; Electron, media privacy, native hook, DPI, and real service checks still require `npm run selftest` from a normal Windows session. IDs below repeat the baseline table above.

### Critical

| ID | Status | Resolution |
|---|---|---|
| C1 | Fixed | Recorder requests use unique IDs, a pending map, and a serialized queue; no mutable global resolver remains. |
| C2 | Fixed | Normal startup shows the dashboard; `--hidden` suppresses it. |
| C3 | Fixed | Tray uses `assets/tray.png` with a data-URL fallback only if the image is missing. |
| C4 | Fixed | Release tail is per-turn and guarded by `stopping`/`audioRequested`; recorder sessions cannot be overwritten. |
| C5 | Fixed | Recorder callbacks capture a per-session object instead of mutable outer variables. |
| C6 | Fixed | `collectPagePatch()` only sends fields belonging to the active page. |
| C7 | Fixed | Global hook logs shortcut setup/detection only, never ordinary keystrokes; old plaintext logs are archived. |
| C8 | Fixed | Notch bounds are content-sized and a measured clip-path keeps a fixed camera cutout without stretching. |
| C9 | Fixed | `scheduleOverlayHide()` clears the previous hide timer. |
| C10 | Fixed | `turnRunning`/`currentTurn` plus per-turn timers prevent overlapping turns and recorder sessions. |
| C11 | Fixed | `store.sanitizeSettingsPatch()` validates hotkeys, providers, URLs, approvals, booleans, and profile text. |
| C12 | Fixed | `selftest.cjs` skips generated trees and writes the static-only report. |
| C13 | Fixed | Single-instance lock is enforced except for isolated self-test workers. |

### High

| ID | Status | Resolution |
|---|---|---|
| H1 | Partial | Key-up clears by keycode regardless of modifier state, and releasing any bound modifier (left or right) also clears the held turn; a fully missed native release can still leave a binding pressed until the next matching release. |
| H2 | Fixed | Static parser supports letters, digits, function keys, arrows, and named keys. |
| H3 | Partial | Alt shortcuts are detected and warned about, but `uiohook` cannot suppress the focused app's menu reaction. |
| H4 | Fixed | Settings saves no longer re-register the hook, and shortcut changes are rejected while a turn is active. |
| H5 | Fixed | All recorder operations are serialized through `queueRecorderOperation()`; monitor setup stops an existing stream. |
| H6 | Fixed | Main enforces the 250 ms hold plus 300 ms tail; the recorder no longer adds another minimum length. |
| H7 | Fixed | RMS/peak are sampled during capture and stored on the session. |
| H8 | Fixed | Recorder operations are queued, so a second test cannot overwrite an active test session. |
| H9 | Fixed | Chat requests have an abortable 90-second timeout. |
| H10 | Fixed | Tool arguments are parsed inside `prepareTool()` with explicit failure handling. |
| H11 | Fixed | Tool names and per-tool arguments are allowlisted and validated before approval. |
| H12 | Fixed | Approval requests time out and resolve as denied after 120 seconds; finishing, cancelling, quitting, replacement, and timeout all settle the pending promise. |
| H13 | Fixed | Health compares the exact configured Ollama model tag. |
| H14 | Partial | Whisper uses its own health endpoint, captures stderr, clears process state, and can be restarted; the local port remains the fixed app-owned 8000. |
| H15 | Fixed | Microphones are cached in `settings._microphones` and survive dashboard re-renders. |
| H16 | Fixed | Async dashboard actions are routed through error-handling wrappers and user-visible notices. |
| H17 | Fixed | History search updates only the results region; the search input keeps focus and value, and log filtering uses the same pattern. |
| H18 | Partial | Overlay state merging is defensive, but some optional payload destructuring still assumes well-formed events. |
| H19 | Fixed | Streaming interval was removed; the renderer no longer writes after hide. |
| H20 | Fixed | The complete overlay state is replayed when the renderer finishes loading. |
| H21 | Fixed | Preload exposes explicit invoke/send/event allowlists only. |
| H22 | Fixed | Privileged handlers use sender/window/file-URL validation. |
| H23 | Fixed | Recorder load failures are handled and only main-frame `did-fail-load` events reject the readiness promise. |
| H24 | Fixed | Console logging accepts both Electron event signatures. |
| H25 | Fixed | Dead theme setting/controls were removed. |
| H26 | Fixed | Approval timeout and turn cancellation now settle a request even when the overlay stops responding. |
| H27 | Fixed | Provider key presence is read from the in-memory secrets map, not decrypted per provider. |
| H28 | Fixed | Whisper retry uses `/health`, with a 120-second loading window. |
| H29 | Fixed | Settings saves no longer run model warmup; health checks are startup/manual only. |
| H30 | Fixed | Silence and duration checks use structured recorder fields before transcription. |
| H31 | Fixed | Selftest waits for renderer readiness instead of checking `isLoading()` immediately. |
| H32 | Fixed | Runtime tests the recorder partition, microphone enumeration, and local Whisper transcription directly. |

### Medium

| ID | Status | Resolution |
|---|---|---|
| M1 | Fixed | Corrupt JSON is renamed to `.corrupt-<timestamp>` and defaults are used. |
| M2 | Fixed | JSON writes use a temporary file plus rename. |
| M3 | Fixed | App discovery is filesystem-based and refresh logs its result; inaccessible folders are skipped deliberately. |
| M4 | Fixed | Typing and key helpers accept the turn abort signal, verify the exact target before and during insertion, and use one warmed foreground helper instead of a new capture process per operation. |
| M5 | Fixed | Transcripts are bounded, and the typing helper backs up all readable clipboard formats and restores them after pasting; formats Windows refuses to copy remain best-effort. |
| M6 | Fixed | Error cleanup now keeps the first message line without stripping legitimate `" at "` text. |
| M7 | Fixed | Structured logger records normal events without forcing them through error cleanup. |
| M8 | Partial | Logs are structured but still lack a per-turn correlation ID. |
| M9 | Partial | Logic is split into `lib/` modules, but `main.cjs` and `dashboard.js` remain large. |
| M10 | Fixed | Conflicting notch mask/height rules are overridden by the measured content-fitted shape. |
| M11 | Fixed | Dashboard, overlay, and recorder console output is attached to the main logger, and dashboard/overlay renderers forward `error` and `unhandledrejection`. |
| M12 | Fixed | The window is non-focusable and pointer events are limited to the card and buttons. |
| M13 | Partial | `screen-saver` always-on-top remains stronger than the minimum; it is intentionally retained for notch visibility. |
| M14 | Fixed | Display movement uses `screen` change events instead of cursor polling. |
| M15 | Fixed | Preview/test hides go through the tracked hide timer. |
| M16 | Partial | Tray menus rebuild on refresh, but an already-open menu can still show stale labels. |
| M17 | Fixed | Mode changes persist only the mode; they do not re-register hotkeys. |
| M18 | Fixed | Backend validation rejects duplicate mode shortcuts, not just the modal warning. |
| M19 | Fixed | Settings loading and patching prevent identical shortcuts. |
| M20 | Partial | Logs page now filters without losing focus; the activation log still has no in-app clear control. |
| M21 | Fixed | Whisper inference runs in a worker thread; health remains responsive. |
| M22 | Fixed | Model loading is a lifespan background task with `/health` loading/error state. |
| M23 | Fixed | Whisper validates audio content type and enforces the 25 MB limit. |
| M24 | Fixed | `requirements.txt` is pinned to the tested versions. |
| M25 | Fixed | `@electron/rebuild` is a pinned devDependency and the install script calls the local binary. |
| M26 | Fixed | App discovery no longer launches two 30-second PowerShell scans at startup. |
| M27 | Fixed | Microphone monitor calls are serialized with other recorder operations. |
| M28 | Partial | Most events update only the shell, but saves and some page refreshes still re-render active markup. |
| M29 | Fixed | Unsaved settings are tracked; `settings:refresh` is ignored while the page is dirty, and profile saves stay on the current page. |
| M30 | Partial | Provider models/tests return clearer results, but their error payloads are not identical. |
| M31 | Fixed | Profile strings strip control characters; community URLs require HTTPS. |
| M32 | Fixed | Per-keystroke hotkey logging was removed. |
| M33 | Partial | Answers keep the 12-second timer from completion; spoken replies longer than that are not rescheduled. |
| M34 | Fixed | Static checks inspect main, preload, recorder, overlay, and renderer channels. |
| M35 | Fixed | Static-only mode writes `selftest-report.txt`. |
| M36 | Fixed | Selftest generates a Windows speech WAV and reports model health, transcription, and service errors separately. |
| M37 | Partial | Major async paths now log/handle errors, but catch behavior is not completely uniform. |

### Low

| ID | Status | Resolution |
|---|---|---|
| L1 | Fixed | Source files contain no replacement characters or mojibake. |
| L2 | Partial | The recorder remains a documented hidden renderer; there is no user-facing recorder health page. |
| L3 | Partial | AudioContexts are closed on cleanup, but `close()` is not awaited. |
| L4 | Partial | Level events run at 100 ms and feed the notch/dashboard, but are still emitted while no meter is visible. |
| L5 | Unresolved | Mic test result still shows transcript only, without RMS/peak/duration detail. |
| L6 | Fixed | JSONL log rotates at 5 MB. |
| L7 | Fixed | `.gitignore` covers `selftest-report.txt`, runtime test state, Python caches, and the venv. |
| L8 | Fixed | README now describes actual startup, notch, hotkey, logging, and selftest behavior. |
| L9 | Fixed | `whisper-server/server.py` is saved without a BOM. |
| L10 | Partial | Timing, audio, and size limits moved to constants; a few renderer-specific values remain inline. |

### Repair pass 2

Additional findings from the verification pass. `R` IDs are local to this table; they do not replace the baseline numbers above.

| ID | Finding | Status | Resolution |
|---|---|---|---|
| R1 | Every dashboard new-window and navigation request was denied, so the configured community HTTPS link did nothing. | Fixed | New-window and navigation handlers now pass HTTPS URLs through `openExternalLink()`; all other protocols remain denied. |
| R2 | Tray "Start with Windows" called `.catch()` on the synchronous `saveSettingsPatch()` result, throwing after a successful save. | Fixed | The tray click uses a synchronous try/catch and logs any persistence failure. |
| R3 | Tray "Settings" sent `settings:refresh` before a newly created dashboard had loaded, and did not navigate to Settings. | Fixed | `sendToDashboardWhenReady()` defers the event until `did-finish-load`, and the renderer refreshes then opens `#settings`. |
| R4 | `provider:save-key` mutated the in-memory secrets map before encrypted persistence; a failed write could make the key appear saved. | Fixed | Candidate secrets are copied, written, then swapped into memory only after success. |
| R5 | Recorder renderer crash or close left pending recorder requests waiting for their full timeout. | Fixed | Pending recorder requests are rejected and cleared on crash/close while the app is running. |
| R6 | Recorder manager ignored IPC send failure on start and stop, leaving main-process state inconsistent with the renderer. | Fixed | Failed sends now clear the session, log a warning, and return null/false to the caller. |
| R7 | If overlay or later turn setup threw after recorder start, the recorder could remain active. | Fixed | The turn startup catch cancels the recorder session before showing the error. |
| R8 | Mic test could capture active TTS, and `voice:test` was not tracked by the speech controller. | Fixed | Mic test aborts speech first; voice test owns an abortable speech controller. |
| R9 | Startup health checks raced Whisper warm-up and could leave the dashboard reporting a healthy service as Offline. | Fixed | Startup checks health, waits for Whisper warm-up, then refreshes health. |
| R10 | `health:updated` only updated the shell, leaving dashboard health chips stale. | Fixed | The dashboard refreshes its own page when a health result arrives. |
| R11 | `history.replaceState()` could throw on `file://`, aborting navigation before the mic monitor setup. | Fixed | History updates are guarded, with a guarded hash fallback; navigation continues without a hash. |
| R12 | The Agent UI says releasing either key ends a hold, but modifier release alone did not end it. | Fixed | Either the main key or any configured modifier (left/right) now ends the matching held turn. |
| R13 | Malformed values in the encrypted provider-key file could reach request headers. | Fixed | Secret loading allows only known non-local providers, bounded strings, and no CR/LF. |
| R14 | The static IPC check did not recognize the deferred dashboard sender, producing a false "never emitted" failure after the tray fix. | Fixed | The event-channel scanner now recognizes `sendToDashboardWhenReady()`; the static pass is 7/7 again. |

### Repair pass 3 (2026-10-23)

This pass supersedes the earlier statuses listed below where they differ. Evidence: `npm run selftest` passed 45/45 checks at `2026-10-22T19:34:37.957Z`, and a live CDP smoke pass verified the running app's settings rejection paths, one-save path, health, CSP, filters, and permission UI with no console errors.

| ID | Finding | Status | Resolution |
|---|---|---|---|
| S1 | Agent orchestration was inline in `main.cjs`, with only a tool-round cap. Model hangs, repeated failing actions, and runaway tool counts were not bounded. | Fixed | `lib/agent-loop.cjs` enforces round, total tool-call, consecutive-failure, and 180-second deadline limits. A timeout aborts the request and shows a visible error instead of becoming a silent cancellation. |
| S2 | Tool arguments were parsed loosely, so unknown, missing, extra, non-text, or oversized fields could reach action preparation. | Fixed | `lib/tool-schema.cjs` validates exact per-tool keys and string fields before permission checks or approval. Tests cover 10 strict parsing cases. |
| S3 | Unknown tools could fall through permission handling, and cloud file reads could be treated as routine local reads. | Fixed | Permission policy fails closed for unknown tools, keeps `refresh_apps` non-prompting, and requires approval whenever file text would be sent to a cloud provider. |
| S4 | Settings validation accepted local fallback providers, unsupported cloud STT providers, unknown permission categories, and HTTP cloud provider URLs. | Fixed | All four are rejected or reset on load/patch; local provider URLs may remain HTTP, cloud URLs require HTTPS. |
| S5 | Foreground capture started a new PowerShell process per action, and typing/key actions did not prove the original target was still focused. | Fixed | A warmed persistent helper captures first, typing and key actions require a target and re-verify it before insertion. Target changes abort with a user-visible error, and helpers accept the turn abort signal. |
| S6 | UTF-16 files without a BOM were decoded with the byte-order heuristic reversed; the new test caught it. | Fixed | Little-endian zero distribution now selects UTF-16LE, big-endian selects UTF-16BE, and binary-looking results are rejected. |
| S7 | Renderer documents had no CSP, leaving Electron's insecure-CSP warning during development. | Fixed | Dashboard, notch, and recorder documents now restrict scripts to local files; recorder additionally allows `blob:` media. Fresh startup logs show no CSP warning. |
| S8 | IPC validation identified a trusted window but did not bind channels to their owning renderer role. | Fixed | Dashboard invokes are dashboard-only, overlay sends are overlay-only (approval responses also accept dashboard), and recorder events are recorder-only. Static tests verify the role scoping. |
| S9 | Live history search rebuilt the page and lost input state; log filtering did not exist; settings refreshes could overwrite unsaved edits. | Fixed | History/log filters update only their results, the input keeps focus, and `settings:refresh` is ignored while dirty. Runtime tests verify focus preservation. |
| S10 | Duplicate approval clicks, stale statuses, and malformed overlay payloads could produce misleading notch state. | Fixed | Duplicate responses are ignored per approval ID, unknown statuses fall back safely, approval buttons are disabled after a response, and executing/verifying states are rendered. |
| S11 | Chat provider URLs, bearer tokens, API keys, and passwords could reach activation logs unredacted. | Fixed | `logger.redact()` covers bearer tokens, `sk-`, `gsk_`, AIza keys, API keys, access/oauth/auth tokens, passwords, and secrets. Tests confirm redaction. |
| S12 | A dashboard renderer crash left no window and no automatic path to reopen it. | Fixed | `render-process-gone` is logged and the dead window reference is cleared, allowing the tray/menu path to create a fresh dashboard. |
| S13 | Approval prompts had no bound, so a lost overlay event could hold a turn open indefinitely. | Fixed | The approval gate denies and settles after 120 seconds, clears pending state, and updates the notch. |
| S14 | The focus helper and renderer error forwarding were not part of startup/shutdown or production logging. | Fixed | The helper is warmed at startup and disposed before quit; overlay console output is attached to the main logger, and overlay errors/unhandled rejections are forwarded. |
| S15 | Self-tests covered markup, IPC pairs, and the basic runtime but not the repaired safety boundaries. | Fixed | Added CSP, role, permission, tool-schema, redaction, approval-timeout, agent-loop, URL, UTF-16, settings-policy, and live-filter checks. Runtime worker also logs overlay console errors. |

Remaining limitations after this pass:
- **H3** remains: Windows lets `Alt`-based shortcuts reach the focused application's menu because `uiohook` observes rather than suppresses keys.
- **H1** remains partial: a completely missed native key-up can keep a binding held until the next matching release.
- Real physical microphone holds and a complete model-chosen desktop action are still manual tests. The suite generates speech, verifies Whisper transcription, and tests the agent loop with deterministic tools, but it does not synthesize a full voice-to-approved-action session.
- Elevated target applications still reject simulated input; Voxa reports this instead of attempting a UAC bypass.
- The project is not packaged or code-signed in this repository; CSP and permission checks describe the development runtime.
