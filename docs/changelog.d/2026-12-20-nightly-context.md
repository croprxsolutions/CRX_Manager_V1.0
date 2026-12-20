## 2026-12-20 - Keep CRX Manager decisions clear for nightly capture

Mason chose the existing nightly job to avoid competing edits to CRX Notes. Codex and Claude keep choices understandable in conversation. FarmRx and the scheduler are unchanged.

Proof: guidance-only change; `npm run check:agent-guidance`, `node scripts/check-doc-drift.mjs` and `git diff --check` passed, and a read-only digest run paired a typed choice with its preceding options. Not verified: a full nightly run end to end; choices made only on a card are still not captured by the job.
