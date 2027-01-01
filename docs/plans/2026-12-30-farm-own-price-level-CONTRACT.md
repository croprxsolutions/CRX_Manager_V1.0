# Each farm on a field job pays its own price - behavior contract

Written on the field branch and moved to `Dev` on 2027-01-01. Rewritten on its first day after Mason's second and third answers.

## Outcome

A field job is made with products and rates. When it is billed, each farm that pays is billed the price on its own Firm quote, or with none its own price level.

- Mason, 2026-12-30: "Yes, its own level", to "When one job covers several farms, should each farm pay its own price level?"
- Mason, 2026-12-30: "to make the job to spray we dont enter pricingjust product and rate, after we apply it splits to the payers adn then should auto pull in thier tier price or if we had a quote/plan for them locking inprice etc,"
- Mason, 2026-12-30: "i think we just need to make that a rule if it was marked firm quote, not just quoting to quote"

This replaces two earlier answers in `CONTRACT-field-billing.md` R2: "one price per product per job" (2026-11-24 c) and "the job screen's price" sets the bill (2026-12-22). It restores decision 31 of 2026-11-21 for every payer. It narrows KI-81's "any sent quote" (2026-11-17) to Firm sections on every field bill, and ends a tank job's wait for a pick when a quote is at another price (2026-12-22).

## Facts

- Hand-made field invoices, Split Billing and blend tickets already bill each farm its own sent quote, else its level (KI-81).
- Their quote match needs the quote section to name one of the job's fields. Every quote section in the app today names no field, so that match can never find a price. No decision says a quote must name a field.
- The database does not keep a farm's earlier price levels, only today's.
- A quote section is Firm, Maybe or Just quoting (blank): `quote_sections.confidence`. Each change is logged with its time in `quote_section_confidence_changes` since 20270407100000. A sent version (`quote_versions`) stores the section's name but not its level or id.
- A quote's status can become expired after its date. The quote match already accepted that status.

## Rules

| # | Rule |
|---|---|
| P1 | **One rule for every payer, the job customer included, on tank jobs and ordinary jobs:** the price in a **Firm** section of their own sent quote, else their own price level. |
| P2 | **The price on the job screen is an estimate and never sets a bill.** |
| P3 | **A quote sets the price** when it is that farm's own, was sent, is not deleted, was written on or before the first spray day, its prices are as sent, and the section is Firm. **As sent** is the app's rule for booked prices (Mason, 2026-10-28: "i agree dont need to resend and i want any of these prices to be able to change without even emailing, have option to overide for rep to click if they get confirmation and relayed message to grower"; built as `_assert_quote_prices_as_sent`, `20261101100000`, which every field bill already uses and this file does not change): the price in the version last sent, or its latest change that `save_quote` recorded since that send. A lower price counts straight away, without sending the quote again; a higher one only with the grower's agreement ticked and recorded. Any other difference is P8. Maybe and Just quoting never set a price, and on a quote with no Firm section they ask nothing and block nothing. A quote with a Firm section is checked against what was sent as a whole (the known limits say what that means). The level is the section's level now: the sent version does not store one, and the sent-price check also reads the section as it is now. **After the expiry date** (Mason, 2026-12-25 and 12-27) a Firm line keeps its price if it was Firm on that date, read from the log of changes, and is Firm now; a change to Maybe and back since loses nothing. One marked Firm only after it does not. **It holds until the season ends** (Mason, 2026-12-07, and the price rules of 2026-12-25): the spray day is no later than the last day of the quote's own season, or its expiry date when that is later. A quote with no season is of the season it was written in. A line whose section names no field covers all of that farm's fields; a line whose section names a field covers only that field. All Firm lines covering that farm's fields on the job must come to one price for the product, else P8. |
| P4 | **The level price is the first spray day's** (Mason, 2026-12-06), at the farm's level when it is billed. On a tank job the day is the product's price day, which closing the job stores and this file does not change (`_field_job_capture_close_prices`; R2 of `CONTRACT-field-billing.md`): **the job's first spray day for a product in the recipe, also one that first went into a later tank; for a product that is not in the recipe, the day it was first sprayed on that job**. The decision recorded on 2026-12-06 is "the price in force on the job's first spray day" and "a product first loaded later is priced on the day it was first sprayed on the job"; that a recipe product first loaded later keeps the job's day is how it was built, not his words, so Mason was asked on 2027-01-01. Until he answers, what is built stands. Its quotes are read for the same day. A blank level 2 or 3 price falls back to level 1, as everywhere. No price at all: a tank job asks its "no price" question; an ordinary job is refused, naming the farm and product. |
| P5 | **Cents.** A payer is billed what today's sharing gives them if the whole job were at their price. So a job whose own price already equalled every payer's price is billed to the cent as before. Quantities, acres and who pays never change. |
| P6 | **The office can still pick or type a price on a tank job's Billing tab before invoicing,** as today. That is deliberate and is for every payer on the job. The quotes offered there are the job customer's and those of every farm that pays for the product, each with its farm's name, also one past its expiry date that still sets a price. |
| P7 | **Below cost** is judged on each payer's own price, with today's rules for each job kind. An ordinary job is still refused, for an admin too; the refusal now names the farm, or every farm at that price, and says what to correct: the Firm quote (P3: a higher price counts with the grower's agreement ticked, without sending the quote again), or the product's cost when that is wrong. It names no other screen: a field invoice made by hand leaves the job open to be billed again, and Split Billing takes the whole job with it, also when a product was left off. A rep is still never shown a cost. |
| P8 | **Firm quotes that do not give one price** (two prices, another unit, a unit beside the price that comes to another price per stock unit, only some of the farm's fields, changed since they were sent other than as P3 allows) are never guessed. Tank job: the Billing tab names the farm and product and the office picks. Ordinary job: refused, naming the farm and product, and saying to correct the Firm quote, or to ask an admin where there is no quote and no list price. Only a farm the bill shares the product to counts: on a tank job shared by tank, one that got none of it raises no question, and only the fields that got it are looked at. **One farm without any price beside farms that have one** is asked about the same way on a tank job, by name. The Usage table's "Confirm no charge" is not offered for it, because that would be for everyone without saying so. On the Billing tab the office can still set a price or no charge for the whole job (P6), and the dialog's title says that it is for everyone. |
| P9 | **What is billed is what was shown.** The tank job's preview shows each payer's own unit price; the `state` check covers payers' levels and quotes; the totals beside the split not in use are worked out with that split's own questions, and are not shown while anything is missing from them; "Usage changed" compares each payer at the price they were billed; invoices already made never change. Records made before this file have one price per product and keep reading that way. |
| P10 | The spray rate and the service line do not change. *(Replaced by S1 to S6 below, `20270507220000`.)* |
| P11 | **A tank job no longer asks about a quote at another price.** A Firm sent quote sets the price; a draft, Maybe or Just quoting is ignored. The office can still click any listed quote on the Billing tab. |

P3 goes in the shared match, so jobs, hand-made field invoices (preview and save), Split Billing and blend tickets agree. Nothing else about those three changes.

Not in scope: new screens, new settings. One plain line on the job page is allowed where its price reads as what will be billed.

## Each farm's own spray rate

Mason, 2026-12-31, asked with this example: "yes, each farm pays its own spray rate". Oak's tank job, Oak's rate 8.00 an acre, Elm's 9.50, 40 acres of Elm's: 320.00 before, 380.00 now. Ordinary jobs already bill this way. Migration `20270507220000`, after `20270507210000`; the facts were read on that file's bodies.

| # | Rule |
|---|---|
| S1 | **On a tank job each farm pays its own rate on its own acres.** The job's line has no one rate then ("By payer"), and each payer's line has theirs. Acres and shares do not change (R4, R5), and a farm is billed what that sharing gives it if the whole job were at its rate, as in P5. So with two rates the total can be a cent from one rounding of the whole. Below cost is judged at each farm's own rate (R9). |
| S2 | **Whose rate.** The job's customer: the rate stored on the first spray day (R3), as before. Another farm: its own rate for the service and the job's season, else the service's standard rate, as an ordinary job finds them (by the job's season, or the current one when the job has none). The database stores no rate per farm on the spray day and keeps no history of them, so another farm's is read when the job is billed. Rates are per season, so this differs only when one is changed within the season. A service switched off after the spraying still bills, for every farm. |
| S3 | **A rate the office sets on the Billing tab is for everyone on the job,** as today, and as a price it types (P6). Dropping it goes back to each farm's own. |
| S4 | **A missing or $0 rate is never billed.** The Billing tab names the farm and asks for a rate. When the job customer's own is missing it asks as before. |
| S5 | **What is billed is what was shown,** as in P9. A job whose payers all have the job customer's rate is billed to the cent as before. |
| S6 | **Bills already made keep their rates.** "Usage changed" compares each farm at the rate it was billed. One that pays only since then pays its own rate, or the one rate of a bill made before this file or at a rate the office set; with no usable rate the spraying is named as not comparable. |

**Known limits.**

- A farm whose own rate is $0 on purpose is asked about too, and the way out is one rate for everyone on the job.
- When the job's customer or its service is changed after spraying, the stored rate is no longer that customer's for that service. The office then sets one rate, and it is for everyone; the Billing tab says so.
- A farm that pays all the spraying at a rate equal to the stored one is shown as "Rate on the first spray day". The amount is right.
- After the undo, "Usage changed" on a bill made at different rates compares with the customer's rate. It is meant for before anybody bills with this file; it does not refuse after that.
- When the farms' rates differ and none is below cost, the service's cost is shared between their invoices by their dollars, as before, not by their acres. The total is right, and commissions do not count the service.

**Functions.** New and private: `_field_job_payer_rates`. Written again: `_field_job_bill_basis`, `_field_job_split_bill`, `_field_job_total_reasons`, `_field_job_as_billed`. No table, grant or argument changes; `invoice_field_job` reads the answer and is not changed.

**Proof.** `scripts/smoke/prove-farm-own-spray-rate-real-schema.mjs`: the example before and after; a split field; the standard rate; one farm paying all of another's job; a rate changed after spraying, last season's, and after the preview; a farm that pays no spraying; an office rate set, clicked and dropped; no rate; below cost; the totals beside the split not in use; every column unchanged at one rate; "Usage changed" on bills made before and after; send back and bill again; and the undo.

## Known limits

- **No gallons limit.** A Firm price covers all of that product on the bill, however much was booked.
- **Two seasons' quotes can overlap.** Next season's quote written before this season ends counts from the day it was written. Sprayed after that but before the season ends, two Firm quotes at different prices make P8 ask.
- **A product with no list price on the first spray day** cannot be billed with Create Invoice, also when the list price was set later: the job's typed price no longer helps. A tank job takes a typed price on its Billing tab. An ordinary job is refused: an admin can bill it in Split Billing, with every product of the job on it, each at its price.
- **A price below cost on an ordinary job cannot be approved anywhere,** also when an admin approved it on the Firm quote. Completing the job already locked its prices before this file, so there was no way to correct one there either. A tank job's Make invoices and a blend ticket do take a reason.
- **One changed line holds the whole quote.** The sent-price check covers every line of a quote. A line added or repriced in a Maybe section and not sent again stops that quote's Firm prices too, until it is sent again.
- **A line taken off a quote after it was sent** still stops the bill for that product, as before (KI-81), when the quote has a Firm section, or had one that was taken off. That holds for a line that was in a Maybe or Just quoting section of the same quote too: a sent version stores neither a section's id nor its level, and its name can be changed or used twice, so the lines cannot be told apart safely. Sending the quote again settles it. It ends with the time the Firm section sets a price, and for one that was taken off with the quote's expiry date, or with none the last day of its season.
- **Until the office chooses a quantity,** an off-plan product on a tank job is shared by acres, so a farm that got none of it can still raise a price question. It goes when the quantity used is chosen. Billed at the plan, the product is shared by acres and that farm does pay.
- **A quote of $0** marked Firm asks on a tank job, as if there were no price. The price the office then gives is for every payer, so a tank job where one farm was quoted $0 and another pays cannot be billed both ways in one set.
- **The preview of a field invoice made by hand** can show a quote price that Save then refuses: the quote changed since it was sent, is in another unit, or is for only some of the fields.
- **"Usage changed" after a change of price level:** a farm whose share of a product came to no cent has no billed price for it to compare with, so its later level can show it as a change. The invoices do not change.
- **A blend ticket of a job made from a Firm quote** bills the price of the section the job was made from, without asking about another Firm quote of the same farm or another Firm section of the same quote, before the expiry date and after it. That is the booked price (Mason, 2026-11-21, decision 31: "the grower who owns the booked quote pays the booked price"), and it was so before this file. It is refused when that quote is for a field the ticket does not bill.
- **Create Invoice holds the payers' quotes, then reads the prices, and only then holds the products.** A stock unit changed in that moment is not noticed.
- **A product whose stock unit was changed between the spray day and Create Invoice** is billed the spray day's list price per the new unit, because the price log stores no unit. The app refuses a unit change once a product has any stock, order or hold, so only a product with no history can get there. A tank job asks.
- **"Save all prices" no longer shows,** because the job screen's price sets no bill, so there is none to save.
- **A share worth less than half a cent** at the farm's own price has no line on a tank job, and that share of the quantity is on no invoice.
- **A farm with a share too small to come to a cent at another farm's price** but not at its own has a line of its own on a tank job, while the other farm is billed the same cents as without it. The quantity is counted once: it comes off the biggest share.
- **A level 2 or 3 price stored as $0** is not blank, so it does not fall back to level 1: a field invoice made by hand reads it the same way. It is never billed by itself: a tank job asks, and an ordinary job is refused below cost.
- **A product with no list price still needs an estimate on the job screen,** also when a Firm quote will price it: saving a job refuses a product line with no price, as before.
- **A quote being saved while its job is completed with automatic drafting** can clash, because completing holds the job first. One of the two is refused whole and can be done again; an invoice not drafted is made with Create Invoice.
- **Two questions about one product's price on a tank job** (one farm's quotes give two prices, another farm has none) are asked one after the other.
- **The 50-cent rounding check of an ordinary job** is made at each price, not on the two together.

## Paths

- **Tank job:** `_field_job_prices`, `_field_job_price_options`, `_field_job_usage_lines`, `_field_job_bill_basis`, `_field_job_split_bill`, `_field_job_total_reasons`, `_field_job_billing_answer`, `_field_job_as_billed`, and three new private ones: `_field_job_line_weights` (the sharing rule, moved out of `_field_job_split_bill` unchanged, so the bill and the price questions use the same one), `_field_job_share_basis` and `_field_job_product_payers`; `invoice_field_job` reads the answer and is not changed.
- **Ordinary job:** `_transfer_job_to_invoice_intent_impl_20260908`, its several-owner and one-payer branches, and `_job_transfer_line_price_20270207`.
- **Shared quote match:** `_field_app_quote_eligible`, `_field_app_sent_quote_price_cents`, `_preview_field_app_invoice_split_impl_20260908`, `create_invoice_from_blend_ticket`, and two new private checks they share, `_quote_section_sets_price` and `_sent_quote_sets_price`.
- **Screen:** the job page's bill preview, only where it assumes one price per product.

One new migration (`20270507210000`), a reverse file, no new table. Re-created functions start from their newest body and pin its hash.

## Proof cases

Run as the real caller on a real migrated database, with amounts worked out by hand from these rules.

1. Two payers, levels 1 and 3: each line at its own level. Both job kinds.
2. Three payers, two on one level, odd cents: quantities add up, and same-level payers match today's cents.
3. A job whose price already equals every payer's price: every invoice row equals the row made before this file. Both job kinds.
4. A different price on the job screen, or none, changes no invoice. A price typed on a tank job's Billing tab is for everyone.
5. List price changed between making the job and spraying it: the first spray day's price.
6. A payer with an eligible sent quote, the job customer too; with a draft, a declined one, one written later, or one that was not Firm by its expiry date (ignored); with two at different prices (P8).
7. Every field billed to one farm that is not the job customer.
8. A payer's price below cost, as admin and as rep, both job kinds.
9. One field split between two farms on different levels.
10. A payer's level changes between preview and Make invoices: refused as changed. After billing: the invoice and "Usage changed" do not move.
11. A billing record made before this file still reads the same.
12. Send back, then bill again.
13. Invoice total, share row, cost and commission profit agree on every invoice made.
14. The reverse file puts back every function exactly.
15. A sent quote that names no field prices the farm's line on a tank job, an ordinary job, a hand-made invoice (preview and save), a split bill and a blend ticket.
16. A no-field quote belonging to another farm never prices this farm.
17. A no-field line and a field line at different prices for one product: P8.
18. A quote for a field that is not on the job is ignored.
19. No Firm quote and no list price: asked on a tank job, refused by name on an ordinary one.
20. The same sent quote as Firm (its price), Maybe (level) and Just quoting (level), on a tank job, an ordinary job, a hand-made invoice (preview and save), a split bill, a blend ticket, and a blend ticket of a job made from the quote.
21. Firm in a draft that was never sent: level.
22. Firm by the expiry date and sprayed after it: the quote's price. Firm only after it: level. Firm by it, changed to Maybe and back since: the quote's price. On the same paths.
23. A Firm price ends with its season: sprayed on its last day, the quote's price; the day after, the farm's level, without a question or a refusal, also when that quote was changed or a line taken off since. Last season's at 40.00 and this one's at 44.00: 44.00, not asked. An expiry date chosen after the season's end holds to that date. A next-season quote written early prices next season's spraying. A quote with no season. On a tank job, an ordinary job, and the reader of a hand-made invoice; last season's quote also on every other field bill.
24. What both refusals of an ordinary job say to do works, for an admin and a rep: a Firm quote below cost raised with the grower's agreement, one of two Firm quotes corrected, and a wrong product cost corrected. Create Invoice then bills the job.
25. Two farms and two tanks, each product on one farm only: the other farm's two Firm prices, or its having no price, ask nothing, and the farm that got it is billed in full. A quote for the one field that got it is its price.
26. The totals beside the split not in use: complete when only this split has a question; not shown when that split has one, or a quantity is not chosen.
27. The Billing tab's choices name each quote's farm, leave out a farm that pays only under the other split, and include a Firm quote past its expiry date.

28. A tank job sprayed on two days, with the list price raised between them: a recipe product first put in the second day's tank is billed at the job's first spray day, one that is not in the recipe at the second day. A quote written between the two days counts for the second only.
29. A Firm price lowered on the quote after it was sent, or raised with the grower's agreement recorded, is the price without sending again. One changed without that record is asked about.
30. One farm quoted and the other without any price: asked by name on a tank job, and Usage does not offer "no charge" for everyone.
31. A $0 the office gave for another amount is a question under both splits, so the other split shows no total.

Each of 1, 6, 7 and 15 is first shown to fail on the version before.

## Challenge

Mason's instruction for this work (2026-12-30) is one Astra check at the end of the batch, a second only if the first finds something serious. The check is run on this contract and the code together. First check, 2026-12-31: 15 findings. Fixed: a farm that got none of a product (1), the other split's total (2), Firm on the expiry date (3), whose quote is offered (10, 15), the farm's name in the below-cost refusal (12). Checked and left: the ordinary job's spray day, which is the one its invoice prints (4), and a product first used on a later day (5, Mason 2026-12-06). Reworded: 8 and proof case 6. In the known limits: 6, 7, 9, 11, 13, 14. Second and last check, 2026-12-31, on the fixes: 10 findings, none billing or blocking a normal job wrongly, so no code change. Checked and dropped: the ordinary job's spray day again (one record per job), a product decided not to be billed (it never asks), and a line moved out of its Firm section (P3: the level is the section's level now). Noted, not built: a lapsed "free" answer in the other split's total, two cases of which expired quotes the choices list, one unreadable sent quote holding up a farm's other products, a blank saved unit, and two cases of a line too small to bill.

**Move to `Dev`, 2027-01-01.** `Dev` had two later fixes in bodies this file writes again, and they are kept: a payer's fields are only those their lines come from, and a quote whose two units disagree is not offered as a price. The same quote is now also never billed by itself on any field bill (P8): a job asks, and a field invoice made by hand, Split Billing and a blend ticket refuse. The review there also found that a line taken off a renamed section was billed at the level without a question; it asks now.

**Each farm's own spray rate, Astra, 2027-01-01:** 12 findings on the rules and the code together. Fixed: three sentences on the screen (a reopened dialog that said the price was the same, a comparison without a rate, and how to set a rate of $0), the proof of a rate the office set, and a screen test. Written into S1, S2 or the limits: the cent between two rates, a service switched off, the label at an equal rate, and the undo. Checked and left: a rate for everyone may be set while one farm's own changes, because it replaces them all and Make invoices checks the bill again; when the job's customer has no rate that is asked first, and the other farm is named next (S4); the proof's arithmetic, whose numbers are fixed and exact.

**Sol round 1, 2027-01-01.** 2 HIGH, 8 MED, 2 LOW. Both HIGHs were rules of the app that this contract did not state, and its words read the other way: a price change recorded since the send (P3) and the price day of a recipe product first sprayed later (P4). Both are written out now and have proof cases (28, 29); the code follows them and did not change there. Fixed: a section renamed more than once, Create Invoice holding the quotes before the job as a blend ticket does, one farm without a price (30), an expired quote's price for another field among the choices, a lapsed $0 under the other split (31), what the price dialog says when the payers' prices differ, and the migration record. In the known limits: a share too small to come to a cent at another farm's price, the preview of an invoice made by hand, and "Usage changed" for a product too small to bill.

**Sol round 2, 2027-01-01.** 3 HIGH, 8 MED. Fixed: a Firm section renamed and then taken off (1); both refusals of an ordinary job now name Split Billing with the job as its source job, because a field invoice made by hand leaves the job open to be billed again (3); and a typed price that no longer holds no longer hides the other split's total. Not changed: a blend ticket bills the section its job was made from (2), which is the booked price by decision 31 and has a proof case now. In the known limits: the share too small to come to a cent, "Usage changed" for one, a level price of $0, the estimate a job needs to be saved, a quote saved while its job is completed, and the preview of an invoice made by hand. The undo's effect on "Usage changed" is in the migration's record.

**Sol round 3, 2027-01-01.** 3 HIGH, 7 MED, 1 LOW. All three HIGHs came from one sentence added after round 2, which sent people to Split Billing: it can close a job with a product left off, its price box is for every farm, and it prices the other products by its own days. That sentence is gone; a refusal says what to correct (P7, P8). How Split Billing itself does those things is older than this work and is on Mason's private findings list. Matching a removed quote line by its section's name had drawn a finding in three rounds, so it is gone too: any line taken off a quote that has a Firm section stops the bill for that product, as before this work. Also fixed: a very small share counted in two quantities, and the job screen's price box says it is an estimate. In the known limits: two price questions asked one after the other, the preview of an invoice made by hand, "Usage changed" for a share of no cent, and a quote saved while its job is completed.
