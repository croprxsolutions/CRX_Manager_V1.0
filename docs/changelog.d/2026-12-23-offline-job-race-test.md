## 2026-12-23 — Race test for a job finished offline at the same moment as other work

- `scripts/smoke/prove-offline-job-lock-no-key-update-real-schema.mjs`: tests today's behaviour on a disposable copy of the database. Two jobs on one booking finished at once, one job finished twice at once, and an office edit in progress never leave a half-saved job or take stock twice.
- `docs/plans/2026-12-23-offline-job-lock-parked-NOTE.md`: why the lock change behind it (#2257) was parked and must not ship.
- Rescued from `claude/offline-job-lock-no-key`. Its migration and rollback script were not carried over. Tests and docs only.
