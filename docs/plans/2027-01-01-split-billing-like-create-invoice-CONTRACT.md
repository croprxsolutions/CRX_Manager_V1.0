# Behavior contract: a split made from a job bills what Create Invoice would

Read at `4fc3a94a2e` (Dev, 2027-01-01). One database function body and one page.

## Outcome
Saving a split on Split Billing closes its source job, and Create Invoice then refuses that job. So the split must bill all of the job, at the prices Create Invoice uses, or say what it does not.

Reproduced on that Dev before any change, each job billed both ways on a real migrated database:

| Case | Create Invoice | Split Billing before |
|---|---|---|
| Two products on the job, one typed on the split | bills both | bills one, closes the job, says nothing |
| A job with a spraying charge, no service line typed | bills the charge | no charge, closes the job, says nothing |
| List price 30.00 on the spray day, 33.00 now | 30.00 | 33.00 |
| A quote written between the planned and the sprayed day | the quote | the quote, as in 20270508160000 (P12) |
| Page access when a split is saved | n/a | checked, as in 20270508160000 (P13) |
| A product marked as given at $0 | a $0 line | refused: "has no price" |

## Rules
| # | Rule |
|---|---|
| S1 | **Left off means asked.** A split with a source job is refused when a CRX product of the job is on no chemical line, or when the job has an application service that charges one of its payers and that service is on no line (`SPLIT_LEFT_OFF`). The refusal names each one, a product with its sprayed amount, and its DETAIL carries their keys (a product id with its amount, `service:` and its id). Nothing is saved. |
| S2 | **Staff can still save** (Mason, 2027-01-01). The save goes through when `p_invoice.left_off_ok` holds every key that is left off. More left off than was answered, or another amount, is refused again. The activity entry of the save says what is not on the split, and who saved it. |
| S3 | **Not asked about:** the grower's own product, a product marked as given at $0, a line with 0 sprayed, a service that charges nobody on the split, a split without a source job. |
| S4 | **A list price is the one of the job's first spray day,** at each farm's own level, its level now, read with the two functions Create Invoice uses (`_field_work_price_on`, `_farm_level_price`). A list price that day that is not whole cents, or none, is no price, as there. A split without a job reads today's, as before. |
| S5 | **A product's price typed on a line stays for every farm on it** (Mason, 2027-01-01, typed-price decision). The page says so at the box and on the saved result, and a later save that changed a price lists it, with the words a field invoice made by hand uses. One farm's own typed price is marked as that. |
| S6 | **A product marked as given at $0** is still refused on a split (Mason, 2026-12-21: later, with blend tickets). The refusal now says to take it off. Left off, it is not asked about (S3), and Create Invoice would bill $0 for it. |

## Who, and every other way in
- Who may save a split does not change: active admins and sales reps with the page on. The public function and its checks run before S1, so nobody else learns what a job holds.
- Only `_save_field_app_split_invoice_impl` makes a split, and only `save_field_app_split_invoice` calls it. Create Invoice, a blend ticket's invoice and a tank job's bill read the job's own lines, so nothing can be left off there. A job that takes its stock from tanks can't be on a split (`BATCH_JOB_BILLING_FORBIDDEN`).
- The server works out what is left off. The screen only repeats the keys back.

## State and failure
- **The job row is locked** before its lines are read, and the lock trigger of job lines waits for it, so the list can't change between the check and the save.
- **Retry.** A refusal stores nothing, also no receipt. The answered save carries the same key with another request, which the server takes because nothing was stored under it. A repeat of a finished save returns its first answer before S1.
- **Saved again.** S1 runs at every save. The page repeats an answer already given for the same job, until a save has that product or service back on the split.
- **Old rows.** No row changes. A draft saved before keeps its prices until it is saved again, and posting it asks nothing. A job closed before with something left off stays as it is: finding those is not part of this.
- **Old screen, new database:** the refusal shows in words and something left off can't be saved until the page is reloaded. **New screen, old database:** works as before this change.
- **Undo:** `scripts/smoke/split-billing-like-create-invoice-reverse.sql`, after the screen.

## Delivery
One PR into `Dev` with the database and the page: each works with the other's earlier version. At the release the database goes first, as always. This file works with and without `20270507050000`.

## Proof cases
Numbers are those in `scripts/smoke/prove-split-billing-like-create-invoice-real-schema.mjs`.
- 1a to 1c: a product left off is named with its amount and key, and nothing is saved; answered, it saves; another key, one of two, or no list is not an answer.
- 1d, 1g: the spraying charge, left off, answered, and billed; a service without a charge is not asked about.
- 1e, 1f: the grower's own product and one given at $0 are not asked about; two lines of one product are one name.
- 1h, 1i: the same retry key; the activity entry; saved again without and with the product.
- 2a to 2g: jobs billed both ways come to the same lines: list price raised, lowered and changed on the spray day, a blank level, a quote beside a list price, no price that day. A product given at $0 is refused.
- 2h to 2m: a typed price for every farm and for one; a split without a job; a draft saved before; below cost; a tank job.
- 3a, 3b: page off is refused before anything is said about the job; with every other page off it saves.
- Page tests: `src/pages/FieldAppSplitInvoiceEditor.leftOff.test.tsx`.

## Known limits
- **Less than was sprayed.** A product on the split with a smaller amount than was sprayed is warned about on the page, as before, and not asked about here.
- **A flat fee is not a spraying charge.** When the charge is typed as a flat fee, the save asks about it.
- **A switched-off service** can't be picked on a split, so the charge of a job that still has one is asked about and can only be billed as a flat fee there. On Mason's private findings list.
- **The customer's own product** typed on a split was still billed like one of ours. Fixed by `docs/plans/2027-01-02-split-customer-supplied-CONTRACT.md`.
- **Under a cent.** A spray rate so small that it comes to $0 on every farm's acres is still asked about. Saving anyway is right then.
- **An old page.** A page opened before this change is out shows the refusal without the question, and for a product with quotes in its name only a general error. Nothing is saved; a reload brings the question.
- **A cent.** When farms pay different prices, Create Invoice rounds the whole line and shares it, and a split rounds each farm's amount. A farm's line can differ by a cent or so. The prices are the same.

## Decided (Mason, 2027-01-01)
Asked with the example of a job with two products and one on the split: warn and still let staff save (recommended), or refuse. His answer: **warn, can still save.** The same for the spraying charge.

## Challenge
One cold read by Astra (gpt-6.3-astra, high), 2027-01-01, with the contract, the draft function, the Create Invoice functions and the page: 52 findings. Each was checked against the code.

**Changed because of it**
| Finding | Change |
|---|---|
| 3 | Another service on the split no longer hides the job's own charge: the line must be for the job's service. |
| 4 | An answer carries the amount it was given for. After a correction of the job it no longer counts. |
| 1, 2, 18 | The draft billed a product given at $0. Taken out again: Mason put that off on 2026-12-21, to come with blend tickets (S6). |
| 49 | The season is worked out before the charge is asked about, so a job without one is asked about at the rate it would bill. Sol, later: that is the current season, as on Create Invoice, not the one of the invoice date. |
| 12 | The activity entry says "Not on the split", not "not billed": the charge may be on it as a flat fee. The question says it can't be billed later. |
| 13 | The amount is shown as it is billed, to four decimals. |
| 19, 26 | The page's words: a list price is of the spray day, the farm's level is today's, as on Create Invoice. |
| 43, 50 | Said more exactly above. |

**Not so, or already proven**
- 14: a job line's quantity can't be blank. 17: the page sends one form of an id, and the lines are then compared as stored.
- 31: a repeat gives back the finished save with the same key and the same request, as before this change. 32: the earlier refusals are about a split, not a job. 35: a trigger refuses tank jobs (case 2m), and case 3a is the page check.
- 36: page tests and a browser walk go through it. 37, 38: the activity list shows the name of who did it. Admins, sales reps and Billing Office see the entry, now with the products and amounts that are not on the split, and no price. 28, 29, 33, 46, 52: the functions, policies and tests named there exist and were not in the packet; the prover runs on the whole schema.

**Kept as it is**
- 6, 8, 9: an amount or acres other than what was sprayed is warned about on the page (Mason, 2026-12-25: warn). 10: two service lines are both on the page. 15, 16, 27, 30: as in Create Invoice, or under Known limits.
- 20 to 25: a price the person typed, changed or removed is their own act. S5 is about products. A service rate is looked up at every save, as before.
- 51: a split drafted from a job is corrected by saving it again while its page is open. After a cancel the job goes to a field invoice (Mason, 2026-12-22).

**Older than this change, on Mason's private findings list:** 5, 7, 20, 21, 39 to 42, 44, 45, 47, 48.
