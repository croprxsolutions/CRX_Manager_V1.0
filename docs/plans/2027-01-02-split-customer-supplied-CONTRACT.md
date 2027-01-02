# Behavior contract: the customer's own product is $0 on a split too

Read at `092a251ac3` (Dev, 2027-01-02). One database function body and a few words on one page.

## Outcome
A product the customer supplied for a job is listed at $0 on a split of that job, as Create Invoice lists it, and never charged like one of ours.

Reproduced on that Dev before any change, each job billed both ways on a real migrated database (two farms, 60 and 40 acres, levels 1 and 3):

| Case | Create Invoice | Split Billing before |
|---|---|---|
| 10 gal the customer supplied, typed on the split | a line "(customer supplied)", 6 and 4 gal, $0, no cost | 6 gal at 30.00 and 4 gal at 24.00, with our cost and a commission |
| The same with a price typed, for every farm or for one | no such price | that price is charged |
| One product, 6 gal ours and 4 gal the customer's, 10 gal typed | 6 gal charged, 4 gal at $0 | 10 gal charged |
| The customer's own, without a price of ours | $0 | refused: "has no price" |
| The customer's own left off the split | n/a | not asked about, nothing charged |

## Established decisions
- The customer's own product is a $0 information line with no catalog link on a job's invoice (Mason, 2026-11-22). It bills $0 but stays on the record (Mason, 2026-11-27).
- A product of **ours** marked as given at $0 is refused on a split for now (Mason, 2026-12-21). That is about our products, so it does not change here.
- An amount other than what was sprayed is warned about, not refused (Mason, 2026-12-25). R3 below is not about the amount but about charging for what was not ours.

## Rules
| # | Rule |
|---|---|
| R1 | **Who supplied it is read from the job's own lines** (`job_chemicals.customer_supplied`), as Create Invoice does, never from what the screen sends. |
| R2 | **Only the customer supplied it:** the line is saved as Create Invoice would: "<product> (customer supplied)", no catalog link, price, amount and cost 0, its EPA number and form, in the unit typed. The amount typed is shared between the farms like any line; a farm that takes none of it gets no line for it, as on Create Invoice; if that was the whole split, that farm's invoice has no lines and is $0. A unit that fits neither the job's nor the product's is refused, as before. A price typed for every farm or for one is not used. No quote, price level, cost check, commission or restricted-use sale comes from it. |
| R3 | **Partly ours, partly the customer's:** the line charges ours, with its usual prices. More than ours is refused (`SPLIT_CUSTOMER_SUPPLIED`), naming both amounts and what to enter. The job's unit is read as Create Invoice reads it: "fl. oz" is folded, and a per-acre unit, or an amount too small for four decimals, is refused. Nothing is saved. Less than ours is taken, as before. The customer's part is not listed on the split. A product may be on one line only, as before, however its id is written. |
| R4 | **Left off:** unchanged. The customer's own is never asked about; ours is, with our amount. |
| R5 | **Only a chemical line is of a product.** A fee line that names one (never sent by the page) does not keep it, so it is not recorded as a sale of that product. A service line that names one was refused and now saves without it. |
| R6 | **Unchanged:** a line whose product the customer did not supply for this job, a split without a job, tank jobs (refused), posting, who may save. |

Why R3 refuses instead of cutting the line in two: the typed amount would then not be what the invoice says, and the person would not know why. The page shows our amount beside the box.

## Who, and every other way in
Who may save does not change. Only `_save_field_app_split_invoice_impl` makes a split, and only `save_field_app_split_invoice` calls it. Create Invoice and a tank job's bill already follow R1. A blend ticket's invoice has no customer-supplied line.

## State and failure
- **The job row is locked** before its lines are read, and the lock trigger of job lines waits for it.
- **Retry:** a repeat of a finished save returns its first answer. A refusal stores nothing.
- **Old rows:** no row changes. A draft that charges the customer's own keeps that until it is saved again, and can still be posted. How many there are was not read from production.
- **Old screen, new database:** works; the refusal shows its words without "Nothing was saved". **New screen, old database:** the page's hint would be wrong until the database has this change, so at the release the database goes first, as always.
- **Undo:** `scripts/smoke/split-customer-supplied-reverse.sql`, after the screen.

## Files
`supabase/migrations/20270510130000_split_customer_supplied_at_zero.sql`, its undo and proof in `scripts/smoke/`, `src/pages/FieldAppSplitInvoiceEditor.tsx`, `src/components/field-invoices/sprayedForSplit.ts`, `src/lib/errorSanitizer.ts`.

## Proof cases
Numbers are those in `scripts/smoke/prove-split-customer-supplied-real-schema.mjs`. "The same" means every line, amount, cost, invoice total and commission.
- 1a, 1e, 1f, 1g: billed both ways the same: beside ours, with quotes, without a price of ours, another amount. 1k: the same EPA number and form.
- 1b to 1d: a price typed on it, for every farm, for one or both, changes nothing; one typed on ours beside it counts.
- 1h to 1j: another unit, no amount, left off, and ours left off.
- 2h: a job recorded in "fl. oz". 2i: a unit that does not fit. 2j: a farm that takes none of the customer's own, an amount too small to share. 2k: a fee that names a product. 2l: ours per acre, or too small to record.
- 2a to 2g: partly ours: more is refused in words, ours charges the same as Create Invoice, less, a second line, two lines of ours on the job, quarts, typed prices, left off.
- 3a to 3h: an older draft saved again, a repeat, the product on another job and without a job, ours given at $0, a sales rep, the spraying charge, and both ways posted the same, with no restricted-use sale and no stock movement from the customer's own.
- Page tests: `src/pages/FieldAppSplitInvoiceEditor.customerSupplied.test.tsx`.

## Known limits
- The customer's own product that nobody types on the split is not listed there. No money is involved, and it stays on the spray record.
- The customer's part of a product that is partly ours is not listed either.
- The amount typed for the customer's own is not compared with the job's. It is $0 whatever it is.
- The page's hint comes from the spray record. An older job without one shows no hint; the save works the same.

## Challenge
One cold read by Astra (gpt-6.3-astra, high), 2027-01-02, with the contract, the draft function, Create Invoice's function, the page and the proof: 93 findings, most of them requests for evidence. Each that names a defect was checked against the code.

**Changed because of it**
| Finding | Change |
|---|---|
| 10 | The refusal of one product on two lines compared the ids as text, so another spelling of the same id passed, and each line was then held to our amount on its own. It now compares the ids. |
| 11, 81 | The allowance above our amount was twice what rounding to four decimals can add. Halved, and after Luna's review the allowance itself is not charged: the line holds our amount at most. |
| 53 | The proof now counts restricted-use sales and stock movements when both ways are posted. |

**Not changed**
- 1, 2, 4, 5, 7, 88, 89, 91 (list the customer's own by itself, also on a mixed product): a new feature, no money in it, named under Known limits.
- 3: the refusal is about charging for what was not ours, which has to hold in the database. A different amount of ours is still only warned about.
- 6, 19, 38: the line is $0 and says what was typed, like every line of a split.
- 14, 15: both columns are NOT NULL, and the sprayed amount falls back to the planned one.
- 16: true for the spelling "fl. oz", as the database review then showed, and fixed. A unit that really does not convert is refused by Create Invoice too, and now says so here.
- 27, 28, 82: a saved split opens to be read, posted or cancelled. Its lines are not loaded back into the page; they are typed again, from the catalog.
- 33 to 36: the page only gives a hint; the database decides, and it reads the job as Create Invoice does.
- 50, 58, 62, 63, 66: as for every other line of a split before this change.
- 67 to 70: a draft from before keeps its lines until it is saved again, as named under State and failure. Posted invoices are not rewritten.
- 71, 72: the release order and the undo order are written down.

## Database review
Two reviewers (Opus), 2027-01-02, on the first version. Both found, and one reproduced, that a farm at 0% of the customer's own made the save fail, and that "fl. oz" on a job made the limit refuse every amount. Both are fixed, as is a fee line that names a product (older than this change). Left: a job line with 0 supplied by the customer still counts as theirs, so it is never charged; Create Invoice refuses that job.

One of them read the fixed version again (no BLOCKER, HIGH or MED). Taken from it: 2l and one more function the migration checks before it goes in. Left: the product's sold unit changing in the instant between two reads of one save.

Luna, second round: our part planned so small that it comes to 0 on the acres really sprayed is refused, not read as the customer's alone. Kept: Create Invoice refuses that job too (`JOB_LINE_QUANTITY_INVALID`), so it stops by name both ways.

## Sol, first round
Clean, with four MED and three LOW. Fixed: the page refused a typed $0 on the customer's own product although it says the price does not matter; the page's hint when the customer's amounts are in units that do not add up; a proof case that did not check the other farm's invoice. Kept:
- Our part recorded on two job lines, one of them too small for four decimals: the split charges our part added together. Create Invoice refuses the small line by itself. The difference is less than a cent.
- Partly ours with no usable price and too much typed: the price is named first, then the amount. Nothing is saved either way.
- Our part came to 0 on the acres sprayed: the page says $0 and the save refuses by name, as Create Invoice does.
- A LOW said the proof stops at the save of an older draft. It does not: that case and the ones after it pass.

## Open business decisions
None.
