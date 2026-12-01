# A job kept with no EPA number invoices with no number: behavior contract

Read at `origin/staging` (2026-12-01). Source: known issue `2026-11-24-2457-job-invoice-first-epa`. Mason, 2026-12-01
("3 dash"): when a job was sprayed with a product that had no EPA number at spray time and the product later gets one,
the job's invoice shows a blank/dash for that line, matching the spray record (`src/lib/jobEpa.ts`). A product the job
recorded as "Not recorded" keeps today's behavior. Reuses the settled #2341 contract
(`docs/plans/2026-11-24-job-invoice-kept-epa-CONTRACT.md`); only what is new is below.

## Facts (with sources, re-read from current code)

- `job_product_epa` keeps one row per job and product when a spray is saved or the job finishes: `epa_registration`
  NULL with `not_recorded = false` means "kept with no number" (20261204120000: `_epa_norm(p.epa_registration)`).
- `_job_kept_epa(job, product)` (20270303100000) returns NULL for all of: no kept row, kept with no number,
  "Not recorded". `_transfer_job_to_invoice_intent_impl_20260908` (newest body 20270318110000, md5
  `90141e27397d1766be19d280bb9a046f`) wrote `COALESCE(_job_kept_epa(...), p.epa_registration)` at two places, so the
  three cases all took the catalog's current number.
- `_fill_invoice_line_epa` (20261207113000, md5 `b874d36678293c157e9d739b6db6c86f`, BEFORE INSERT OR UPDATE on
  `invoice_items`) fills any blank number from the catalog, also on an edit of a draft line.
- `create_invoice_from_blend_ticket` (newest body 20270409200000) sends `_job_kept_epa(ticket's job, product)`; NULL
  leaves the line blank so the trigger fills the catalog's number.
- `_capture_invoice_line_rup` captures a blank line from the product's current registration (`_invoice_line_rup_facts`).

## Outcome

On an invoice made from a job (Create Invoice, or a blend ticket linked to the job), a line for a product the job kept
with no number carries no number, however the catalog changed after the spray. Nothing else changes: a product the job
kept a number for takes that number (#2341); "Not recorded" and a product with no kept row take the catalog's number; a
number typed by hand is kept as typed; invoices not made from a job fill as before.

Smallest change, one migration `20270413120000_job_invoice_kept_no_epa_stays_blank.sql`, no screen change:

1. New private `_job_kept_no_epa(job, product)`: a kept row, not "Not recorded", blank number.
2. `_transfer_job_to_invoice_intent_impl_20260908` re-emitted: its two chemical reads give NULL when (1) is true, else
   as before. Byte-identical otherwise (the proof checks).
3. `_fill_invoice_line_epa` re-emitted with one early return: a blank line of an invoice whose job (`invoices.job_id`, else
   the blend ticket's job) kept the product with no number stays blank. This is what keeps the line blank when the
   draft is edited or a line is added, and gives blend-ticket invoices the same rule with no change to
   `create_invoice_from_blend_ticket`.

## State and failure

- Existing rows: none change. Lines already written under the catalog's number keep it (live had no kept rows when
  #2341 was written; any open draft is untouched, and a re-save sends the line's own number back).
- A blank line on a posted invoice: unchanged (the trigger already left posted blank lines alone).
- Restricted-use capture and records: unchanged. A blank line is captured from the product's current registration
  facts, as every blank line is today; a product with no number at spray time and a restricted-use registration now
  is therefore still recorded as restricted use (the safer direction). Named as a follow-up, not changed here.
- Who may bill, prices, costs, quantities, approvals, idempotency and the actor check: unchanged.
- Timing: the file locks `jobs` IN EXCLUSIVE MODE (as #2341). Residual: a transfer already inside the old body when the
  file runs finishes with the old body; apply outside office hours.
- Rollback: a reviewed migration re-emitting the two predecessors (md5s in the migration header), then dropping the
  helper. Lines written meanwhile stay blank.
- Rollout: database only; the deployed app sends and reads nothing new. Printouts print the line's own number, so the
  blank prints as the invoice already prints a blank number.

## Proof cases (`scripts/smoke/prove-job-invoice-kept-no-epa-real-schema.mjs`, Docker, real migrated schema)

Spray recorded while the product has no number, product numbered, then billed as the signed-in admin:

- When billed for one owner or two, then the line has no number (before: the new number).
- When the draft line is edited, or a line for the same product is added, then it stays blank.
- When a number is typed by hand, then it stays as typed.
- When the job also has a product with a kept number, then that line takes the kept number and the other stays blank.
- When the job is "Not recorded", or was never sprayed, then the line takes the catalog's number (unchanged).
- When a blend ticket for the job is billed, then the same rule holds.
- An invoice not made from a job fills as before. Grants and settings unchanged; a second apply stops at the preflight.
