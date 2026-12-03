## 2026-12-01 — Phase 3C private-artifact checks use exact file IDs (Windows CI flake)

The "Phase 3C Containment (Windows)" CI job failed at random: the test that swaps the private artifact folder for a new one at the same path sometimes saw no refusal. Cause: Node reports a file's ID as a plain JavaScript number by default, and Windows file IDs on a well-used drive are larger than a number can hold exactly, so a brand-new folder's ID could round to the same value as the old folder's.

- `scripts/supplier-pricing-phase3-private-artifacts.mjs` now reads every file and folder identity as an exact (bigint) value, and the shared same-file check refuses a lossy numeric ID outright instead of comparing it. Every existing refusal is unchanged; the timestamp checks now compare nanoseconds.
- The test adds a self-check: two adjacent large file IDs that collide as plain numbers must compare as different files, and a numeric ID must be refused.

No change to the app, the database or CI workflow files.
