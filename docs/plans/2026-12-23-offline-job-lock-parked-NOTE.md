# Why the offline job-completion lock change was parked (#2257)

Kept so nobody rebuilds the same thing. The work is on branch `claude/offline-job-lock-no-key`, commit `0fba27d6c7579c357e0f7878b45bf88440cc9925`. **Do not ship its migration, `20270225120000_offline_job_lock_no_key_update.sql`.** #2257 was closed as not planned.

## The problem it aimed at

Two jobs on one booking finish at the same instant, one through offline sync and one directly. PostgreSQL can cancel one of them (a "deadlock": each waits for the other). Nothing of the cancelled one is saved, and the retry finishes it. It needs two completions in the same moment, so on 2026-11-24 it was judged not worth more work.

## What was tried

In `process_offline_action`, the lock on the job row was weakened from `FOR UPDATE` to `FOR NO KEY UPDATE`. In the test, both completions then finished.

## Why it was parked (2026-11-23)

Three reviewers in turn (Astra finding 4, Luna round 1, Sol round 1) found the same flaw, so work stopped under the repeat-finding rule:

1. `complete_job` still takes the job `FOR UPDATE` further in. With the weaker outer lock, another save that adds a row pointing at the job and then updates the job can get in between, and the two deadlock. Sol's example was the office spray-record save. That moves the problem onto an office save instead of removing it.
2. Its migration number would have blocked #2170's earlier number on staging. #2170 has since landed as `20270227170000_job_completion_missing_stock_rows.sql`, so this no longer matters.

If it is ever reopened, the lock has to be weakened everywhere completion takes it, including inside `complete_job`, as a new migration written against the current functions.

## Smaller review findings

- Wait until the database shows a session is blocked instead of using fixed delays; check stock per job; do not read another branch. The saved test does all three.
- For any new migration: check the function's full permissions list before and after, and re-key the cost-exposure allowlist after the apply.
- The branch's plan listed the office paths that lock a job incompletely: it missed the spray-record save and the EPA-history trigger's lock.

## What was kept

- The test: `scripts/smoke/prove-offline-job-lock-no-key-update-real-schema.mjs`, changed to test today's behaviour with no migration.
- The rollback script, `scripts/smoke/offline-job-lock-no-key-update-reverse.sql`, stays on the branch only. It undoes only that migration, so it is no use without it.
