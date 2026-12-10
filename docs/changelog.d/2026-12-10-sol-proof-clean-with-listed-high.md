## 2026-12-10 - Sol proof refuses a CLEAN that lists a current BLOCKER or HIGH (#3337)

The Sol proof writer refuses a CLEAN verdict when the same reply reports a current BLOCKER or HIGH. It checks structured Sol findings and counts, migration-review summary counts, migration charter finding IDs such as `[B1]` or `[H1]` at the start of a line (even when the summary counts say zero), and findings labelled with a severity and source location. The push review, merge-collision review, and migration reviewers share this check.

A clean reply can include zero counts, MED or LOW findings, and properly tagged pre-existing or release follow-ups.

`node scripts/write-codex-push-proof.test.mjs` exercises both the accepted and refused review formats.
