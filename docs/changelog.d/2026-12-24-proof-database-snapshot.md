## 2026-12-24 - Database proofs reuse their replayed database (developer tool)

- `scripts/smoke/undo-paths/harness.mjs` keeps the replayed starting database as an archive in the computer's temp folder and starts the next proof with the same inputs from a copy, in its own container. The name covers every migration before the candidate, the baseline files, the builder's own sources, the image, the builder's settings and the date; any difference rebuilds. A damaged or half-written archive is deleted or ignored. Five are kept.
- A full rebuild now applies the migrations in one loop inside the container (same order, one session and transaction per file, same ledger rows) instead of starting several Docker processes per file.
- `CRX_PROOF_FRESH=1` rebuilds from scratch; CI always does. No proof file, check or app code changed.
