# Field lane A, database part: batch save keeps its lines (behavior contract addendum, 2026-12-07)

Addendum to `2026-12-07-field-lane-a-job-save-CONTRACT.md` (screen branch `claude/field-lane-a-job-save`). Sol round 1 on the screen branch found three faults in the unreleased batch save from `20270413210000`; the orchestrator widened lane A to fix them in one new migration, shipped first as its own PR into `staging`.

## 1. Outcome and authority

One new migration redefines `_cost_step2_job_chemicals` and `_save_job_cost_step2_batch_impl`. The ordinary (at-completion) save, `save_job` itself, grants and every other rule are unchanged.

1. **A line keeps its id through a save.** Today a batch save deletes every chemical line and inserts new ones, so the mixer's next tank names line ids that no longer exist and is refused (`FIELD_LOAD_JOB_LINE_INVALID`). After: a payload line whose `id` was a line of this same job before the save is re-inserted under that id. Any other `id` (missing, not a uuid, another job's line, or a repeat within the payload) gets a new id. Lines left out of the payload are still removed.
2. **A line's cost follows the line, then its supplier, never another supplier's line.** For a non-admin batch save (the cost is hidden from reps), the stored cost comes from, in order: the same line (same id, product, unit and supplier, not customer-supplied); otherwise a line of this job with the same product, unit and supplier (nearest position first); otherwise the product's catalogue cost. A Customer line stays $0. Admin saves keep the cost they send.
3. **The customer cannot change once a tank names the job** (recommended "refuse"; Mason's answer pending through the orchestrator). If the job is on any tank load (`field_load_jobs`, confirmed or closed) and the save changes `jobs.customer_id`, the save is refused with `JOB_CUSTOMER_LOCKED_BY_TANK` and nothing is written. Other edits on that job still save.

Who may do it: unchanged (active admin, or active sales rep with the jobs page). The rep-edits-another-rep's-prices finding is pre-existing and shared with the at-completion path (same role check); it is a follow-up, not part of this change.

## 2. State and failure

- No new table, column, grant or status. No row is rewritten by the migration itself.
- Ids: kept only from this job's own lines read inside the same transaction, under the job row lock `save_job` already takes, so a caller cannot move another job's line or a deleted line into this job.
- The refusal raises before any write in the save, so the whole save rolls back.
- Replays: unchanged. The `id` key is part of the payload, so a replay of the same request has the same fingerprint.
- Live: `20270413210000` is not live; this migration must go live with it, in the same release, after it.

## 3. Proof cases (local database, rolled back or invented data)

1. Batch job with two lines, a confirmed tank from them, then an office notes-only save: both line ids are unchanged, and a second tank naming those ids confirms.
2. Payload with another job's line id, a repeated id, and a non-uuid id: each gets a new id; the other job's line is untouched.
3. Same herbicide on two lines, CRX $10 and vendor $16 cost, rep removes the CRX line: the vendor line keeps $16.
4. Rep switches a line's supplier: cost comes from another line of that supplier, else the catalogue; never from the old supplier's line.
5. Job on a tank, customer changed: refused, nothing written. Same job, notes change: saves. Job not on a tank, customer changed: saves.
6. At-completion job: save behaves exactly as before (lines replaced, cost by product, unit and position).
7. Admin batch save: sent cost kept.

## Open business decisions

- Item 3 "refuse" is pending Mason's answer (via the orchestrator). The PR is not marked READY until it arrives.
