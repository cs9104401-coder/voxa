# Open work

Tracked survivors from the `fix-transparency` branch backlog, which stays in `.scratch/fix-transparency/issues/` as session scratch.

## Live

- **06 — Manual transparency pass on Windows** (`ready-for-human`). Every check on this branch is static; `npm run verify` cannot see a DWM frame, a compositor fallback or a black box on a secondary monitor. The owner runs the GUI; the agent must not launch it.
- **`feat/omnivoice-local-tts`** — one unpushed-to-main commit, `54edbb4 feat: add OmniVoice local TTS engine`. Parked, not rejected. Decide after `main` settles.
- **`lib/island-download.cjs`** — the last wired module still carrying the retired name from `GLOSSARY.md`. Rename when that file is next touched.

## Closed

- **01** dead `--island-*` tokens — gone from `renderer/tokens.css`.
- **02** stale `island-capture.cjs` references — script deleted, `scripts/ui-check.cjs` clean.
- **03** whisper build error log — `build-whisper-err.txt` now ignored.
- **04** migration and audit docs reconciled with the shipped notch.
- **05** working tree split into commits — landed as the 14 commits now merged to `main`.
