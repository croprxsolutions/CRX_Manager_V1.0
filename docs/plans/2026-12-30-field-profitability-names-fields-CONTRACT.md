# Field Profitability puts each bill on its own fields (`20270507100000`)

Found by the field full test of 2026-12-30. Mason asked for the fix the same day. A read-only report: no bill, price, stock, stored row or permission changes.

## What was wrong

- Every bill made with Transfer to Invoice, and every tank job's bill, was under "(unassigned field)" with 0 acres.
- A Split Billing bill was spread over all the job's fields, also those the farm has no share of.

The first was a choice when the report was written (2026-07-22): a job's fields and payers could still change after billing, so the report would have shown later changes as history. That is no longer so. A job's fields and saved payers are locked while the job is invoiced (`trg_job_fields_lock_when_invoiced`, `trg_job_field_shares_lock_when_invoiced`), and a tank bill keeps its payers' fields and acres in `field_job_billings.basis`.

## Rules

1. A tank bill, with one payer or several: the farm's fields and acres saved with that bill, unless the bill was taken back.
2. Transfer to Invoice with several payers: the acres sprayed on each field times the farm's saved share of it. With one payer: all acres sprayed. A job whose record kept no sprayed acres uses the acres it was billed for, the job's own.
3. Split Billing of a job: the acres it billed on each field times the farm's saved share.
4. Checked on every bill: the fields' acres add up to the acres on the bill itself (within 0.01, and 0.02% of the acres for a split that adds up to 99.99 or 100.01). A bill made on other acres or another split fails this and stays as it was. A split changed before payers were locked that kept the farm's total would pass; production had no posted bill from a job on 2027-01-01, and none can be made that way now.
5. A bill's money and cost are shared over its fields by those acres, to the cent, as the report always did. When a farm pays a different part of the chemical than of the spraying on some fields, or fields got different rates, its money by field is therefore an estimate by acres. The farm's total is exact. A tank bill's acres are the acres sprayed, once: where one farm pays only the chemical and another the spraying of the same field, and both bills are posted, the first is shown its money on that field with 0 acres and 0 margin per acre, so the report's total acres and margin per acre are right.
6. The farm that was billed is the farm shown, as before. The report's money total is what was billed, as before.
7. What is not certain stays exactly as it was: a job with a billed field without saved payers (when several farms pay), a Split Billing bill without a job, work on a field that is not in the list of fields, one invoice with the shares of several payers, an invoice the job does not point at, a job that is not invoiced now.
8. Invoices with field rows of their own, and groups with payers' shares on their field rows, read as before.
9. Only an admin reads it, as before.

## Known gaps, acres only

The money is right in each of these; only the acres beside it, and so the margin per acre, are off.

- A farm that pays only the chemical on one job and everything on another job of the same field, in one season: its row shares the margin of both jobs over the second job's acres, so its margin per acre reads too high.
- Three farms at 33.33% each: 600 acres show as 199.98 each, 599.94 together, while each bill says 200.
- Two farms' bills for one field, where the one that holds the spraying fails rule 4 or 7: the field keeps the other farm's money and shows no acres.

## Proof

`node scripts/smoke/prove-field-profitability-names-fields-real-schema.mjs` (Docker, network off): each case before and after, each season's and each farm's money against its invoices, who may read it, a season of 8,000 bills within 5 seconds, the undo, and the change applied again.

Its tank bills are made by the app's own functions, from the crew's tanks and passes to `invoice_field_job`, posting, voiding and sending back: one payer on two fields, two payers of different parts, one of the two voided, chemical only, and a set sent back and billed again. By hand are only the three cases the app cannot make (a field not in the list, a bill taken back with its invoice still posted, a bill with field rows of its own) and the big season. The proof fails when one of those lacks a key the app saves for a payer's field.

## Cold review

An Opus reviewer read the first draft on 2026-12-30. Fixed: a tank bill with one payer has no group on its invoice, so it was read from the job's plan (HIGH); a bill made before payers were locked could be read with a later split (rule 4); the size test had no spray records, Split Billing or tank bills. Accepted: money by field is an estimate by acres (rule 5); a job with a sprayed field without saved payers reads as before (rule 7).

Two Opus reviewers read the version for Dev on 2027-01-01. Fixed: acres counted twice when two farms pay different parts of one field (rule 5), splits of three equal payers (rule 4), the check on the locks.
A security review the same day found no access problem and no bill counted twice, dropped or put on the wrong farm. Its three small points are the known gaps above.
