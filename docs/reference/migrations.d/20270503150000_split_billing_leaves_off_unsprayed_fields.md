**LOCAL CANDIDATE — NOT APPLIED.** #3269: `20270503150000_split_billing_leaves_off_unsprayed_fields.sql` (SQL sha256: `2445f98a9fa9706a2ed47178c059e3d67001b3bee85648d101b8a88c63e0e5c1`). Replaces one function body, `_save_field_app_split_invoice_impl` (20270224130000, md5 `64acc9fc21ce7d251c34cefde4ac3ff9`, now `043a77efad50e8c77c931c6a0973ab7f`; Mason, 2026-12-25: "Leave Jones off"). For a split with a source job:
- a field the job's spray record has at 0 acres does not count as missing, and is refused when it is in the split (`SPLIT_FIELD_NOT_SPRAYED`, naming the field); `SPLIT_JOB_FIELDS_INCOMPLETE` now names the missing fields;
- `_job_sprayed_check_20270418` runs under the job lock, as in Transfer to Invoice (`JOB_CHANGED_AFTER_COMPLETION`, `NOTHING_SPRAYED`);
- neither applies to a job whose record kept no acres (completed before KI-185, or with no planned and no sprayed acres): billed as before;
- the checks on the split, its owner and its source job now run before the grower-share, payer and line checks.

No pricing, share, grant, owner, public function or row changes.

It refuses to apply while an open draft split holds a field its job's record has at 0 acres, and says how many: an admin cancels them first (Cancel draft). Count again after the apply. Apply after `20270502120000` and `20270502210000`: both check the earlier body in their preflight, and this file refuses without them. Proof: `node scripts/smoke/prove-split-billing-leaves-off-unsprayed-fields-real-schema.mjs` (`SPLIT_BILLING_UNSPRAYED_PROOF_PASS`) and the rolled-back chain `scripts/smoke/smoke-split-billing-leaves-off-unsprayed-fields.sql`. Undo: `scripts/smoke/split-billing-leaves-off-unsprayed-fields-reverse.sql`.
