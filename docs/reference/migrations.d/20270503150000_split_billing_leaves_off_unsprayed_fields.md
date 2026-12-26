**LOCAL CANDIDATE — NOT APPLIED.** #3269: `20270503150000_split_billing_leaves_off_unsprayed_fields.sql` (SQL sha256: `29ba5637313bc6c741f628d398e2addcd42cc8949300439d10b7c1d872ad3f5b`). Replaces one function body, `_save_field_app_split_invoice_impl` (20270224130000, md5 `64acc9fc21ce7d251c34cefde4ac3ff9`, now `c4ec2bd16bedda2a38026a3ca5530772`; Mason, 2026-12-25: "Leave Jones off"). For a split with a source job:
- a field the job's spray record has at 0 acres does not count as missing, and is refused when it is in the split (`SPLIT_FIELD_NOT_SPRAYED`, naming the field); `SPLIT_JOB_FIELDS_INCOMPLETE` now names the missing fields;
- `_job_sprayed_check_20270418` runs under the job lock, as in Transfer to Invoice (`JOB_CHANGED_AFTER_COMPLETION`, `NOTHING_SPRAYED`);
- neither applies to a job whose record kept no acres (completed before KI-185, or with no planned and no sprayed acres): billed as before;
- the checks on the split, its owner and its source job now run before the grower-share, payer and line checks.

No pricing, share, grant, owner, public function or row changes.

It refuses to apply while a split that is not voided or cancelled holds a field its job's record has at 0 acres, and says how many. Posted ones count too, because a posted split can be unposted and posted again without being saved again. It also refuses when the trigger of `20270502210000` is missing, off or not exactly as that file made it. The order for a release:
1. Count before the FIRST migration of the release, with the page people have then, and clear any split it finds there. The page's Cancel draft may only arrive with the release, and `20270502120000` changes how a split draft can be cleared.
2. Count again right before this migration.
3. Count again after it, once every save that began before it has finished (last query: 0 left). Clear any split found. A save already running at the apply can leave one more, and it can even be posted before this count: void it.

To clear a split: Cancel draft on a draft; void a posted one, or unpost it and then Cancel draft. A job that no longer matches its record cannot be billed as a job from the app. The count holds only splits with a field at 0 acres, not ones the other refusals would stop at their next save.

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

Apply after `20270502120000` and `20270502210000`: both check the earlier body in their preflight, and this file refuses without them. Proof: `node scripts/smoke/prove-split-billing-leaves-off-unsprayed-fields-real-schema.mjs` (`SPLIT_BILLING_UNSPRAYED_PROOF_PASS`) and the rolled-back chain `scripts/smoke/smoke-split-billing-leaves-off-unsprayed-fields.sql`. Undo: `scripts/smoke/split-billing-leaves-off-unsprayed-fields-reverse.sql`.
