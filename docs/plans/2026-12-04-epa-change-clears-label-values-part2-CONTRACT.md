# Issue #2952 part 2 · An EPA number change clears the old label values (database)

**Contract, 2026-12-04.** Base: `origin/staging` 7610a3fa4. Design history, both Astra challenges and the traced writers: `docs/plans/2026-12-04-epa-change-clears-label-values-CONTRACT.md` (lands with part 1; this file states only what part 2 builds).

## Decisions made (Mason)

- 2026-12-04 07:46, "f clear": when the EPA number changes, clear REI, PHI and max label rate; they must be re-entered from the right label.
- 2026-12-04 10:25, "2952 A A" (recorded in `mason-desk.md`): (1) clear the old signal word too on every EPA-change path; a word typed in the same save is kept. (2) Label Review and the setup workbook refuse a draft whose label EPA no longer matches the product, and a draft/upload row that both changes the EPA and fills label values, with "save the new EPA number first, then review a fresh draft from that label".

## Rules

1. **Trigger.** Extend `public.clear_product_interval_not_applicable()` in place (predecessor `20270303130000_product_interval_not_applicable.sql`). An UPDATE that changes the normalized EPA (`NULLIF(upper(regexp_replace(COALESCE(x,''),'\s','','g')),'')` on OLD and NEW) records the prior EPA, REI, PHI, not-applicable flags and signal word in the same transaction, then clears unchanged label values. Changed values follow the Sol round 1 rules below. The EPA branch skips INSERTs and spelling-only corrections. Keep the existing `BEFORE INSERT OR UPDATE OF …` binding, owner, `search_path = public, pg_temp` and owner-only EXECUTE. Use `SECURITY DEFINER` so the trigger can append to the private history as its owner. Product UPDATE permission still belongs to the calling user, and active staff have SELECT-only history access.
2. **Label Review** (`commit_label_draft` → `_commit_label_draft_replay_impl_20261015`, latest body found by searching all migrations). Before writing anything, the commit is refused (exception, nothing written, no receipt stored as success) when either:
   - the label's EPA (the draft's proposed EPA if it proposes one, else `label_draft_targets.product_epa_registration` recorded at draft creation; a draft with neither is treated as mismatched) does not match the product's current EPA under the normalized rule, unless the draft itself is changing the EPA to the label's EPA (then the next rule applies); or
   - the draft both changes the product's EPA and would apply any label value (REI, PHI, the not-applicable flags, max/unit, signal word).
   Message: "save the new EPA number first, then review a fresh draft from that label". A draft that changes only the EPA (no label values applied) commits as today and the trigger clears. Keep the public signature, access checks, overwrite/force rules, idempotency replay shape.
3. **Setup workbook** (`apply_product_setup` update mode → `_apply_product_setup_update`). An update row that changes the normalized EPA and also supplies any label value (as above) is refused with the same message; the existing per-row refusal/report pattern is used. A row that only changes EPA applies and the trigger clears. Inserts unchanged. Bulk CSV import (insert-only) unchanged.
4. **Other writers** need no change: Product Detail (#2953, PR #3074) sends only changed fields and matches the loaded EPA; Label Data Quality (part 1) matches the raw read EPA and keeps sending `signal_word: null`; parent correction and move-size go through the trigger.
5. **Screens.** Label Review and the workbook already surface an RPC refusal/row error; verify the new message reaches the user readably, change wording only if it does not.

## Delivery

Database PR (this one, Closes #2952) merges only after #3074 (#2953) and #2952 part 1 are merged and deployed (contract delivery order). New migration file with `docs/changelog.d/` record; predecessor-body md5 pins with preflight/postflight like `20270309140000_parent_epa_correction_refuses_open_work.sql`. No backfill: products corrected before this rule keep their values (follow-up). Rollback is a re-emit of the predecessor bodies and does not restore cleared values.

## Proof (local fully migrated database, real authenticated admin; denied sales rep)

Direct admin update A→B clears all six values and the flags and an unchanged signal word, keeps a newly supplied different word, and clears a supplied REI; spelling-only change clears nothing; EPA → NULL clears; INSERT keeps first-label values; sales-rep update denied; parent identity correction clears changed sizes only; workbook EPA-only row applies and clears, EPA+values row refused with the message and nothing written; Label Review: draft created under A, product corrected to B, commit refused with the message and nothing written; draft proposing B with REI refused; draft proposing only B commits and clears; replay of a refused commit stays refused; history rows record the clears with the admin actor; coverage counts the cleared product as missing.

## Accepted limits (known-issues)

Previews do not list values that will be cleared. The server cannot verify where re-entered values came from. Max coverage counts any non-null max. Corrections before this migration have no interval history, so those reprints can fall back to current product REI/PHI. The review list for earlier corrections and old browser tabs at cutover remain accepted limits.

## Review round 1 settlement

- Label Review refuses an EPA-changing save that carries a label value, including values it would skip. Empty accept or edit submissions get the existing no-values message first.
- Label Review uses the private target’s proposed `epa_registration`, then its `product_epa_registration` snapshot. Only drafts without a target row use the draft’s own EPA.
- Setup workbook still rejects unsupported not-applicable flags at the original row shape check and reports EPA-plus-value conflicts before value type checks.
- The migration and workbook smoke pins match the revised bodies. Migration text tests cover the trigger scope, EPA exception, and validation order. The local proof covers skipped values, same-EPA saves, and admin attribution in product history. The migration record lists the live owner and grant check, sweep re-key, and registry refresh.
- Accepted limits include rejecting and recreating drafts with materially different EPA spelling, saving the first EPA before reviewing a fresh draft, refusing label values when both product and draft lack an EPA, and clearing REI or PHI without a message on an EPA change in Product Detail. See the [known-issues entry](../manual/known-issues.d/2026-12-04-epa-change-label-values-part2-limits.md).

## Sol round 1 settlement

Items 2–4 update the triggers, refusal rules, and proof expectations above.

1. **History preservation is blocked.** On a normalized EPA change, preserve the old non-null REI/PHI on affected sprayed job lines with missing overrides, independently for each column. KI-195 marks a job on a saved `job_applied_records` row or when its status is `completed` or `invoiced`. The permanent `job_epa_sprayed` marker retains that meaning after a spray record is removed. `applied` is not a job status. A job's recorded EPA can be a number, a dash, or “Not recorded” without changing its eligibility. The checked-in invoice lock rejects even REI/PHI-only updates on `invoiced` lines and accepts no session flag. The all-update reservation trigger on `job_chemicals` calls `_sync_job_holds`, which can rebuild holds and reallocate quote siblings. The required job-table writes are data-only, with no schema change to job tables.
2. **Product Detail.** Changed REI, PHI, not-applicable flags, maximum rate and unit, and signal word survive an EPA change in the same save. Unchanged values clear. The numeric interval still takes precedence over its not-applicable flag.
3. **Setup workbook.** A row can clear a label value with JSON null alongside an EPA change. Any non-null label value still causes the same refusal. Supported workbook keys are unchanged.
4. **Label Review.** An EPA-only manual edit can set the first EPA for a product with no EPA. A draft that carries label values still needs a known matching label EPA. Existing overwrite and replay rules still apply.
5. **Accepted race.** Another admin can change the EPA between lookup and draft creation. Recorded in known issues.
6. **Accepted rate limit.** Clearing the maximum temporarily removes the over-rate block and displays “No label max on file” until staff re-enter the correct limit. Recorded in known issues.
7. **Base.** Part 1 (#3081, `05ce5b96c`) is in the rebased `origin/staging` base.
8. **After apply.** Re-review and re-approve the live cost-exposure chain keys for `apply_product_setup` and `preview_product_import`, alongside the existing actor-attribution re-key and sweep run.
9. **Pins and text checks.** Postflight and workbook smoke pins use the exact LF function bodies. The migration text checks verify items 2–4 and record the lock and reservation-trigger dependencies for item 1.
10. **Local proof.** Added the report fallback comparison, existing and partial override checks, an unsprayed line, same-save Product Detail values, workbook null clears, and a manual first-EPA draft. The report comparison is a release gate and is expected to fail until item 1 is implemented. Mason runs the Docker proof.
11. **Scope.** The proof fixtures are disposable. The candidate performs no job-table writes while item 1 is blocked.

## Sol round 1 settlement, HIGH resolution (A2)

This resolves item 1. The insert-only history keeps the product ID after product deletion and stores the prior EPA spelling the same way KI-195 stores job EPA numbers. The existing trigger runs as its owner, with a fixed search path and owner-only execution. Active signed-in staff can read this public label information. Product update permissions still determine who can change an EPA number.

When a printed job has a kept EPA, the first history row strictly after the EPA was recorded supplies both intervals if its EPA matches. A later return to the same EPA never changes that choice. Each explicit job-line value takes precedence, including zero. With no matching first row, the report uses the current product. A failed or incomplete history read stops the print. The optional Applicator Safety Sheet keeps its separately approved current-label source.

The migration writes no job rows and creates no backfill. Apply it before deploying the report reader. Keep the history table on rollback so existing entries and the report reader remain available. The local proof checks completed and unsprayed jobs, a return to the original EPA, line overrides, spelling-only updates, and read and write access as signed-in staff.

The lookup uses the time KI-195 stored the EPA, which may be later than the physical spray. A job recorded while a direct EPA correction is still uncommitted can keep the previous EPA after the correction's history timestamp, because KI-195's product lock permits non-key edits. That overlap can still fall back to current intervals. The local proof covers corrections made after the job's EPA record commits.

## A2 review round settlement

- Every real EPA change appends a prior-label row, including when both intervals are blank. The row also stores both not-applicable flags and the signal word. Spelling-only saves append nothing. An earlier blank label remains authoritative after a replacement label is filled in or corrected again.
- The SQL and TypeScript readers pick the earliest correction strictly after the kept EPA timestamp, then compare the two EPA values with the trigger's whitespace, case and blank rules. A saved job-line interval takes precedence, including zero. The WPS notice also prints the historical signal word and the shared reader updates flags when the calling label map carries them.
- The customer spray proof uses the same lookup. The existing read-only `get_job_proof_data` remains `SECURITY DEFINER` with its active admin or sales-rep gate and customer-specific field scope. It calls `_job_product_label_at_spray` as `postgres`. That helper runs with invoker rights and only `postgres` can execute it. Direct history reads require an active authenticated profile.
- The correction notice omits products whose known kept EPA differs from the current product's normalized EPA. Crew job cards and the Field Application Invoice PHI warning retain live product values, as documented alongside the concurrent-correction and pre-migration limits in the [known-issues entry](../manual/known-issues.d/2026-12-04-epa-change-label-values-part2-limits.md).
- The disposable proof adds blank-interval history, a legacy spelling corrected through the normal product guard, the customer proof result and active versus deactivated profile reads. Replaying the migration and running these cases remain required before apply.

## Sol round 2 settlement

- **HIGH 1 fixed.** The WPS notice reads REI and PHI from the label map. Sprayed jobs can still get both intervals from `applyKeptEpa` history. The field sheet, report and customer proof retain their existing job-line override behavior.
- **HIGH 2 fixed.** Label Review compares the normalized proposed EPA with the current EPA before deciding which fields to skip. A manual draft proposing EPA B and REI against EPA A with blank REI is refused in apply-empty mode. The disposable proof checks that the draft, product, change history and receipt stay untouched.
- **MED 6 fixed.** The correction notice withholds the update offer when a sprayed product has any history after its kept EPA timestamp, including a change from A to B and back to A.
- **MED 8 fixed.** An EPA change clears maximum rate and unit together when both are unchanged. The pair is kept when either changes during the same save. The text test and disposable proof cover both one-sided edits and the unchanged pair.
- **MED 11 fixed.** Printing and the correction notice share a lookup that requests only the first later history row per product, ordered by `recorded_at` and `id`. Failed history reads still stop the print.
- **Accepted.** MED 3 spray/correction overlap, MED 4 “Not recorded” reprints, MED 5 Field View and invoice live reads, MED 7 two-admin draft snapshot, MED 9 the EPA-only maximum-rate gap, MED 10 products without EPA numbers, and LOW 12 the SQL mirror of the browser proof are listed in the [known-issues entry](../manual/known-issues.d/2026-12-04-epa-change-label-values-part2-limits.md).

## Luna round 3 settlement

- HIGH (draft values from the wrong label after a concurrent EPA change): refuted as HIGH. It needs two admins editing the same product between lookup and draft creation, which the review severity rules grade MED; Sol graded it MED twice and it is an accepted limit in the part 2 known-issues file.
- MED (correction notice on "Not recorded" sprayed jobs): fixed. The notice now loads not-recorded kept rows and never offers "Update to current label" for them; a test fails if the fix is reverted.
- MED (concurrent correction during the first spray save): accepted limit, already in the known-issues file.
- LOW (tied history timestamps): accepted. clock_timestamp() gives microsecond resolution per statement, so separate corrections do not tie in practice; ordering by id is only a stable tiebreak.
