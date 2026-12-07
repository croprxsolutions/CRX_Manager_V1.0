## 2026-12-06 - Proof harness: apply a candidate migration as one message (retro R10)

What changed: `scripts/smoke/undo-paths/harness.mjs` has a new helper, `applyAsOneMessage(file)`, that sends a migration to a throwaway database exactly as `scripts/apply-migration-file.mjs` does (the whole file plus its ledger row as one `BEGIN ... COMMIT` message). The database checklist tells new provers to use it. No app code, no live database.

Why: the #3150 prover fed the file statement by statement, so a timestamp-comparison guard passed in proof and would have been refused on the real apply.

Proof: a new self-test, `apply-as-one-message.selftest.mjs`, on a throwaway local database: the old timestamp guard is REFUSED through the helper; the marker guard #3150 adopted PASSES through it and is still refused under autocommit.

Not verified: existing provers are not switched over; that is for each prover's own PR.
