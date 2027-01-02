# Behavior contract: billing a field job from acres sprayed (slice 3)

**Master copy, rewritten 2026-12-22.** Replaces every earlier draft (git history keeps them). **Mason gave the go for PR 1 (the math and the preview) on 2026-12-22, and for the rest to go into `Dev` on 2027-01-01.** PR 2 is described in "PR 2 as built"; nothing can be billed until he gives the start date. Numbers: `SCENARIOS.md` and `scenarios-calc.py`. Who pays: `CONTRACT-who-pays.md` (FP-1 is live). Review and corrections: `docs/plans/2026-12-21-field-25-lite-CONTRACT.md` ("2.5" below).

## Outcome

The office opens a closed field job, sees exactly what each payer will be billed, and presses one button. CRX makes one unposted invoice per payer. Posting, payments, statements and printing then work as they do today.

**The rule (Mason, 2026-12-21):** bill = the job's rate × the acres actually sprayed. When the tanks used more than 5% above or below that, the office picks planned, actual or a typed amount for that product. Tank amounts never change a bill by themselves. Stock always comes off the real tank amounts.

**Not in this version:** changes to how invoices are built or printed, new crew screens, automatic billing of tank amounts, a price per payer, fuel charges, flat fees, sales tax.

## Facts

Checked in `origin/staging` at `3b63191458`, which holds 2.5 (PR 4479, merged 2026-12-23).

- Production had 0 jobs, 0 invoices and 0 per-line billing sets on 2026-12-22 (read-only count), with `field_batch_stock_enabled` off. There are no old records to convert.
- A job that takes stock by tank (`jobs.stock_path = 'batch'`) cannot be billed by any route today. Trigger `a3_refuse_batch_invoice_before_billing` (`20270417120000`) refuses `completed` → `invoiced` unless the transaction setting `crx.field_billing` holds the job id. Nothing sets it. It was left there for this slice.
- 2.5 gives one quantity per product per job (`_field_job_usage_lines`, `field_job_billing_ready`), sprayed acres per field (`_field_job_field_acres`) and the office's planned / actual / typed picks (`field_job_billing_decisions`). It leaves pricing to this slice.
- First-spray-day prices are already stored: `field_job_price_snapshots` (the job customer's tier price) and `field_job_service_rate_snapshots` (`20270417120000`).
- `job_chemicals.price_per_unit_cents` holds the price on the job screen. Nothing records whether a person typed it or the screen filled it in.
- `job_field_shares` holds a split per field on the job. The job screen fills it from Field Setup and lets the office edit it. Nothing records whether it was edited.
- A field's split by date is live: `field_billing_split_versions`, read with `_field_split_in_force_20270303(field, date)`. Until FP-4, `set_field_billing_split` refuses different product and application shares for one payer (`FIELD_SPLIT_SHARES_MUST_MATCH_UNTIL_FP4`, `20270305190000`).
- Today's job transfer (`transfer_job_to_invoice`, latest body `20270420150100`) already makes one unposted `field_application` invoice per payer, linked by `invoice_group_id`. A group posts and unposts all or none (`post_invoice_group`, `unpost_invoice_group`). `void_invoice` voids one member; when the last live member goes, the job returns to `completed`.
- **Gap:** no screen sends an unposted job group back to the job. Today's only way is to post it and void each invoice.
- **Gap:** a credit memo needs a product return tied to an order (`RETURN_ORDER_REQUIRED`), so a field job's invoice has no credit route.
- `save_invoice` keeps a line's cents when its quantity and price are unchanged (`20270416180000`), so opening and saving a split invoice does not re-round it.
- An `office` role exists beside `admin` and `sales_rep` (`20270405130000`): it saves and posts chemical sales and charges. A field application invoice is saved, posted and unposted only by an admin or sales rep, and 2.5 lets only those two work on field jobs.
- The below-cost wall (`_enforce_below_cost_line`, `20270501100000`) judges every invoice line against today's catalog cost. An admin may approve with a typed reason, logged in `below_cost_approvals`. The job transfer adds its own stricter check with no override (Mason, 2026-11-21).

## Decisions this follows

| Decision | Where |
|---|---|
| Bill = rate × sprayed acres; office picks when over 5% off; invoices never change by themselves; admin corrects "the normal way" | Mason 2026-12-21 (2.5 contract) |
| One price per product per job; no fuel charge | Mason 2026-11-24 c |
| Bill the job screen's price. If the customer has a quote for that product at another price, sent or not, the office is told and picks | Mason 2026-12-22 |
| Pay by Field Setup's split on the spray day; the job's own split is one click away | Mason 2026-12-22 |
| Admins and sales reps may bill a field job below cost, with a logged reason | Mason 2026-12-22 |
| Any sales rep with job access may change the billing price or split another rep saved on a job, until it is invoiced; every pick keeps its name and time | Mason 2026-12-23 |
| Rounding follows chemical sales: other payers round down, the job's grower takes the rest | Mason 2026-11-24 a |
| The split in force on the day a field was sprayed decides who pays; a field with no split bills its own grower | SPEC Q3, GR5 |
| A $0 payer gets no invoice; each payer's invoice pays that payer's own rep | Mason 2026-11-24 e |
| Service rate = the customer's season rate, else the service's default | Mason 2026-11-24 i |
| Products marked Customer bill $0; every other vendor is only a label | Mason 2026-11-29 |
| Billing starts on one date; work sprayed before it was billed in Chem Man | Mason 2026-11-24 k |

The per-grower prices in KI-198 (2026-11-21) lose to "one price per product per job" (2026-11-24 c) for these jobs. The 2026-12-07 answers Q1, Q3 and Q6 that held bills on tank problems lose to the 2026-12-21 rule. "Every product is priced at its first spray day" (2026-12-06) loses to the job screen's price (2026-12-22) and now covers only products with no price on the job.

## Rules

| # | Rule |
|---|---|
| R1 | **Quantity.** Each product's quantity is 2.5's billable quantity for the job, read again at the moment of billing; a pick of 0 means it is not billed. Service quantity is the sprayed acres. Every kept pass counts; planned acres are never billed |
| R2 | **Price.** *(Replaced since 2026-12-30 (`20270508160000`), except for a price the office picks or types, which is still for the whole job: every payer pays the price in a Firm section of its own sent quote, else its own price level on the first spray day, and the job screen's price sets no bill. See `docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md`.)* One price per product per job: the one the office picked or typed for this job; else the job screen's price; else (blank or $0 there, or a substitute not on the job) the stored price for the first day it was sprayed. Job prices are turned into the stock unit as today's transfer does (`_job_transfer_line_price_20270207`). **The office must pick** when the job lists the product at two prices, when a job price comes to a fraction of a cent per stock unit (or its unit cannot be converted), when the job's customer was changed after spraying (the job screen's price and the stored price were both set for the first customer), or when the job's customer has a quote for it at a different price (a quote price that does not come to whole cents per stock unit is one, also when the job has no price, and so is a quote line whose two saved units disagree: it is listed with no price to click). That means any quote, sent or not, that is not deleted, declined or cancelled, was written on or before the product's price day and had not expired by it; a later expiry date already chosen on the quote counts even before it is sent again, so the office is asked rather than the quote passed over. The price day is the day the stored price is for: the job's first spray day for a product on the job (Mason, 2026-12-06), else the first day the product was used. The preview lists each price with its source (job, quote number and whether it was ever sent, perhaps at an earlier price, spray-day list) and the office clicks one or types another; the pick records the one clicked, also when two are the same amount. An amount sent without naming a listed price was typed, and needs a reason even when it equals one. A quote's unit is read exactly as the quote screen reads it. A quote at the same price asks nothing. A product whose stock unit is not the one its stored price and its tank amounts were recorded in cannot be billed until they agree: put the unit back, or correct a tank that differs. (The database already refuses to change a product's stock unit once it has any purchase, order or stock movement, so an older list price in another unit is from before CRX could have sprayed it) |
| R3 | **Service.** *(Since `20270508170000` this is the job customer's rate; every other farm pays its own, or the standard one. See "Each farm's own spray rate" in `docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md`.)* The stored first-spray-day rate × sprayed acres. Rates are kept per season, not per day, so a corrected first day keeps the rate, stored or picked. No service line when the job's copied `application_service_bills_customer` is false or the job has no service. A missing or $0 rate, or one read for another customer, needs an office rate |
| R4 | **One rounding.** Exact quantity × price is rounded half up to a whole cent once per product per job, and once for service. (Quantity × price is read at a millionth of a cent first: a tank shared over acres is a division, and its last digits must not turn an exact half cent into less than half.) That cent amount is the bill; printed quantities are rounded to 4 decimals, so quantity × price on one payer's line can differ from its amount by a few cents, as split invoices do today |
| R5 | **Who pays.** Every pass counts its acres × the payer's share of that field on that spray day (product share for products, application share for service). A split saved slightly off 100% is scaled to 100% first. A product billed as **actual or typed** counts what each pass's tank put on the field instead of the acres, so a swapped product is paid by the fields that got it. Within one tank the contents are shared by acres, as 2.5 counts them (Mason, 2026-12-21: "shared tanks and carries split automatically by acres"), also when its passes ran at different gallons per acre. Only CRX's own supply counts, never the customer's. If any of those amounts is unknown, or no tank held it, acres are used. Other payers' cents and 4-decimal quantities round down and the job's customer takes the rest (shares are read at ten decimals of a cent first, so an exactly whole share never loses a cent to division). If the job's customer has no share of the line, the largest share takes the rest (ties: lowest customer id). On a priced product, no cents means no line; a payer who owes a cent shows at least 0.0001 |
| R6 | **Which split.** Field Setup's split on the spray day. If the job screen's saved split for a field names different payers or differs by more than 0.01 percentage points, the preview shows both, with each payer's dollars, and the office may pick "Use the job's split" for that field, for all its spray days (Mason, 2026-12-22); it must total 100% and differ from Field Setup on one of them (a pick that changes nothing would only hold the old payers if Field Setup is fixed later). A field with no split bills `fields.customer_id`; an extra field with no split bills the grower it was added under |
| R7 | **Lines.** Each payer's invoice has one line per product and one service line, built and printed as job invoices are today, with only that payer's field names and one total of their acres, to two decimals (under 0.005 acre that is 0, and the invoice prints no acres); a product line carries that total. The service line carries the payer's own application acres, as its quantity and as its acres, whoever takes the cents left by rounding (R5), and no application rate. A product line's acres are the payer's, not that product's own, so the year-end summary counts all of a payer's acres for each product on their bill. **A field is on a payer's bill exactly when they have a share of it, however small, that something billed to them was worked out from (an application share for the service line; a product share for a product line, and for one shared by what the tanks put down (R5) only where those tanks went), and its acres are their application acres there when the service bills them from it, else their product acres there, never less than 0.0001: the preview and "Usage changed" show them field by field, the invoice only their total.** Every other field is left out of the invoice, the preview and "Usage changed". Each field counts once: when only one of several products there bills them, the field keeps its whole share, not that one product's part. A product's "total applied" is its line's quantity, never acres × rate; the rate prints only when it was billed as planned. Application date = first spray day. A customer-supplied product is its own line at $0 with no cost: the job's rate × acres, or what the tanks held if the recipe has no amount for it (it is not in the recipe, or its rate cannot be converted); it must print a quantity, so if that tank amount is unknown, or was recorded in another stock unit (rate x acres is always in today's unit and reads no tank), the job waits and both the preview and 2.5's ready list name the product, beside any other reason. An amount too small to print shows 0.0001 on one payer's bill; the printed product quantities add up to the job's, so a payer whose share of a $0 line's printed quantity is under 0.0001 has no line for it. If CRX also supplied some, the CRX part is a normal line |
| R8 | **$0.** Customer-supplied and marked no-cost products are always $0. Any other $0 price needs an office price of $0 with a reason, for the billed quantity it was given at, so a flagged product's amount is chosen first. When that $0 lapses on a product that has a price, the office picks again: it never stays free, or turns into a charge, unseen. A payer whose total is $0 when the job is billed gets no invoice, and none can be edited down to $0 later (R13). A job whose whole total is $0 is refused (`NOTHING_TO_BILL`), stays `completed` and is labelled "Nothing to bill". The preview and 2.5's ready list say so alike, and both name a line too large to bill |
| R9 | **Cost and below cost.** Each CRX line records billed quantity × today's catalog cost, as job invoices do now (stock keeps the real tank amount). The service line does the same with the service's cost per acre, when it has one. If a price is below that cost, whoever bills, **admin or sales rep**, types a reason, which is logged under their name (Mason, 2026-12-22). A rep is told the price is below cost, never the cost. The job screen's price can be edited without a record, so for a rep it shows "not checked yet" until the office saves it as this job's price (one click, no reason); a stored or saved price is checked at once, and an admin always sees the answer. PR 2 keeps this rule when a rep makes the invoices ("Before PR 2", note 1). A rep could narrow a cost down by saving different prices; accepted, because every saved price is kept with their name (Mason, 2026-12-23). The app never shows a rep a cost, but a rep paid on profit sees their own commission, and from it a cost can be worked out; that is so today on order and field invoices, and it stays so here. This covers field job billing only; the wall stays admin-only everywhere else, including a later edit of the invoice. A product whose catalog cost is missing or not a whole cent must be fixed there first, and the preview says so |
| R10 | **When.** Only a closed tank-stock job that 2.5 calls ready, whose first spray day is on or after `field_billing_start_date`. With no date set, nothing can be billed. A job CRX has already billed once stays billable here even if its first day is corrected to before the date. A tank warning never blocks |
| R11 | **Once.** A job with a live invoice cannot be billed again. A billed or live-invoiced blend ticket on the job refuses, as today |
| R12 | **After billing.** Nothing changes an invoice by itself. "Usage changed" recalculates with the billed prices and the way each product was billed (planned, actual or typed) and shows each payer's difference in fields, quantity and cents, for the payers who have an invoice in the set or would get one now; on both sides only what is on an invoice counts, so a payer who had none shows every line and acre as new, and one who would get none now shows theirs as gone (while a product cannot be compared, every billed payer who still buys product on the job stays, so the note may then list a payer who will owe nothing; a payer with no invoice in the set is listed once something they owe can be worked out, and until then the note names only the product). A product now over 5% off plan is marked "needs a pick to bill again"; a product is named as one that "cannot be compared", without a dollar guess, when it is new with no price, its amount is unknown or too large, its stock unit is not the one it was billed in, or it was billed at a typed amount and is not shared today (by tank, or by acres) the way it was billed. While a product cannot be compared, the field changes in the note may be incomplete, and the screen says so beside that product's name (accepted limit, 2026-12-25). "Invoice edited" shows when a live invoice's total or lines differ from what was billed, in anything the lock on its lines covers (one list, `_field_job_line_says`). Both are worked out when the page opens, so they clear themselves |
| R13 | **Billed lines are locked** (Mason, 2026-12-25). Once a tank-stock job is billed, no line of its invoices can be added, removed or changed, by anyone. The notes, date, terms, PO number and sales rep stay editable. This is while the set is unposted. A posted invoice is read-only, as every posted invoice is, and its set must be unposted before it can go back. To fix a line: send the set back, fix the job, bill again |
| R14 | **A stale screen saves nothing.** A save of a tank-stock job's invoice says which version of it the screen opened. If the invoice changed since (saved, posted, sent back, paid), or no version is sent, it is refused: "This invoice changed since you opened it. Reload and try again." |

## Who and which route

| Route | Admin | Sales rep | Everyone else | After this slice |
|---|---|---|---|---|
| Preview, office price, split pick | yes | yes, with job access, on any rep's job (as 2.5; Mason, 2026-12-23) | refused | new |
| Make invoices | yes | yes; below cost with a reason (R9) | refused | new |
| Send the unposted set back | yes | only when every invoice in it is under their name (the posting rule) | refused | new |
| Post / unpost the set | yes | posting as today: only sets that are all under their name; unposting as today, by role alone | refused as today, the `office` role too | unchanged. The set is under whoever made it, as Create Invoice's are. The preview says that name (`invoices_under_name`) apart from each payer's own rep, and the made set, like the answer to "Make invoices", says who it is under and whether this person can post it |
| Void a posted invoice | yes | no | refused | unchanged |
| `transfer_job_to_invoice`, Split Billing, blend-ticket invoice on a tank-stock job | refused | refused | refused | unchanged; still refused, because only the new writer sets `crx.field_billing` |
| `save_invoice` on one unposted member | header only | header only, own invoice | refused, as today, before anything else is judged | any added, removed or changed line is refused (R13), and so is a save from a screen whose copy is no longer the saved one (R14), a new date after today, and a save to a deleted invoice (S28; "PR 2 as built") |
| Hand-typed field invoice for the same work | as today | as today | as today | unchanged; an overlap warning is a follow-up |

The server decides everything from ids: job, field, product. The screen sends no amount except an office price or rate, which is stored with who, when and why. Costs are never returned to a sales rep, nor are a product's no-cost mark, its reason and who set it. That such a product costs $0 may be inferred: it shows $0 with no source and no question, also before its quantity is chosen, it is never below cost or missing a cost, and only a price above $0 is refused ("always given at $0"). Mason accepted that inference on 2026-12-21 (`docs/manual/decision-log.d/2026-12-21-no-cost-item-rep-sees-zero-cost.md`), so nothing here hides it. Job usage, the ready list's products and a correction's lists and result describe every product that bills at $0 the same way.

## What gets built

**Two tables** (row security on, no direct access for any login; read only through the functions below, which check job access; append-only):

- `field_job_billing_choices`: job, kind (`price`, `service_rate`, `split`), product or field, value (cents, `job_split`, or "back to automatic"), where the price came from, the stock unit, reason, who, when. The latest row counts. A typed price or rate needs a reason; clicking a listed price does not. A pick is kept when a set is sent back; it lapses, and the preview says so, if the job's customer, or the product's price day or unit, changes, or if the job's split it chose changes.
- `field_job_billings`: one row per time a job is billed: job, `invoice_group_id`, its invoices, the first spray day, and the basis (each product's quantity, pick, price, price source and unit; the service rate; each pass's field, day, acres and split version; each payer's lines; each invoice's lines as written). Those stored lines include each line's cost, which the lock on the lines compares; no function returns the basis. It gains one closing note, once: who sent the set back, when and why.

**Functions:**

| Function | Does |
|---|---|
| `_field_job_invoice_lines(job)` | The one calculation (R1–R6), read from 2.5's quantities and the job's passes and tank segments: job lines, payer lines, open questions. Used by the preview, the writer and "Usage changed". Not callable by any login |
| `preview_field_job_invoices(job)` | Office read: 2.5's reasons, the lines per payer, price and split differences, each payer's own rep, the name the invoices will be under, and a `state` fingerprint of that whole answer plus everything behind it: every pass and tank revision (tanks carried in too), cost change, unit, Field Setup's split version (also while the job's split is picked), listed quote price, customer and commission split (the job's, or its quote's when it has none). No cost goes into the fingerprint, only the product's price version and the service's last change; costs are returned to an admin only. Jobs access is enough to see who pays, even for a rep whose Fields page is off |
| `choose_field_job_billing(job, state, kind, target, value, reason, key, source)` | Saves an office price, rate or split pick, or returns it to automatic. `source` names the listed price that was clicked (`job`, `spray_day` or the quote's id) and is checked against the list; a blank or $0 job price has none, so that $0 is typed. Refused if `state` is old, or once invoiced |
| `invoice_field_job(job, state, below_cost_reason, key)` | Makes the whole set or nothing |
| `get_field_job_invoices(job)` | Office read, no cost for anyone. A rep who may not read every invoice of a set by the rule on invoices (made by them, or they are its salesperson; `20270505040000`) gets who billed it and when, when and why it was sent back, and no number, amount, status, payer or id, and no preview while the job is billed. Otherwise: the start date, and `blocked_by`: what keeps a *ready* job from being invoiced (no start date, first sprayed before it, a billed blend ticket); what the job still needs is the preview's list, so an unfinished job has no `blocked_by`. The live set with each member's status and whose name it is under, any payer no longer billed because their invoice was voided or deleted, `group_state`, whether this person can post it, and send it back and if not why, "Usage changed", "Invoice edited"; earlier sets |
| `set_field_billing_start_date(date, shown, key)` | Admin only. Sets or clears the start date while no field job has been billed, and only if it has not been changed since the admin's screen read it (`shown` = the setting's `updated_at`) |
| `return_field_job_invoices(job, group, group_state, reason, key)` | Cancels the named set if it is still exactly as the screen showed it and every live member is unposted now with no payment, prepay or credit on it; cancels its pending commissions, clears the job and spray-record links and returns the job to `completed`. A set that was posted and then unposted qualifies. Moves no stock |

2.5's $0 check (both `has_price` and its $0 confirmation) is replaced by R2 and R8, so there is one answer to "what does this cost". Its confirm button then saves an office price of $0, given for that billed quantity: a new quantity asks again, as in 2.5. The button is refused when the spray day, customer, stock unit or latest price pick changed since the screen was read, so a second person confirming the same $0 is told. A late retry of a $0 confirmed before this change returns that first result and saves nothing. On an invoiced job the button still needs an admin and an open correction, as in 2.5. A $0 confirmed before this change is asked again. The price snapshot gains the stock unit it was stored in.

**The writer, in order:** check role and job access → lock the job and every job sharing its tanks (id order), then the tanks (`_field_job_lock_tanks`), then the fields and their splits → return the saved result if this key already succeeded for the same person and the same whole request (with the set's current status), and refuse the key for anything else → re-check R10, R11 and 2.5's reasons → recalculate and refuse if `state` differs ("Something changed. Review it again.") → write the group in the same shape as today's transfer: draft, lines, share row, then `unposted` → set `crx.field_billing` and mark the job `invoiced` → link the spray records → commissions, each payer on their own profit with their own default split (the job's customer keeps the job's split) → `field_job_billings`, audit and activity rows. Any failure rolls back everything. The other two writing functions use the same key rule.

Quotes are not locked: a quote never sets a price by itself, so one saved during billing counts as saved after it. The `state` check covers rows added while waiting. A record re-filed by a correction on an invoiced job gets the same `invoice_id` as the job's other records. The job's live set is found by the invoices' `job_id`, not by the single `jobs.invoice_id` pointer, so voiding one member never hides the others.

**The below-cost change** is one branch in `_enforce_below_cost_line`: for the operation `invoice_field_job` only, an active sales rep's reason counts as an admin's does. It is a money permission change, so PR 2 needs `/security-review` as well as Sol.

## Before PR 2: the database items (2026-12-23, moved to Dev 2026-12-31)

Migration `20270505030000_field_billing_before_invoices`, issue #4654. No price, rate, split, stock or invoice rule changes: every job's bill is the same, worked out faster. A preview's answer changes only where it offered a split pick the save refuses, hid an impossible quantity behind another question, or asked for a catalog cost on a job whose whole total is $0; a screen open on such a job is asked to review it again. The retry keys of a quantity decision and "Usage changed" for a $0 price came with `20270504080000` (PR 4655); this file leaves both as they are.

| Item | Before | After |
|---|---|---|
| Who writes a job's split (`job_field_shares`) | `save_job`, and direct table grants | Only `save_job`: every direct write is taken from the API roles and any other login, and the three write policies go, as `20270303110000` did for `jobs` and `job_fields` (here the service role's too). Reading is unchanged. No screen, in production or here, writes the table directly |
| `NOTHING_TO_BILL`, and a line too large to bill | Preview only | The ready list (`field_job_billing_ready`, `get_field_job_usage`) gives the same reasons as the preview, from one function |
| A quantity too large to print, on a product that also has a price question or a changed stock unit | Only the other question shows | Both show |
| A missing catalog cost on a job whose whole total is $0, with nothing else to settle | `COST_MISSING` | `NOTHING_TO_BILL`. While another question is open (a correction, say) the cost is still listed beside it |
| "Use the job's split" on a field where it already matches Field Setup | Accepted | Refused (`FIELD_BILLING_SPLIT_SAME`). A pick already saved stays, is shown, and can be put back to automatic. The preview's `can_use_job_split` is true only where the save takes the pick, so not on a job still in progress either |
| Preview when many fields have a different split saved | The whole bill is worked out again for each field | What no split can change is worked out once |
| A price, rate or split choice's late retry, while another action's receipt holds the key | Refused | Returns the first result, as a quantity decision's does |
| How job usage describes a $0 product (`has_price`, `zero_price_confirmed`) | From the price and the product's own setting | From the price alone, so every CRX product that bills at $0 for its quantity reads the same (the customer's own product keeps its own words, "Not billed"). At a quantity of 0 nothing bills, so `zero_price_confirmed` is false for every product, and `has_price` says only whether the product has a price above $0 or a price question that is not "is it free?". The $0 button answers the same for each. A correction that is open while this file is applied can show "Usage changed" for an always-$0 product, or for a $0 price given at a billed quantity of 0, because its list from before says it the old way; the next correction does not. The job page and the ready check now work out the whole bill each time (about a tenth of a second more on a job of 30 fields and 12 products) |

**Other ways in.** Only `save_job`'s own private bodies write `job_field_shares` (checked in the migrated database; the preflight refuses if a caller-rights function writes it). The lock on an invoiced job's split is unchanged.

**Undo.** `scripts/smoke/field-billing-before-invoices-reverse.sql` puts the six bodies back and leaves the direct writes closed (the migration's header keeps the statements that opened them). It takes its own row out of the migration ledger, so the migration can be applied again. After an undo, job usage tells an always-$0 product from one the office gave at $0 again. Undo newest first: it refuses while the ledger holds any later migration, whatever that one does, when one of these bodies is not the one it wrote, or when a function that is in no migration uses the calculation. Run it before the preview's own reverse.

**Review answers, 2026-12-31.** A quantity between 99,999,999.99995 and 100,000,000, or a service on 100 million acres or more, still reads as ready until `20270507023000`, whose line amounts refuse both: both lines are the preview's own text, no field job comes near them, and the invoice column refuses such a line, so nothing wrong can be billed.

**Notes for PR 2 (what `invoice_field_job` must honor):**

1. **R9.** For a sales rep, a line whose `below_cost` is null in `_field_job_invoice_lines` is a job screen price nobody has saved. Refuse, name the product and ask the rep to save it as this job's price first. Never answer "below cost" on such a line, by a message, another error or the reason box. An admin is not asked: `costs` has the answer.
2. **Ready.** `_field_job_ready_reasons` is now the whole list, the job's total included.
3. **Usage changed (R12).** On an invoiced job PR 2's comparison with `field_job_billings` decides, not the correction's own mark, which covers only quantity, acres per field and whether a product bills at $0. One change needs PR 2:
   - **The first spray day.** Finish keeps an invoiced job's stored prices, so a day-only correction moves no quantity and lapses no $0, and the mark stays off. The invoice prints that day (R7) and who pays goes by day (R5). Store the first spray day in the basis; when it differs, show "Usage changed" naming both days, also when no cent differs.

   A product's always-$0 mark cannot move under a job: one with a job line or a stored job price can never be marked, and a mark is permanent (`20270501100000`).

   Proof case 19.

**Open questions (nothing built):**

- **Mason: a lapsed split pick.** When the job's split changes after the office picked it, the pick drops out and Field Setup's split bills. Today the preview marks the pick lapsed and the job stays ready. Keep that, or make the job wait for a new pick, as a lapsed $0 does? Recommended: wait, because the payers changed without anyone choosing it.
- **The quotes owner: a quote's written-on date.** R2 uses it to decide which quotes count, and only the quotes side stores it. Field billing has no second record to check it against, so it cannot be made safe here.

**Proof.** All of PR 1's cases with every migration up to this one applied on top; then each row above failing before and passing after, every job's preview compared before and after, and the timing with 30 different splits. From Git Bash, in the repository. The two passes share nothing, so they can run at the same time; each keeps its container:

```bash
FIELDBILL_PASS=1 FIELDBILL_CONTAINER=fbill-one FIELDBILL_PROOF_DIR=../field-db-proof/before-invoices-1 node scripts/smoke/prove-field-billing-before-invoices-real-schema.mjs
FIELDBILL_PASS=2 FIELDBILL_CONTAINER=fbill-two FIELDBILL_PROOF_DIR=../field-db-proof/before-invoices-2 node scripts/smoke/prove-field-billing-before-invoices-real-schema.mjs
```

2.5's own proof with the two billing files on top:

```bash
FIELD25_CONTAINER=f25-proof \
FIELD25_ON_TOP=20270504080000_field_billing_preview.sql,20270505030000_field_billing_before_invoices.sql \
FIELD25_ON_TOP_REVERSE=field-billing-before-invoices-reverse.sql,field-billing-preview-reverse.sql \
node scripts/smoke/prove-field-25-lite-real-schema.mjs
```

## PR 2 as built (2026-12-24)

Migration `20270507023000_field_job_invoices`. How it settles what the text above leaves open:

| Point | As built |
|---|---|
| A set of one invoice | The billing record always has its own set id. The invoice carries a group id only when there is more than one, as Create Invoice does, so a single invoice is posted the ordinary way |
| Lock order when billing | Retry key, this job and the jobs sharing its tanks (id order), the tanks, the caller's staff record, the fields, the products, the service, the start date. The job customer is not locked: `state` covers it. The commission splits paid, the payers' payment terms, and the applicator's and rig's names, are read in the same statement as the state that is checked, so they are the ones it holds |
| What `state` covers | Everything copied onto an invoice, also what the preview does not price: the job's note and season, each field's crop, the applicator and rig, each product's form and EPA number, the recipe's rates, and each payer's payment terms, which set the due date. A change in any of it asks for another look. Because the state holds more, a preview opened before this migration asks for one too |
| Lock order when sending back | Retry key, the set's group lock, its invoices, the job, its commissions: posting's and voiding's order. Holding the commissions makes a payout batch being created at that moment wait, or be seen |
| An already invoiced job | Refused as already invoiced before anything else is checked, so the second person is told exactly that |
| `group_state` | The version posting uses, of every member whatever its status |
| Who may send a set back | An admin, or the rep every invoice of the set that is not deleted is under, a voided one too: the check posting makes. The activity feed says who sent which invoice numbers back; the reason is only on the job's own record, the invoices and the money log |
| A voided or deleted member | The rest can be sent back while they are unposted. While they are posted, a set with a voided invoice in it cannot be unposted, so the job says (`POSTED_MEMBER_VOIDED`) that an admin voids the others too, after taking any payment off them and reopening the month if it is closed; the job then returns to `completed` and bills again. An invoice a returned check was on cannot be voided (M9), so that set stays as it is and the job stays invoiced; the message says so. **After a delete the others can also be posted; after a void they cannot**, because group posting refuses a set with a voided invoice in it: send the rest back and bill again. The job names the payer and the amount no longer billed (`not_billed`: the invoice's last total, or the first one when its row is gone) in both cases, also after the others are posted and when no invoice of the set is left (then on the earlier set). A set voided one by one has no send-back note |
| `can_post` | Best effort: whether posting would refuse this set now for one of the reasons it knows (`post_blocked_by`: `NOTHING_LIVE`, `NOT_YOURS`, `POSTED`, `MEMBER_VOIDED`, `PERIOD_CLOSED`, `PAYER_INACTIVE`). Posting itself decides, and may refuse for something else. The answer to "Make invoices" says it too, as of now also on a retry |
| Service cost | *(This is for one rate for everyone. Since `20270508170000`, when the farms' rates differ it always goes by acres: S7 in `docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md`.)* Each payer's service line carries the cost of that payer's own acres: the job's service cost is shared over every payer, with running totals, so all the shares add up to it to the cent. At a rate below cost (a $0 rate too) it is shared by each payer's application acres, so a payer whose service comes to nothing, or who gets no invoice, keeps their share: it is on no invoice, and never on another payer's. **At any other rate it is shared by their service cents, on purpose:** the cents the other payers' rounding leaves go to one payer (R5), and so does the cost behind them, less than a cent for each of the others; a payer with no service line then has none of the cost. Sharing by acres there too would put a cost a cent above the price on some lines and ask for a below-cost reason on a job priced at cost |
| Product cost | Stored per stock unit, as Create Invoice stores it, so each invoice's cost is that × its printed quantity, rounded. Added over the payers it can differ from the job's by a cent or so either way; the unit cost itself is never changed or cut |
| A save from the invoice screen | On a tank-stock job's invoice it changes the header only: lines, cents, cost, share and commissions stay as billed, and the below-cost check is not asked again. "No line changed" is judged on what the screen sends back, which is not letter for letter what is stored (a rate or acres of 0 comes back as none; lines are numbered from 0). A line's total is not judged: it follows from its quantity and price, and the stored one stays. Every other kind of invoice is saved exactly as before |
| A save that changes, adds or removes a line | Refused with `FIELD_BILLING_LINES_LOCKED`, header and all, for an admin too: send the set back, fix the job, bill again (R13). No other route writes a line of such an invoice: the app has no write access to `invoice_items` or `invoices`, the field application and Split Billing editors take only invoices they made, the order, delivery, return, discount and tax routes reach only sales invoices, and "return to scheduling" is refused |
| A save from a stale screen | The screen sends `expected_version`, the version it already sends to post (`invoice_postable_version`). It is compared under the invoice's lock before anything is written; different or missing, the save is refused with `FIELD_BILLING_INVOICE_CHANGED` (R14). It covers the header, lines, shares, payments and the customer's payment terms, which are held until the save is done (after the invoice, as posting does), so the due date follows the terms the screen showed. A retry of a save that went through gives its first answer. A deleted invoice keeps its own message. The office role is refused first, as on every field invoice: an admin or sales rep saves it |
| The date on the invoice screen | On a tank-stock job's invoice a new date after today (Central) is refused in plain words (S28), and the date box stops there. A date that does not change passes. Other invoices: as before. A new date is also refused while a commission of that invoice is in a payout or paid, as any save was before; a note alone is not. The invoice keeps its own season, whatever season a save sends |
| A deleted invoice still open on someone's screen | On a tank-stock job, saving it is refused in plain words and changes nothing |
| The job's commission split | Billing keeps the split it used on the job, as Create Invoice does. **Only a job that stores no split at all** (an old one, from before jobs kept it) reads its quote's, or its customer's, when billed; a send-back gives it none again, so the next bill reads the quote's as corrected meanwhile. Every job made today keeps its own from the start: one scheduled from a quote copies the quote's, and **a quote with no split stores an empty one**, so people added to the quote later earn nothing from that job, also after a send-back; one made without a quote copies the customer's. A job's own split is never touched by a send-back, and a person in it who has left or was renamed since does not stop one. Voiding or deleting the last invoice of a set one by one, instead of sending it back, leaves the split it was billed with on the job, as voiding does today |
| The below-cost log | The shortfall logged for a product line is worked out from its printed quantity (four decimals) and the unit prices, as for every other sale, so on a very small quantity it can differ by a cent from the invoice's own cost. The invoice's cents and cost are the exact ones |
| Commission too small to share | A profit of a few cents between several people: the shared commission helper leaves the last of them below zero, which the commission table refuses. This bill then shares those cents by running totals, the largest share first, so nobody is below zero and they add up to the profit. Every other amount is the helper's, which is not changed; Create Invoice still stops on such a job |
| A line that comes to no cents | A priced product or service that comes to $0.00 for the whole job is on nobody's bill. When its cost comes to no cents too, it is not shown as below cost, and asks a rep to save no price and an admin for no reason. When its cost is a cent or more it is asked about like any other line. So whether a rep is asked to save its price can hint that the cost of that tiny amount is under half a cent: accepted. A product with no cost in the catalog is still asked about |
| A quantity an invoice line cannot hold | A line holds 8 digits before the point, for its quantity as billed, that quantity's GL/LB equivalent and its printed rate. The preview, billing and "Usage changed" ask one check (`_field_job_line_amounts`). A larger one is refused on the preview and the ready list by the product's name, not while billing, and is `too_large`, with no dollars, in "Usage changed" |
| Below cost, for a rep | The reason counts only for a new line of `invoice_field_job`, from an active sales rep, typed plainly. No reason, another operation, an edit of a line and any other role are refused as before |
| Start date | Admins can write settings directly, so the row guards itself: any direct change to it (the date, who set it, when, its description), rename or removal is refused. Whole dates from 2020 to 2099. The action takes the row's `updated_at` as the screen read it, not only the date: after set, clear, and a late retry of the first press, the date alone would look unchanged. So no old press can undo a newer decision, and no table of its own is needed |
| Activity lines | The two new kinds are written only by these functions; no login can add one |
| A blocked send-back | An open commission payout refuses it, as voiding does. A commission already paid stays paid, the next bill writes new ones in full, and every admin is told both. Money counts while it is still on an invoice: the rows a voided payment or a returned check leaves as history do not refuse it |
| "Usage changed" | Compares each payer's lines and fields with the basis, at the billed prices; product acres and application acres are told apart. The basis keeps the passes and tanks the lines were shared by. What cannot be compared is in `unknown` with its `why` (`amount`, `price`, `too_large`, `unit`, `shared_differently`) and out of both sides. While something is in `unknown`, the field changes may be incomplete (R12) |
| "Invoice edited" | A live invoice's payer, total, lines or their order differ from what was written. With the lines locked no screen can cause it; it stays as the check that they are as billed. Dates, notes and terms do not count; a line's wording, or a printed rate, total applied, GL/LB equivalent or EPA number, does. The PDF prints a product's name from the catalog as it is that day, as on every invoice, so a product renamed after billing prints its new name without showing as edited |
| A retry key after its receipt expires | Kept for good on the billing record, with the first result: a late retry returns the payers, numbers and cents as first made, even when an invoice row is gone, and only each invoice's status is today's. A billing choice (price, rate, split, quantity) checks only the choices' own keys, so it could save under a used "Make invoices" key; both late retries still get their own first result |
| "Return to scheduling" (`transfer_invoice_to_job`) | Tank-stock jobs go back through Send back; this action says so. Every other job: unchanged |
| The field application invoice screen's two header saves (`update_field_app_invoice_billing`, `update_field_app_applied_info`) | Refused for a tank-stock job's invoice, for everyone and whatever its status, before anything is written, also when other invoices are in the same save (Mason, 2026-12-25). Whoever may open the invoice is told it is changed on its own page (`FIELD_BILLING_OWN_PAGE`); anyone else gets the answer for an invoice that is not found. That screen already sends a job's invoice to its own page, so nobody meets this there. Every other field invoice: unchanged |
| Payer lines (`invoice_shares`) of a tank-stock job's invoice | Written only by the app's own functions, whatever the invoice's status (Mason, 2026-12-25) |
| Who the invoice page lets save and post a tank-stock job's invoice | The server's rule: an admin, or the rep it is under (or who made it, when it has no rep). A rep whose invoice's set also has another rep's in it can save theirs; an admin posts the set. Every other invoice: unchanged |
| A correction that adds a pass, finished while someone is changing the job's invoices | Told in plain words to try again (`FIELD_BILLING_BUSY`); nothing is saved. Before, the two could wait for each other until the database stopped one |

**Proof.** `FIELDBILL_CONTAINER=fbill-proof node scripts/smoke/prove-field-job-invoices-real-schema.mjs`. The earlier proofs also run with this file on top: the one in "Before PR 2" with `FIELDBILL_ON_TOP=1`, and 2.5's with `20270507023000_field_job_invoices.sql` added last to `FIELD25_ON_TOP` and `field-job-invoices-reverse.sql` first to `FIELD25_ON_TOP_REVERSE`.

**The two undo files** find out what was applied later from the migration ledger, and refuse too while any other function, put in by hand, uses one they take away. "Later" goes by the ledger's version, which our apply step and production stamp with the time of the apply, so a lower-numbered migration applied afterwards (another branch's) holds the undo back too. Only on a ledger that keeps the files' own numbers as versions would it not be noticed: there, check by hand what was applied since.

## After PR 2: the list and the double-bill check (2026-12-25)

`20270507080000`, after `20270504070000` and `20270507023000`.

- **Possible Double-Bill** counts the invoices one billing of a tank-stock job made (`field_job_billings.invoice_ids`) once. Every other invoice of the job counts by itself, so a second set, an ordinary invoice beside a set, and an ordinary job billed twice or split are flagged as today. A blend ticket's invoice names only its ticket; when that ticket's job has a set with a live invoice (not voided, cancelled or deleted), the set's invoices are flagged for it too. The ticket's own invoice, which names no job, gets no flag of its own. It stays a warning. A false flag clears at the next check; one an office user put away stays put away.
- **Jobs on hold.** `get_field_jobs_on_hold()` names the jobs of the Unbilled list that field billing does not take: `NOTHING_SPRAYED`, or `BEFORE_START_DATE` by the same rule as Make invoices (a job CRX has billed once is not held). It gives the job's id and first spray day, no customer and no money, to the people who may read the job's invoices. With no start date set only `NOTHING_SPRAYED` is named. If the call fails, the screen offers billing as before: Make invoices refuses such a job by itself.

## PR 3 as built (2026-12-25)

Screens only, no migration. The calls and every word are in `src/components/jobs/fieldJobBillingModel.ts`.

| Point | As built |
|---|---|
| Where it is | The Billing part at the end of Field work review on the job, once the job is closed. `/jobs/<id>?tab=billing` opens there: from the Unbilled tab, the invoice page and the Billing button at the top of the job |
| What is read | `get_field_job_invoices`, then the preview only when there is no live set. Both are read again whenever the field work is, and after every write. When the reads do not agree on the job's status (it was billed in between), all are read once more, once for each Refresh |
| What is sent | Ids, the state shown and the answers. The only amounts are an office price or rate, in whole cents from the typed digits |
| A lost answer | Make invoices and Send back freeze: the reason is locked, and the one button, Try again, sends exactly the same request with the same key, so a retry never becomes a new bill. Closing the dialog, which reads the job again, ends that, and so does a read that finds the job or the set changed. A read that finds the same version leaves it: it is the same request with the same key. The key belongs to the person, the job, its state, everything typed and the number of sets so far, so a job billed again exactly as before is a new request |
| A refusal | The job is read again. The refusal and what was typed stand at the end of Billing until the next request, a success anywhere in field work, or Cancel, also when the reload fails, or finds the job billed or posted. The dialog of Make invoices or Send back closes. What was typed is in it when it opens again on the same job state or set; on another one the box is empty. The price dialog stays open, or comes back filled in after a reload that failed. Cancel forgets what was typed |
| A price, a rate, no charge | The dialog names the amount it is for, and belongs to the job as it was when it opened. If the job changed, it says what moved, or that something else did, keeps what was typed, and takes Continue and then Save. If the application itself was swapped, it says so and the typed rate is gone |
| A job that changed status | The page takes a new status only from this person's own Close job, End unsprayed, Make invoices or Send back. When a read here finds another status than the page loaded, the page changes nothing: a bar asks to copy what was typed and reload, and until then the page does not save, send a notice or cancel. Field work and Billing go on with what they read. Where unsaved job edits hold Make invoices or Send back, the same Reload is offered |
| Always $0 | No Change price where the price is $0 with no source and no choice of the office: any price above $0 is refused there. It tells a rep nothing the line does not show |
| No start date, or sprayed before it | Said as soon as the job is closed, though the database names it only for a ready job. A job from before the date, unless CRX billed it once, and one never sprayed, ask no questions, and Planned and actual product offers no amount and no "No charge" for them. An open amount, price or rate dialog closes when a read finds that |
| The confirmation | Every payer; one who owes $0.00 has "no invoice" beside it. A repeated request that finds the invoices voided, deleted or posted since says that, not "made". A repeated Send back that finds the job billed again says that; when the read after it failed, only that the invoices were sent back |
| Page access | Links, and "you can post them", only for pages the person has |
| Planned and actual is slow, or cannot load | The field work of an open job, Billing and its prices do not wait for it. Choosing an amount, changes to a closed job's passes and Make invoices do: the shared tank note comes before the confirmation. If it cannot load, Make invoices says that this could not be checked, where it can be pressed, and goes on |
| Start date in Settings | Save sends the date and the version the person saw. There is no Save while the date is being read or could not be, and a read that finds another version closes the confirmation and shows what is saved. After a save with no answer, "this may have gone through" stays, and no date is called saved, until the date could be read. Try again reads it |
| Send back, for an admin | The confirmation says that commissions already paid out stay paid and the next bill writes new ones in full |
| A sales rep's prices | A price nobody has saved is on the list with one Save price button for each product, and one Save all prices for two or more (`docs/plans/2026-12-29-save-all-prices-CONTRACT.md`). No cost is shown to anyone here, only "Below cost" |
| Shared tank (S16) | A note above Make invoices. It does not block |
| Below cost | One reason for the whole set, asked in the confirmation. A product given at $0 that costs something asks too (R9): the reason given for its "No charge" is in the box already, by name when more than one line is below cost, and can be changed |
| "Usage changed" | Each payer's total billed and now, their changed lines and fields. A payer at $0 on one side had, or would get, no invoice, and it says so. What cannot be compared is named with why and no dollars. The payers' amounts are then "what can be compared", never "billed", and the field changes are said to be maybe incomplete |
| The invoice page | Post follows `can_post` and `post_blocked_by`, which look at the whole set, and says why in the set's words. Save follows the invoice's own name, the server's rule. Posting does not need the Jobs page: whoever cannot read the set, for that or any other reason, is offered Post, and posting decides. Without the Jobs page there is no link to the job, in plain words |
| Jobs that are not billed | The Unbilled tab keeps them, with the job link and no Open billing: "Before CRX billing" with the first spray day, or "Nothing was sprayed" (`get_field_jobs_on_hold`). Bill next passes them by. If that read fails, the job is offered as before and its Billing part says why it is not billed. Someone without the Jobs page has no Open billing at all: every tank-stock job says "Billed on the Jobs page". No job row opens and there is no View all: both lead to that page |
| An answer with no words, or an error without a code | A plain line for the person, never the database's text, and one report to Sentry for each code and wording. A refusal that has words is not reported, except the four that nobody's press can cause: a total that does not add up, and a retry record that is missing, unusable or for another request |

**Added 2026-12-29:** one "Save all prices" for a sales rep (`docs/plans/2026-12-29-save-all-prices-CONTRACT.md`).

**Proof.** `node scripts/local-app/walkthrough.mjs test field-job-billing.spec.ts`: two payers from open questions to invoices, the first answer to Make invoices and to Send back lost and the same request sent again, posting, unposting, a tank amount corrected in the database, send back, billing it again, a job from before the start date, one never sprayed, no false double-bill warning, and a sales rep with and without the Jobs page.

## States, timing and undo

| Situation | Result |
|---|---|
| Two people press the button | One set. The second is told it is already invoiced; the same key returns the first result |
| A pass, tank, price, split, customer or service changes after the preview | The writer refuses; the office reviews again |
| Work is added to a shared tank from another job after billing | This job's invoices stay; "Usage changed" may show |
| Mistake found, set unposted | Send back → fix (correction) → preview → bill again |
| Mistake found, posted, unpaid, month open | Unpost the set → send back → fix → bill again |
| Paid, month open | Admin unapplies the payment → unposts → same as above → applies the payment to the new invoice. Anything left over stays on that payer's account (S25) |
| Month closed | No route today. Needs a credit for job invoices (To-Do 5.4), which is in Taha's area |
| One member voided | The others stand and the job stays invoiced, showing "1 of 3 voided". A set with a voided member cannot be unposted; to bill again an admin voids the rest, taking payments off and reopening the month first, and the job says so |
| Job first sprayed before the start date, never billed in CRX | Never billable here; listed as "Before CRX billing". It is billed in Chem Man |

`field_billing_start_date` is one `app_settings` row, written only through a guarded admin function. It cannot change or be deleted once any `field_job_billings` row exists; the writer locks the row, so a change and the first bill cannot cross. It is empty on release, so no job can be invoiced until Mason gives the date (the preview and the $0 question do change on release).

**Before the date is set:** re-count jobs, invoices, unusual splits and unpriced products on production; list every job already sprayed or open and agree which system bills it; confirm no job that takes stock at completion is left open, and list every completed one not invoiced in CRX, because the old Create Invoice button still works on those (0 such jobs on 2026-12-22). **The first job:** checked by hand before posting (`SCENARIOS.md`, last section). This is a procedure, not a lock: any set starts unposted, and today's posting button works on it.

**Rollback:** clear the date while nothing has been billed. After that, pause by revoking `invoice_field_job`: no new sets are made, existing unposted sets can still be sent back or posted, and granting it again resumes.

## Build order (smallest first)

**Can be built without touching Taha's writers** (`transfer_job_to_invoice`, `create_invoice_from_blend_ticket`, `save_field_app_*`, posting, payments, statements, quotes to orders). All need 2.5 merged first. Run `npm run pr-readiness` on each: a file on his hold list still waits for him.

| PR | Contents | Size | Proves |
|---|---|---|---|
| 1 | Database: `field_job_billing_choices`, the calculation, the preview, the price half of 2.5's check. **Writes no invoice** | M | S1–S10, S24, S26, S30, S32, S36, S38 as SQL tests; proof 1, 7, 8, 12, 17, 18 |
| 2 | Database: `field_job_billings`, start date and its guard, `invoice_field_job`, `return_field_job_invoices`, the below-cost operation name | M | S9, S16, S22–S25, S28, S31, S37, S39 |
| 3 (built, "PR 3 as built") | Screens: preview and buttons on the job; the Unbilled tab sends tank-stock jobs here instead of to a button that errors; "Usage changed" note | M | Staging walkthrough as admin and as rep |
| 4 | No new code expected: one staging job end to end (bill, print, post, pay one payer, statement, correct, bill again) | S | The ledger journey |

After PR 4 and a production release: Mason gives the start date, and the first real job is checked by hand.

**Needs Taha** (none blocks the first bill):

| Item | Why his | When |
|---|---|---|
| Credit for a job invoice in a closed month | Credits, month-end close | Before the first month with field invoices closes |
| Landlord pays product but no application (different shares) | His other invoice writers read one share per payer | Before the first such field is sprayed; until then the office cannot save that split |
| "Do not bill this service" (S32, S33) | Saving such a service is refused today (`SERVICE_NOT_BILLED_NOT_YET`) because his hand-typed and blend writers would still charge it | Before the first custom-applicator job; the new writer already honors it (R3) |

## Parked items: verdicts

| Item | Verdict | Evidence |
|---|---|---|
| FP-2 billable acres | **Drop for billing.** Planning nicety only | Billing reads sprayed acres (`job_applied_record_fields.applied_acres`), never stored field acres |
| FP-4 job payer splits | **Mostly covered; drop the package.** Keep only "different product and application shares", as its own small PR | R5 reads the dated split directly; R6 replaces `refresh_split` and the source columns; the start date replaces the "billed in Chem Man" mark |
| FP-3 field archive | **Drop from slice 3.** Optional later | A field with a job or split history cannot be deleted today: `field_billing_split_versions` and `job_fields` block it, and the Fields screen says to mark it Inactive |
| Unbilled-service fee | **Covered for field jobs by R3.** The parked branch is not needed for them | The job already copies the flag (`jobs.application_service_bills_customer`). The refusal to save a "not billed" service still has to be lifted, with Taha's agreement (table above) |

## Machinery cut from the old contract

| Cut | Why it is not needed |
|---|---|
| Billing tank amounts by tank and segment; `field_job_product_usage`; holding a bill until a shared tank is settled | Replaced by the 2026-12-21 rule |
| One billing line per field, `field_app_billing_line_sources`, `field_app_billing_line_payers`, field-then-payer rounding | One line per product per payer, as invoices are built today |
| Invoice sections per field, "field total / your share", "Shared with" | "No changes to how invoices are built" |
| Draft refresh, split refresh, stale-draft rules, refresh log | No drafts to refresh: preview until billed; send back and bill again |
| Share override per line | Change the field's split, or pick the job's split (R6) |
| A separate posting path, posting switch, post revisions | Today's group posting is all or none; basis is kept in `field_job_billings` |
| `legacy_fixed` conversion and cutover inventory | No old records exist |
| Automatic credit-and-rebill chain | Admin corrects the normal way |
| Per-line billing engine for job work | One writer |

## Proof cases

Run as the real caller on a migrated Docker database unless marked. Expected cents come from `SCENARIOS.md`.

1. When the office previews any table scenario, then the cents and quantities match it exactly, and the invoices made match the preview.
2. When a flagged product has no pick, then billing is refused naming it; planned, actual and typed each bill that amount (S5).
3. When two sessions bill one job with different keys, then one set exists; the same key returns the same set.
4. When a pass, tank, office price, quote, split or job customer changes between preview and billing, then billing is refused and nothing is written.
5. When a split save, a job close on a shared tank and billing run together, in every order, then none deadlocks and each result is whole.
6. When a rep or an admin bills a line below today's cost with no reason, then it is refused, and the rep is not shown the cost; with a reason, then it saves and is logged once per line under their name; when a rep tries the same on any other invoice route, then it is still refused.
7. When the customer has a draft or a sent quote for the product at another price, then billing waits for a pick and lists each price; at the same price, or when the quote was declined, had expired or was written later, then nothing is asked.
8. When a payer has a share on one field only, then only that field is on their invoice.
9. When a set is unposted, including one that was posted before, then sending it back clears every link and commission, moves no stock, and the job can be billed again; when any member is posted, paid or credited, or the screen shows an older set, then it is refused.
10. When one member of three is voided, then the job still finds the other two; when all are voided one by one, then the job returns to `completed` once and can be billed again.
11. When the start date is empty, or after the first spray day, then billing is refused; when the first bill and a date change run together, then they never disagree; when a job has been billed, then the date cannot change.
12. When an applicator, driver, mixer or signed-out caller calls any new function or reads either table, then it is refused.
13. When the old transfer, Split Billing or the blend-ticket route is called on a tank-stock job, then each still refuses.
14. When a tank is corrected or a split is back-dated after billing, then the invoices do not change and "Usage changed" shows each payer's difference; when it is put back, then the note is gone. When someone tries to change a billed line, then it is refused and nothing is saved (R13); when only the date is edited, then the cents do not change.
15. When a rep with job access who is not the customer's rep makes a set, then posting follows today's rule and each commission goes to that payer's rep.
16. (Staging, browser) When the ledger journey in PR 4 runs, then each payer's PDF shows only their fields and lines; and stock, invoice totals, balances, payments, commissions and statements are right before, during and after the undo.
17. When one product is partly customer-supplied (in a different field's tank), is a customer-supplied substitute, has an unknown tank amount, changed unit, has no catalog cost, or is exactly 5% off plan, then each gives the answer in R2, R5, R7 and R9 or 2.5's contract, and never a silent $0.
18. When a job has one payer, a tie for the largest share, no share for its customer, or a payer under a cent, then every line adds up to the once-rounded amount.
19. When a correction on an invoiced job moves only the first spray day, then the invoices do not change and "Usage changed" names both days, also when no cent differs; when the day is put back, then the note is gone.

## Questions Mason answered

| Question | Answer (Mason, 2026-12-22) |
|---|---|
| The job's price differs from the spray-day price | The job screen's price. "If customer was quoted a price and it was marked presented or not", tell the office or an admin and let them choose; confirmed: billing waits for the pick (R2) |
| The job's split differs from Field Setup's split | Field Setup's split; one click to use the job's (R6) |
| Cost rose after spraying, so the price is now below cost | Admins and sales reps may bill it with a reason (R9) |

Recorded in `docs/manual/decision-log.d/2026-12-22-field-job-billing-price-split-below-cost.md`.

## Challenge

**Cold challenge, 2026-12-22:** `gpt-6.3-astra` at high effort, read-only, on this contract, `SCENARIOS.md` and the code it relies on. 96 findings (90 on the design, 6 suggestions). It recalculated all 12 money tables independently and every cent and quantity matched.

| How settled | Findings |
|---|---|
| **Fixed in the text** | Who pays for a swapped product (R5: planned by acres, actual or typed by what each tank put down); calculation reads passes and tank segments, not field totals; mixed customer and CRX supply; printed quantity against billed cents; payers under a cent; one price day per product; quote coverage; one $0 answer; missing catalog cost; unit changes; when a pick lapses and how to undo it; cost on the line; same split, different payers; send-back names its set, follows the posting rule and allows a set that was posted and unposted; stale screens and reused retry keys; "Usage changed" separate from "Invoice edited"; start-date locking and wording; pausing; before-start checks; proof cases 17 and 18 |
| **Refuted from code** | Segment acres must equal pass acres (`FIELD_PASS_SEGMENT_TOTAL`); every pass with acres needs a field and a tank at close; every field that had a split got a dated version (`20270305190000`); saving an untouched split line keeps its cents (`20270416180000`); old routes write in one transaction, so the batch guard undoes everything they wrote |
| **Belongs to 2.5** | The exact 5% rule, unknown quantities, when a planned / actual / typed pick goes stale, typed limits, carry chains |
| **Accepted** | Rounding of a few cents per line on the grower; the first-job check is a procedure, not a lock; a hand-typed duplicate is not caught yet; a split pick covers all of a field's spray days; a sold field with no split bills its owner at billing |
| **Proved when built** | Lock order against every writer, row security, privacy on the invoice and PDF, commissions, partial voids (proof cases 3–5, 8–10, 12, 15, 16) |
| **Taken to Mason** | The three questions above |

**Targeted re-check, 2026-12-22:** the same model and effort, on the changed text. 22 findings, all settled. **Fixed:** customer supply kept out of the payer weights and the cost; a customer-supplied substitute's quantity; "total applied" on the line; a changed stock unit; when a price pick lapses; unusable catalog costs; send-back and retry keys tied to the whole reviewed request; tank and pass revisions in the fingerprint; changed fields in "Usage changed"; a job billed once and then dated before the start; splits just off 100%; unknown tank amounts; a priced line of 0 cents; three over-strong sentences in `SCENARIOS.md`. **Removed by Mason's answer:** both quote-rule findings, because a quote no longer sets a price by itself. **Accepted:** a one-cent line can carry 0.0001 of extra quantity and its cost. **Procedure:** old-path jobs are listed before the date is set. Mason's answers came after the re-check, so R2 and R9 in their final form have not had a second-model read; Sol reviews them in PRs 1 and 2.
