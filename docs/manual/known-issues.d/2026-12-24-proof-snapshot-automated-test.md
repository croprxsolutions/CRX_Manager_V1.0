## 2026-12-24 — Compare a restored proof database with a freshly built one

**Severity:** LOW. **Area:** developer tooling (database proofs). **Status:** RESOLVED 2026-12-26.

The snapshot self-test covers naming, damage and pruning without Docker. The local Docker test
`node scripts/smoke/undo-paths/snapshot.integration.mjs` now builds in an empty temporary folder
and requires the next container to restore that snapshot. It compares database contents, schema,
ownership, grants and role definitions without passwords. A fallback rebuild fails the test.

CI still builds fresh. Use `CRX_PROOF_FRESH=1` for any proof cited for a live apply.
