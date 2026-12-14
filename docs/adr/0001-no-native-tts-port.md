# No native TTS port

**Status:** accepted

`fast-anything` ported `lib.tts-text.segmentSentences` to Rust and proved it: 732 of 732 held-out recordings identical, 0 failures, 1.19× on the function and 1.1× on the whole app workload (3.79 s → 3.52 s, median of 5 rounds). We are not shipping it. A per-platform `.node` binary, a build step and a runtime loader to buy 1.1% of wall time is not a trade worth carrying in an Electron app that already ships Python services on three rails.

**Considered options:** enable the port behind a flag; enable it unconditionally; keep the harness archived and off.

**Consequences:** `lib/tts-text.cjs` stays the only implementation of segmentation, with no Rust counterpart to drift from it. If the TTS normaliser ever grows to dominate a real profile the way it did in the synthetic one, re-measure before assuming the answer holds. The recorded numbers live in `.fast/report.md` until that scratch folder is cleared.
