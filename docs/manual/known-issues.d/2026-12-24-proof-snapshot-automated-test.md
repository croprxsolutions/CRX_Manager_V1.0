## 2026-12-24 — No automated test compares a restored proof database with a freshly built one

**Severity:** LOW. **Area:** developer tooling (database proofs). **Status:** OPEN.
**Owner:** unassigned.

The database proofs can now start from a saved copy of their replayed database. The automated self-test
(`scripts/smoke/undo-paths/snapshot.selftest.mjs`) covers naming, damage and pruning without Docker. That a
restored database matches a freshly built one was compared by hand when this shipped, and CI always builds
fresh, so a later change that broke the copy step would first show on a developer's computer. A Docker test
that saves, restores and compares would close this. `CRX_PROOF_FRESH=1` rebuilds from scratch in the meantime.
