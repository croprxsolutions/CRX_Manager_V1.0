# A job kept with no EPA number invoices with a dash: behavior contract

Read at `origin/staging` (2026-12-01). Source: known issue `2026-11-24-2457-job-invoice-first-epa`. Mason, 2026-12-01
("3 dash", then "Yes, accept it" = option B): when a job was sprayed with a product that had no EPA number at spray time and the product later gets one,
the job's invoice line stores a real dash ("—", U+2014) in its EPA field, not a blank, matching what the spray record prints (`src/lib/jobEpa.ts`). A product the job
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
with no number carries a dash, however the catalog changed after the spray. Nothing else changes: a product the job
kept a number for takes that number (#2341); "Not recorded" and a product with no kept row take the catalog's number; a
number typed by hand is kept as typed; invoices not made from a job fill as before.

Smallest change, one migration `20270416070000_job_invoice_kept_no_epa_prints_dash.sql`, no screen change:

1. New private `_job_kept_no_epa(job, product)`: a kept row, not "Not recorded", blank number.
2. `_transfer_job_to_invoice_intent_impl_20260908` re-emitted: its two chemical reads give the dash when (1) is true, else
   as before. Byte-identical otherwise (the proof checks).
3. `_fill_invoice_line_epa` re-emitted with one early return: a blank line of an invoice whose job (`invoices.job_id`, else
   the blend ticket's job) kept the product with no number gets the dash. This is what keeps the dash when the
   draft is edited or a line is added, and gives blend-ticket invoices the same rule with no change to
   `create_invoice_from_blend_ticket`.

## State and failure

- Existing rows: none change. Lines already written under the catalog's number keep it (live had no kept rows when
  #2341 was written; any open draft is untouched, and a re-save sends the line's own number back).
- A blank line on a posted invoice: unchanged (the trigger already left posted blank lines alone).
- Restricted-use capture and records: a dash line reads as an unknown number (no registration), so a product now
  restricted use is still recorded as restricted use and any other is "unknown", never "no" (cautious).
- A dash line's Yes is kept (Sol r3, MED; captain 2026-12-03): a draft re-save writes every line again under a new id,
  and a dash has no number to re-read, so a catalog correction between invoicing and the re-save used to turn a Yes into
  "unknown" and posting skipped the restricted-use record. The first Yes captured for an invoice's dash line of a product
  is kept in the private table `invoice_dash_rup_keeps` (registration and signal word as captured; row security on, no
  API grant) and every later capture of that dash line reuses it, as a numbered line keeps its number. It is never
  cleared while the invoice exists (a Yes always wins, Mason 2026-11-10). Sol r4: the keep is written by its own trigger
  on the captures (`_keep_dash_line_rup_yes`, owner only), so a Yes first captured at posting (posting captures an
  uncaptured line and turns a capture Yes) is kept too; a Yes kept with no registration (a restricted-use product with no
  number) takes the product's number and signal word once the product has one.
- Deferred (Sol r3, LOW): the Sales to check queue (`get_epa_sales_to_check`) reads a posted dash line's saved "—" as an
  unreviewed registration and can list it as "Restricted use not reviewed: review the label" after the product's real
  registration was reviewed. A posted dash line whose Yes is kept is not listed. Fixing the wording means re-emitting that
  ~200-line queue function; parked as a follow-up.
- Readers of the line's number treat the dash as a number, not a blank: the invoice PDF and email print it (no refill
  from the catalog, so no Edge Function change), the year-end summary groups it as its own "—" row instead of under
  the later number, and the parent EPA correction guard (blank lines only) no longer sees it as a blank line, so a
  dash on a paid invoice cannot block a later parent correction.
- Who may bill, prices, costs, quantities, approvals, idempotency and the actor check: unchanged.
- Timing: the file locks `jobs` IN EXCLUSIVE MODE (as #2341). Residual: a transfer already inside the old body when the
  file runs finishes with the old body; apply outside office hours.
- Rollback: a reviewed migration re-emitting the three predecessors (md5s in the migration header), then dropping the
  helper, `_keep_dash_line_rup_yes` and its trigger, and `invoice_dash_rup_keeps`. Lines written meanwhile keep their
  dash and their captures. After the rollback, the next save of a draft re-captures a dash line from the catalog, so a kept Yes whose registration the catalog no longer carries is dropped and posting can omit its restricted-use record: post or void every open draft with a dash line before rolling back.
- Rollout: database only, no Edge Function deploy; the deployed app sends and reads nothing new. Printouts print the
  line's own number, so the dash prints as a dash.
- Split Billing: the dash is written by the same transfer for every owner's invoice, so each owner's line gets it.

## Proof cases (`scripts/smoke/prove-job-invoice-kept-no-epa-real-schema.mjs`, Docker, real migrated schema)

Spray recorded while the product has no number, product numbered, then billed as the signed-in admin:

- When billed for one owner or two, then the line holds the dash (before: the new number).
- When the draft is re-saved through `save_invoice` (every line written again), or a line for the same product is added,
  then it keeps the dash.
- When the product got a restricted-use number after the spray, the invoice was made, the catalog was corrected to a
  registration that is not restricted use, and the draft was re-saved through `save_invoice` and posted through
  `post_invoice`, then the line keeps the dash, its capture keeps the first registration as restricted use, and posting
  writes its restricted-use sales record (control: with the keep removed, no record).
- When the line's number was first marked restricted use between invoicing and posting (so posting makes the Yes), then
  the catalog is corrected, the invoice unposted, re-saved and posted again, then the restricted-use record stays
  (control: with the keep removed after the first post, no record).
- When a restricted-use product had no number at spray or invoice, then is numbered on Product Details, re-saved and
  posted, then the record names its new number and signal word.
- Every catalog change in the proof is the signed-in admin's own `products` UPDATE, as Product Details saves it.
- When a number is typed by hand, then it stays as typed.
- When the job also has a product with a kept number, then that line takes the kept number and the other holds the dash.
- When the job is "Not recorded", or was never sprayed, then the line takes the catalog's number (unchanged).
- When a blend ticket for the job is billed, then the same rule holds.
- When the product later gets a restricted-use number, then the line holds the dash and the capture says restricted use.
- The dash is not blank to `_epa_norm` (guard, year-end) and reads "unknown" to the restricted-use rule.
- An invoice not made from a job fills as before. Grants and settings unchanged; a second apply stops at the preflight.
