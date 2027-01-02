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
| R2 | **Only the customer supplied it:** the line is saved as Create Invoice would: "<product> (customer supplied)", no catalog link, price, amount and cost 0, its EPA number and form, in the unit typed. The amount typed is shared between the farms like any line. A price typed for every farm or for one is not used. No quote, price level, cost check, commission or restricted-use sale comes from it. |
| R3 | **Partly ours, partly the customer's:** the line charges ours, with its usual prices. More than ours is refused (`SPLIT_CUSTOMER_SUPPLIED`), naming both amounts and what to enter. Nothing is saved. Less than ours is taken, as before. The customer's part is not listed on the split. |
| R4 | **Left off:** unchanged. The customer's own is never asked about; ours is, with our amount. |
| R5 | **Unchanged:** a line whose product the customer did not supply for this job, a split without a job, tank jobs (refused), posting, who may save. |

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
- 2a to 2g: partly ours: more is refused in words, ours charges the same as Create Invoice, less, a second line, two lines of ours on the job, quarts, typed prices, left off.
- 3a to 3g: an older draft saved again, a repeat, the product on another job and without a job, ours given at $0, a sales rep, the spraying charge, and both ways posted the same.
- Page tests: `src/pages/FieldAppSplitInvoiceEditor.customerSupplied.test.tsx`.

## Known limits
- The customer's own product that nobody types on the split is not listed there. No money is involved, and it stays on the spray record.
- The customer's part of a product that is partly ours is not listed either.
- The amount typed for the customer's own is not compared with the job's. It is $0 whatever it is.
- The page's hint comes from the spray record. An older job without one shows no hint; the save works the same.

## Open business decisions
None.
