# Confirmed application acres for paying farms

## Attribution ownership decision

On November 30, Mason chose the owner/admin rule. An admin or the booking’s creator (`quotes.created_by`) may change attribution on a booked job. An admin or the job’s recorded creator may change it on a standalone job. A standalone job with no recorded creator can be changed by an admin. Linking and unlinking keep the existing Jobs and Program Tracker access checks.

The payer link references the saved job, field, and payer split. Every saved split row has a positive share and a unique job, field, and payer key. Check that relationship at the end of the transaction because a normal job save deletes and recreates split rows. A save can preserve a linked payer or change its positive percentage. To remove the payer, an authorized person must clear the link first. The database refuses the whole split save if the linked payer is gone when the save commits. Job Detail tells staff how to resolve the refusal. The report continues to honor existing job cancellation and removed-quote rules.

Prove that another rep cannot switch or clear a standalone owner’s link, the creator and an admin can edit it, and a normal job save can recreate the same split. Prove that the real Job Detail save rejects replacing the linked payer with a 100% owner split, preserves the previous acres, and succeeds after an authorized unlink. Verify these cases with disposable fixtures before staging.

Staging base: 0647311ea87a34769a068083e1e5d03033b56505.

## Outcome

Mason approved an explicit plan choice on the job on November 30. When a farm pays for a confirmed application on another farm's field, staff can select that paying farm's plan for that job and field. The staging fixture has a ten-acre owner plan, a ten-acre payer plan, a 60/40 split and a confirmed four-acre pass. When the payer plan is linked, both plans must show four confirmed acres. The link changes no invoice, billing split, stock or application record.

## Proposed behavior

- Store one optional plan section for each job, field and paying customer. Use stable job and field IDs so ordinary job edits can replace location rows. Never infer a plan from a billing share or a name. Preserve the existing owner link.
- Offer links for other customers with a positive saved share on a job field. Use a positive share saved on this job field in job_field_shares. Do not use changing field defaults. If the job has no saved split, the section asks staff to save that split first. Prefer the source quote's persisted season, then jobs.season. An eligible plan is marked planned, belongs to the payer and the same season, is not deleted and is not declined, expired or cancelled. It can name the same field or have no field. Refuse a different field.
- Use the existing admin and sales rep boundary for Job Detail and Program Tracker. The database checks active role and required page access, derives relationships from saved records, refuses canceled or removed jobs, and compares the expected current link before writing. A changed plan field, removed section, or otherwise ineligible job can leave a link inactive. Removing a linked billing split through a job save requires unlinking first. Existing job cancellation, customer and season rules still govern whether a saved link counts. Never automatically relink to a new ID. Links can be corrected on a completed job because this changes report attribution only.
- Use a guarded read RPC for eligible links and plans, an actor- and intent-bound write RPC with a job-row lock and replay key, and the existing shared program-completion report. The link table has row-level security, an explicit browser-deny policy, no browser grants, timestamps and an update trigger. Count each eligible confirmed field entry once and ignore pass-wide totals with no field details on the payer route. Include credited payer jobs in the plan's job count and progress status. Reject links back to the primary plan. Keep the ticket and invoiced values on their existing direct path because this is an acreage-only change.
- Apply the ownership decision above. Non-owner reps with both pages can view the existing link. Record detailed changes in a private audit table because timeline and dashboard readers have broader access than the link editor.

## Proof

Reproduce the staging fixture locally, including the four-acre owner and payer results on both screens. Prove a wrong farm, wrong field, wrong season, stale form, ordinary quote rewrite, section replacement, removed plan, canceled job, fieldless pass and unconfirmed estimate create no false credit. Change and remove a saved payer, unlink a plan, retry the exact save and exercise denied roles. Reuse the confirmed-acres SQL smoke and local browser proof. Stage database support before the UI. Leave production alone.
The migration must verify that the installed report is the reviewed predecessor and have a reverse SQL proof. Required Luna and Sol reviews, updated RPC types and a changelog entry apply.

## Local evidence

- The earlier local database proof confirmed four acres on both intended plans and zero on the unselected plan. The updated regression exercises the explicit-unlink rule through `save_job` and verifies that a refused split save preserves the credit.
- On the updated database-first stack at picker revision `dcbab391b3e0bb5cc0c25eb79fb29fede7d5a847`, the local browser saved and reloaded the payer plan. A 100% owner split was refused, the saved 60/40 split and plan link survived reload, and Program Tracker showed four of ten acres in the owner and selected payer rows. The unselected row stayed at zero, and Today read the aggregate endpoint.
- Picker regression tests cover disappearing choices on refresh and save, access revoked during save, a retryable busy response, and an inactive read-only link. Job Detail’s role check admits sales reps regardless of who owns the job. The server’s per-link editing flag controls whether those reps can change it.
- In two local database sessions, a save waiting on a job was refused after the rep lost page access. A save competing with a quote-section edit returned a retryable busy result while the edit was still in progress. Neither attempt persisted a payer link.
- The existing owner-only report remains in place with its current authorization check. The new Tracker endpoint checks Tracker access before reading the payer-aware calculation. The Today endpoint returns only the average.
- If reversing after a staging rollout, revert the picker, new Tracker caller, and Today summary caller first. The reversal disables the new endpoints and removes the new split constraint. Keep the link rows and audit history for investigation.

## Settled for Luna

- Field Setup defaults are deliberately not enough to opt a payer into an explicit credit link. Use the split saved on that job to prevent nightly default changes from reassigning past progress. The UI tells staff to save a new split before refreshing plans.
- Use a section locator checked against its stored quote instead of a section foreign key. Normal quote saves delete and reinsert the same section ID. Missing or incompatible sections remain visible as inactive on the job and grant no acres.
- The owner plan retains its existing booking status rules. A linked payer plan only moves into progress when it has confirmed field acres. Program Tracker access allows payer plan totals from the new Tracker endpoint. Viewing job-specific links requires both Jobs and Program Tracker. Today requests a current-season average with no plan rows. Older clients retain the existing owner-only endpoint.
- The ordinary quote-removal action sets `deleted_at`; the link becomes inactive. Privileged physical quote deletion removes the dependent link by design.
- Current Quote Builder sends `section_ids_v1` with stable section IDs. A legacy browser tab or API client without that marker can replace a section's ID. Reload legacy tabs before editing linked plans. Replacing a section ID leaves the old link inactive for explicit correction.
- The private audit-event table type declares `Relationships: []`. It has no foreign keys because audit snapshots must survive job or plan removal.
