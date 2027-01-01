## 2027-01-01 - A clean Sol round no longer uses up one of the five

Rule: `docs/manual/decision-log.d/2027-01-01-clean-sol-rounds-do-not-count.md`.

- **Sol tool** (`scripts/write-codex-push-proof.mjs`): each run now also records how it ended: `clean` only once the proof is
  written, `blockers` only on a well-formed blocked reply. The stop counts every round except those that ended clean. Blocked,
  timed-out, unreadable and older rounds with no verdict count as before, and the sixth counted round still refuses.
- **What it prints:** the real round and the counted one, for example
  `Sol round 6 on PR #4834 (counted round 4 unless it ends clean; counted round 6 needs Mason).`
- **Wording:** `AGENTS.md` and its lock, `ship.md`, the `codex-review` skill, the Sol mechanics page, the guardrails page, the
  decision-log README and Luna's stop message say the same rule. `AGENTS.md` was at its size limit, so three phrases in the same
  paragraph lost a few filler words.
- **Not changed:** the limit of 5, the need for a clean Sol on the version that lands, and the repeating-mechanism stop.

Not run: a real Sol review. Tests cover the count, the stop and where the run records its verdict.

A folder without this commit still records rounds the old way, with no verdict, so a clean round run from there counts.
