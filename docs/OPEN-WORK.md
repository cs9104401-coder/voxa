# Open work

Tracked survivors from the `fix-transparency` branch backlog, which stays in `.scratch/fix-transparency/issues/` as session scratch.

## Live

- **06 - Manual transparency pass on Windows** (`ready-for-human`). Every check on this branch is static; `npm run verify` cannot see a DWM frame, a compositor fallback or a black box on a secondary monitor. The owner runs the GUI; the agent must not launch it.

## Closed

- **`lib/island-download.cjs`** renamed to `lib/notch-download.cjs`, exports `*NotchDownload`. `island` now survives only as the legacy `overlayStyle` value in `GLOSSARY.md`.
- **OmniVoice local TTS** - merged to `main` at `6b20f0a`. The runtime is opt-in (`npm run setup:omnivoice`), so the branch decision is settled; what is left is the manual pass: install the runtime, select OmniVoice, speak one reply.
- **01** dead `--island-*` tokens - gone from `renderer/tokens.css`.
- **02** stale `island-capture.cjs` references — script deleted, `scripts/ui-check.cjs` clean.
- **03** whisper build error log — `build-whisper-err.txt` now ignored.
- **04** migration and audit docs reconciled with the shipped notch.
- **05** working tree split into commits — landed as the 14 commits now merged to `main`.
