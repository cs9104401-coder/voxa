# Voxa
Electron voice assistant for Windows. Use the `voxa-dev` skill for every change (features, UI, bugs, releases).
Rules: one change per session; read before editing; never launch the GUI or long-running commands (the owner runs npm start and builds); run `npm run verify` before finishing; keep the design original; secrets never in the repo; end with a manual test list for the owner.

## Agent skills

### Issue tracker

Issues and specs are markdown files under `.scratch/<feature-slug>/` — `spec.md`, then `issues/NN-<slug>.md`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, each label string equal to its role name. Record the role as a `Status:` line in the issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` plus `docs/adr/` at the repo root. See `docs/agents/domain.md`.