# Split Billing: unsprayed fields and each farm's acres (#3269)

Moves two finished pieces of the field billing work into `Dev` as one change. Nothing here goes live.

**What Mason decided**
- 2026-12-25, "Leave Jones off": a field the job's spray record has at 0 acres is not billed through Split Billing.
- 2026-12-25, "Warn them": the recorded acres and amounts are shown, a different typed number is warned about, and the save still takes it.
- 2026-12-30: each farm's invoice carries its own acres and fields, not the whole job's.

**What stays true**
- No price, share, stored amount, line, grant, owner, public function or row changes. Only the body of `_save_field_app_split_invoice_impl` is replaced, and its checksum is pinned before and after.
- A split with no source job, and a job whose record kept no acres, are billed by the typed acres, as before.
- Invoices already saved keep their acres and field list.
- Posting, the two-year date limit (`20270504120000`), and deleting a draft are not touched.
- A job that changed after its completion, or that had nothing sprayed, is refused in the same words Transfer to Invoice uses.

**What changes for the people on the bill**
- Leaving a field off divides the bill among the growers who remain. An amount per acre covers only their fields; a fixed fee or a typed chemical total is shared among them in full, so each pays more than when everyone was on it. The page says so when a field is removed.
- Whose split and job it is, whether it was already billed, deleted or not completed, and the field checks are now said before the grower-share, payer and line refusals.

**What can go wrong, and what stops it**
- A saved split already holds a field recorded at 0 acres: the migration counts them and refuses to apply.
- The function is not the version this was built on: the migration refuses to apply.
- The two halves get separated: one migration holds both, so neither is there without the other.
- Something has to be taken back: the reverse script restores the earlier body, checked by its checksum.

**Not part of this:** PR 4472 (canceling a split draft, a lost save reply) stays on hold. This works without it and takes nothing from it.

**Proof:** `scripts/smoke/prove-split-billing-sprayed-fields-and-farm-acres-real-schema.mjs`, its two rolled-back chains, the page tests, and the browser walk `split-billing-sprayed.spec.ts`.

## Settled for Luna

- "Printing a Split Billing invoice from `FieldApplicationInvoice.tsx` lists the whole group's fields, because its locations have no payers": refuted. That page never shows or prints one: its load sends every invoice with a `field_app_billing_set_id` to `/split-billing/<set>`, and `FieldApplicationInvoice.test.tsx` covers it. `InvoiceDetail.tsx` does the same.
