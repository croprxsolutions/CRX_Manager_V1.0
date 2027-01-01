# Field Profitability puts each bill on its own fields (`20270507180000`)

Found by the field full test of 2026-12-30. Mason asked for the fix the same day. A read-only report: no bill, price, stock, stored row or permission changes.

## What was wrong

- Every bill made with Transfer to Invoice, and every tank job's bill, was under "(unassigned field)" with 0 acres.
- A Split Billing bill was spread over all the job's fields, also those the farm has no share of.

The first was a choice when the report was written (2026-07-22): a job's fields and payers could still change after billing, so the report would have shown later changes as history. That is no longer so. A job's fields and saved payers are locked while the job is invoiced (`trg_job_fields_lock_when_invoiced`, `trg_job_field_shares_lock_when_invoiced`), and a tank bill keeps its payers' fields and acres in `field_job_billings.basis`.

## Rules

1. A tank bill, with one payer or several: the farm's fields and acres saved with that bill, unless the bill was taken back.
2. Transfer to Invoice with several payers: the acres sprayed on each field times the farm's saved share of it. With one payer: all acres sprayed. A job whose record kept no sprayed acres uses the acres it was billed for, the job's own.
3. Split Billing of a job: the acres it billed on each field times the farm's saved share.
4. Checked on every bill: the fields' acres add up to the acres on the bill itself, and the bill's payer row names the farm on the invoice. A bill made on other acres or another split, or naming another farm, fails this and stays as it was. The acres may be off by what the bill's own rounding can make:
   - a tank bill and Transfer to Invoice: 0.01. Both put the exact acres on the bill, to two decimals, and stretch no split;
   - Split Billing: 0.01, half a hundredth more for each of the farm's fields (it bills the acres typed and keeps two decimals for each field) and 0.01% of the acres (it stretches a split of 99.99 or 100.01 to 100).

   The acres shown are then made to add up to the bill, except a field where it shows 0 because another bill has the spraying (rule 5). So three farms at 33.33% of 600 acres on Split Billing show 200 each. A split changed before payers were locked that kept the farm's total would pass; production had no posted bill from a job on 2027-01-01, and none can be made that way now.
5. A bill's money and cost are shared over its fields by those acres, to the cent, as the report always did. When a farm pays a different part of the chemical than of the spraying on some fields, or fields got different rates, its money by field is therefore an estimate by acres. The farm's total is exact. A tank bill's acres are the acres sprayed, once: where one farm pays only the chemical and another the spraying of the same field, and both bills are posted and pass rule 4 and 7, the first is shown its money on that field with 0 acres and 0 margin per acre. When the bill with the spraying is not posted, or fails rule 4 or 7, the first shows the acres. A row's margin per acre is the margin of the bills that show acres on that field, over those acres. The row's money and margin hold every bill. So a farm with 600 dollars of margin on a chemical-only bill, and 400 dollars on 100 acres of a later bill for that field, reads 1,000 dollars and 4 dollars per acre. This rule is about bills made from a job: an older bill with field rows of its own at 0 acres still counts in the margin per acre, as before. The total under the table divides all field margin by all acres, as before, so it can be higher than every row. A line under the table says both.
6. The farm that was billed is the farm shown, as before. The report's money total is what was billed, as before.
7. What is not certain stays exactly as it was: a job with a billed field without saved payers (when several farms pay), a Split Billing bill without a job, work on a field that is not in the list of fields, an invoice with a payer row that names another farm than the invoice, an invoice the job does not point at, a job that is not invoiced now.
8. Invoices with field rows of their own, and groups with payers' shares on their field rows, read as before.
9. Only an admin reads it, as before.

## Known gaps, acres only

The money is right in each of these; only the acres beside it, or the margin per acre, are not what one might expect.

- Several farms pay the spraying of one field and only some of their bills count (one voided, not posted or not certain): the field shows only the acres of those that count.
- One bill of a split job passes rule 4 and 7 and another does not: the one that does not is still spread over all the job's fields, so a field can show more acres than it has. The total acres and the money are right.
- Three farms at 33.33% each on Transfer to Invoice: that bill itself says 199.98 of 600 acres, so the report does too, 599.94 together.
- A farm that pays all of the chemical and 40% of the spraying on a field: its acres there are 40% of the field, so the margin on all of its chemical is divided by those.

## Proof

`node scripts/smoke/prove-field-profitability-names-fields-real-schema.mjs` (Docker, network off): each case before and after, each season's and each farm's money against its invoices, who may read it, a season of 8,000 bills within 5 seconds, the undo, and the change applied again.

Its tank bills are made by the app's own functions, from the crew's tanks and passes to `invoice_field_job`, posting, voiding and sending back: one payer on two fields, two payers of different parts, one of the two voided, chemical only, chemical only and then everything on a later job of that field, and a set sent back and billed again. One Transfer to Invoice and one Split Billing set are posted by `post_invoice_group` and read the same as those with the status written. Changed by hand after the app made the bill: the dollars of the 4 dollar example, the acres on the bill with the spraying, and the farm a payer row names (on each of the three paths). By hand are only the three cases the app cannot make (a field not in the list, a bill taken back with its invoice still posted, a bill with field rows of its own) and the big season. The proof fails when one of those lacks a key the app saves for a payer's field.

## Cold review

An Opus reviewer read the first draft on 2026-12-30. Fixed: a tank bill with one payer has no group on its invoice, so it was read from the job's plan (HIGH); a bill made before payers were locked could be read with a later split (rule 4); the size test had no spray records, Split Billing or tank bills. Accepted: money by field is an estimate by acres (rule 5); a job with a sprayed field without saved payers reads as before (rule 7).

Two Opus reviewers read the version for Dev on 2027-01-01. Fixed: acres counted twice when two farms pay different parts of one field (rule 5), splits of three equal payers (rule 4), the check on the locks.
A security review the same day found no access problem and no bill counted twice, dropped or put on the wrong farm. Its three small points were known gaps and are closed since.

Sol read it on 2027-01-01 (1 HIGH, 5 MED, 1 LOW). Fixed: margin per acre counted the money of a bill without acres (rule 5, HIGH); the acres were decided before the other bill was checked (rule 5); the acres shown did not add up to the bill, one tolerance served every path, and a payer row naming another farm was only refused on one path (rule 4); the proof posted no set with the app's own function. An independent review after that (1 MED, 5 LOW) added the line under the table, a cent that repeating acres cost a row's margin per acre, and the first two known gaps.
