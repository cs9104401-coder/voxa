# Voxa: Product and Technical Spec

Local-first voice assistant for Windows 11. Hold a hotkey, talk, and Voxa either types your speech into the focused app (Dictation mode) or acts as a voice agent that answers and runs approved desktop actions (Agent mode).

- **Owner:** Shoyo (GitHub: cs9104401-coder)
- **Repo:** https://github.com/cs9104401-coder/voxa (public, MIT)
- **Project folder:** `C:\project-v2\chatgpt project\my-voice-app`
- **Current version:** 1.3.4
- **Status of this file:** private, git-ignored. Do not commit it.

---

## 1. Principles

1. **Local first.** Speech-to-text, TTS and wake word run locally by default.
2. **Consent before cloud.** Warn before any screenshot or audio is sent to a cloud provider.
3. **Original code.** Voxa was inspired by VoiceOS (voiceos.com). No VoiceOS code, assets, names or API endpoints are used. Behavior was analyzed only, and the implementation is independent.
4. **No secrets in the repo.** API keys are stored with Electron `safeStorage` in the main process. Keys never go in the repo, logs or screenshots.
5. **Approval for sensitive actions.** Typing text, sending messages, submitting forms, sending keyboard shortcuts and running scripts always ask first.
6. **Privacy by default.** Fallback provider is off by default. No identifying people from faces, ever.

---

## 2. Features (current)

### Core interaction
- Hold-to-talk hotkey with a 250 ms minimum hold and a 300 ms tail.
- Two modes: **Dictation** (types into the focused app) and **Agent** (answers and runs approved actions).
- Separate hotkeys for Dictation and Agent (Agent default: Alt+Q), detected via `uiohook-napi`.
- Notch overlay at top center, styled as a floating "dynamic island" with spring-style CSS transitions (one persistent element, interruptible).
- System tray icon.
- Mic test.

### Dashboard
Dashboard, Insights, History, Dictation, Agent, Logs, Apps, plus settings and about pages.

### Agent tools
- Open URL, web search (Google), open folders (Home, Desktop, Documents, Downloads, Pictures, Music, Videos).
- Launch any Start Menu app.
- Read non-sensitive text files in user folders.
- Save memory notes when explicitly asked.
- Type text (always asks).

### Permissions
- Permission modes: Ask Every Time (default), Custom, and others (3 options).
- Custom mode has 6 per-tool switches. A reset button returns to Ask Every Time.
- Sensitive actions are always ask-only.

### Providers
Ollama (local), OpenAI, Anthropic, Groq, Custom (OpenAI-compatible).
- Model field is a combobox filled from `GET {baseUrl}/models`.
- FreeLLMAPI preset: default URL `http://127.0.0.1:31415/v1`, Detect button (ports 31415 and 3001), pinned `auto`, `auto:fast`, `auto:smart`.
- Base URL rule: HTTPS only, except `http` is allowed for `localhost`, `127.0.0.1` and `[::1]`.
- Fallback provider defaults to **None / off**, with a privacy warning when a cloud fallback is enabled.

### Speech
- **STT:** local Whisper via `whisper-server/` (Python FastAPI + faster-whisper), bundled with PyInstaller as `voxa-whisper.exe`. The app starts and stops it automatically. Default is `small`, CPU, int8. GPU option available.
- **TTS:** local Kokoro-82M service with one-time model consent/download, sentence-by-sentence streaming synthesis, a playback queue, and a voice picker. Windows `System.Speech` is the built-in engine and fallback; Windows remains the default until Kokoro is selected.

---

## 3. Architecture

### Main process (Electron, CommonJS)
`main.cjs`, `preload.cjs`, and `lib/*.cjs`:

| Module | Role |
|---|---|
| `agent-loop` | Agent reasoning and tool-call loop |
| `approval` | Approval prompts for actions |
| `apps` | Start Menu app discovery |
| `constants` | Shared limits and constants |
| `desktop` | Desktop actions and text insertion |
| `hotkeys` | Global hotkeys via `uiohook-napi` |
| `logger` | Logging to `%APPDATA%\my-voice-app\logs` |
| `overlay` | Notch overlay window control |
| `permissions` | Permission modes and per-tool switches |
| `recorder` | Mic capture control |
| `selftest-runtime` | Runtime support for selftest |
| `services` | Provider calls, Whisper service, health checks |
| `store` | Settings, history, URL validation, key storage |
| `tool-schema` | Tool definitions for the agent |
| `tts-kokoro` | Kokoro model consent/download and local server lifecycle |
| `tts-text` | TTS normalisation, segmentation, and voice catalogue |

### Renderer
- `renderer/dashboard.js`: dashboard UI
- `renderer/overlay.html/js`: notch overlay
- `renderer/recorder.html/js`: hidden mic-capture window
- `renderer/tts-player.js`: queued TTS playback and speech-level metering
- `renderer/settings.html`, `renderer/style.css`

### Whisper service
- `whisper-server/server.py`: FastAPI + faster-whisper.
- Build: `npm run build:whisper` outputs `whisper-server\dist\voxa-whisper.exe`.
- Only rebuild if `server.py` changed. A failed build can delete `whisper-server\dist`.

### Data locations
- `%APPDATA%\my-voice-app\settings.json`, history, and logs.
- API keys: Electron `safeStorage` (main process only).

### Quality tooling
- `npm run selftest` runs 50 checks and writes `selftest-report.txt` (all 50 pass when Ollama is running).
- `npm run ui-gallery` previews UI states.

---

## 4. Planned features (priority order)

### 4.1 Screen Search (Circle-to-Search style)
Hotkey freezes the screen, the user circles a region, a local vision model (Ollama `qwen3-vl:8b`) plus a Windows OCR fast path builds a query, and the browser opens a search.
- Never identify people from faces.
- Warn before any screenshot goes to a cloud provider. Local by default.

### 4.2 "Hey Voxa" wake word
openWakeWord, off by default, local only, with a visible mic indicator whenever listening.

### 4.3 Later
- Selection commands (rewrite or translate selected text).
- After Effects and OBS voice profiles.
- Routines.
- Auto-update with `electron-updater`.

### 4.4 Quality upgrades
- **Recognition:** Whisper large-v3-turbo on GPU with bundled CUDA libs and CPU fallback, explicit language setting, custom dictionary as `initial_prompt`, VAD, optional Parakeet via sherpa-onnx (English only).
- **Voice:** Kokoro TTS barge-in and broader voice/language coverage (local service, sentence streaming, playback queue, and voice picker already ship).

---

## 5. Known issues / to verify

- Dictation insertion once failed with "I could not find the app that was focused" on Windows 11 Notepad (packaged-app windows). The fix (clipboard paste via SendInput, ignore our own windows) needs verification in the installed build.
- Whisper `small` on CPU has weak accuracy. See 4.4.
- Voice replies are robotic and choppy. See 4.4.
- Installer is unsigned, so Windows shows an "unknown publisher" warning.
- Two local router keys (FreeLLMAPI, OmniRoute) appeared in old screenshots and must be rotated.
- Old `whisper-server/dist-backup/voxa-whisper.exe` still exists in GitHub history (harmless bloat, removable with `git filter-repo`).

---

## 6. Machine and tools

- i9-14900K, RTX 5070 Ti (16 GB), Windows 11, PowerShell.
- Node 22+, Python 3.11, Git, GitHub CLI (`gh`).
- Ollama with `qwen3:14b` and `qwen3:8b` pulled.
- FreeLLMAPI router at `http://127.0.0.1:31415/v1`. OmniRoute is a separate local router used for Claude Code.
- AI coding tools: Codex CLI (Windows sandbox can't run Electron, running PowerShell as Administrator helps), OpenCode with free DeepSeek V4.1 Flash (hangs on long tasks).

---

## 7. Build and ship workflow

### Rules
- Edit only in `C:\projects\my-voice-app`, never the installed app.
- Quit all running copies first (single-instance lock):
  `Get-Process Voxa, electron, voxa-whisper -ErrorAction SilentlyContinue | Stop-Process -Force`
- Test with `npm start` in a normal PowerShell, not inside an AI tool.
- One change per prompt. Run `git add -A; git commit` before each change.
- AI coding tools must not run `npm start`, builds or servers. They only run `node --check` and report which files they edited.

### Build installer
`npm run dist`
- Builds the icon, builds `whisper-server\dist\voxa-whisper.exe`, and runs electron-builder.
- Ships `voxa-whisper.exe`, the embedded `runtime-kokoro` Python tree, and `kokoro_server.py` through `extraResources`.
- `build.npmRebuild` is false, so no Visual Studio is needed.
- `uiohook-napi` must stay in `asarUnpack`.

### Release
```powershell
npm version patch --no-git-tag-version
npx electron-builder --win
# install and test the installed build
git add -A; git commit -m "Release X.Y.Z"; git push
gh release create vX.Y.Z dist\Voxa-Setup-X.Y.Z.exe --title "Voxa X.Y.Z" --notes "..."
```

### Backups
- Code: GitHub (`origin/main`).
- Snapshot: `D:\voxa-backups\good-<version>-<date>` (project, `.git`, whisper exe), installers in `D:\voxa-backups\installers`.
- Make a new snapshot after each release, and commit before each big feature.
- `.gitignore` covers: `node_modules/`, `dist/`, `build/`, `.venv/`, `.env`, `*.log`, `whisper-server/dist/`, `whisper-server/dist-backup*/`, `selftest-report.txt`, log txt files, `reference/`, `SPEC.md`, `AUDIT.md`.

---

## 8. Safety rules (summary)

1. STT, TTS and wake word stay local by default.
2. Warn before any screenshot or audio goes to a cloud provider.
3. API keys never go in the repo, logs or screenshots.
4. Never identify people from faces.
5. Sensitive actions always ask.
6. No VoiceOS code, assets, names or endpoints.
7. Rotate any key that has appeared in a screenshot or public repo.
