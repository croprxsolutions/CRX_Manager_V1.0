**LOCAL CANDIDATE — NOT APPLIED.** #3269: `20270505100000_split_billing_sprayed_fields_and_farm_acres.sql` (SQL sha256: `c43f282ee453334c776a26f2018c6296ef32dfc8266b6577a3cd112ba3121ee0`). Replaces one function body, `_save_field_app_split_invoice_impl` (20270224130000, md5 `64acc9fc21ce7d251c34cefde4ac3ff9`, now `ba00559c1a135265206d4b6af764b7c0`). Mason, 2026-12-25: "Leave Jones off"; 2026-12-30: each farm's invoice carries its own acres.

For a split with a source job:
- a field the job's spray record has at 0 acres does not count as missing, and is refused when it is in the split (`SPLIT_FIELD_NOT_SPRAYED`, naming the field); `SPLIT_JOB_FIELDS_INCOMPLETE` now names the missing fields;
- `_job_sprayed_check_20270418` runs under the job lock, as in Transfer to Invoice (`JOB_CHANGED_AFTER_COMPLETION`, `NOTHING_SPRAYED`);
- a deleted job is refused (`JOB_DELETED`), also from a page opened before it was deleted;
- the two checks on sprayed acres do not apply to a job whose record kept no acres (completed before KI-185, or with no planned and no sprayed acres): billed as before;
- the checks on the split, its owner and its source job now run before the grower-share, payer and line checks.

For every split:
- each invoice's `total_acres` is its own farm's acres, by the formula its share row already used, and its `field_names` and `crop_type` are of the fields that farm has a share of (`v_member_fields`). Each farm's acres are rounded to the hundredth on their own, so they can add up to about 0.01 more or less than the job.

No stored amount, pricing, share, line, vector, grant, owner, public function or row changes. Invoices already saved, drafts and posted, keep their acres and field list. Do not save one again only for this, because a save prices its lines again.

It refuses to apply while a split that is not voided or cancelled holds a field its job's record has at 0 acres, and says how many. Posted ones count too, because a posted split can be unposted and posted again without being saved again. It also refuses when the trigger of `20270504120000` is missing, off or not exactly as that file made it. The order for a release:
1. Deploy the `send-email` Edge Function (it needs Mason's own yes). Until then an emailed split invoice still lists every farm's fields and the whole job's acres. It reads only what is there already, so it can go ahead of the rest.
2. Count before the FIRST migration of the release, with the page people have then, and clear any split it finds there.
3. Count again right before this migration. Apply it before the new app is released, not after: the new page says to remove a field at 0 acres, which the earlier function refuses.
4. Save no split between this migration and the new app, and have everyone reload. A page still open on the old version keeps acres typed on a service line after a field is removed, so the growers left would pay for the removed field's acres too. The draft shows the amounts before it is posted.
5. Count again after it, once every save that began before it has finished (last query: 0 left). Clear any split found. A save already running at the apply can leave one more, and it can even be posted before this count: void it.

To clear a split: an admin deletes the draft invoices of the split on Field Invoices, or voids a split that is posted, paid or overdue. A void is refused in a closed month and when a returned check had paid the invoice. If the count finds such a split, stop: the release waits until Mason says what to do with it. A job that no longer matches its record cannot be billed as a job from the app. The count holds only splits with a field at 0 acres, not ones the other refusals would stop at their next save.

How many (read-only):
```sql
SELECT count(DISTINCT s.id) AS splits
  FROM public.field_app_billing_sets s
  JOIN public.field_app_locations l ON l.invoice_group_id = s.invoice_group_id
  JOIN LATERAL (SELECT ar.id FROM public.application_records ar
                 WHERE ar.source_type = 'job' AND ar.source_id = s.source_job_id
                   AND ar.job_applied_record_id IS NULL AND ar.sprayed_revision IS NOT NULL
                 ORDER BY ar.created_at, ar.id LIMIT 1) r ON true
 WHERE NOT EXISTS (SELECT 1 FROM public.application_record_fields arf
                    WHERE arf.application_record_id = r.id AND arf.field_id = l.field_id AND arf.acres > 0)
   AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.field_app_billing_set_id = s.id AND i.invoice_group_id = s.invoice_group_id
                  AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled'));
```
Which invoices (read-only; its answer is private and never goes on GitHub):
```sql
SELECT DISTINCT j.job_number, i.invoice_number, i.status
  FROM public.field_app_billing_sets s
  JOIN public.jobs j ON j.id = s.source_job_id
  JOIN public.field_app_locations l ON l.invoice_group_id = s.invoice_group_id
  JOIN public.invoices i ON i.field_app_billing_set_id = s.id AND i.invoice_group_id = s.invoice_group_id AND i.deleted_at IS NULL
  JOIN LATERAL (SELECT ar.id FROM public.application_records ar
                 WHERE ar.source_type = 'job' AND ar.source_id = s.source_job_id
                   AND ar.job_applied_record_id IS NULL AND ar.sprayed_revision IS NOT NULL
                 ORDER BY ar.created_at, ar.id LIMIT 1) r ON true
 WHERE NOT EXISTS (SELECT 1 FROM public.application_record_fields arf
                    WHERE arf.application_record_id = r.id AND arf.field_id = l.field_id AND arf.acres > 0)
   AND EXISTS (SELECT 1 FROM public.invoices d WHERE d.field_app_billing_set_id = s.id AND d.invoice_group_id = s.invoice_group_id
                  AND d.deleted_at IS NULL AND d.status NOT IN ('voided', 'cancelled'))
 ORDER BY 1, 2;
```
Saves that began before the apply and still run (read-only, as `postgres`; put in the time the apply finished):
```sql
SELECT count(*) AS still_running FROM pg_stat_activity
 WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() AND xact_start < '<time the apply finished>'::timestamptz;
```

Apply after `20270504120000`, which checks the earlier body in its preflight. PR 4472's `20270502120000` checks the earlier body of this function too, and this file pins the earlier body of `save_field_app_split_invoice`, which 4472 replaces: whichever reaches a branch second needs its preflight checksum moved to what is there. Neither changes the other's function.

Proof: `node scripts/smoke/prove-split-billing-sprayed-fields-and-farm-acres-real-schema.mjs` (`SPLIT_BILLING_UNSPRAYED_PROOF_PASS`) and the rolled-back chains `scripts/smoke/smoke-split-billing-leaves-off-unsprayed-fields.sql` and `scripts/smoke/smoke-split-invoice-carries-its-farms-acres.sql`. Undo: `scripts/smoke/split-billing-sprayed-fields-and-farm-acres-reverse.sql`.
