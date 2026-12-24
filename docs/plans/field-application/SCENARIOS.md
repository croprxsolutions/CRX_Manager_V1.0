# Field application: exact-cents test scenarios

The money and stock rules in `SPEC.md` and `CONTRACT-field-billing.md` are pinned here as cases. **Expected results come from the business rules, not from code.** A build PR that touches billing, stock or posting turns the scenarios it covers into real tests (SQL tests against a migrated database, as the real caller, for anything the database decides) and records expected vs observed in the PR. All names, prices and acres are made up. Scenarios marked **[workflow]** have no generated numbers; their expected results are written out by hand. The money rule changed on 2026-12-21 (Mason): bill the job's rate × the acres sprayed, not the tank.

Every money table is produced by `scenarios-calc.py` in this folder (exact fractions, no floating point). `python -I scenarios-calc.py --check` fails if a table here differs from the calculator; run it after any edit.

## Rules the numbers follow

1. **Bill = the job's rate × the acres actually sprayed** (Mason, 2026-12-21). If the tanks used more than 5% above or below that, or a product was not in the recipe, the office picks planned, actual or a typed amount for that product. Exactly 5% passes. Service is the sprayed acres, only when the job's application service bills the customer. A Customer-supplied product bills $0; any other vendor is only a label [2026-11-29 #2738].
2. **Each product is priced once per job:** exact quantity × price, rounded half up to a whole cent once. Service the same way.
3. **That one amount is shared across the payers by acres.** Every sprayed pass counts its acres × the payer's share of that field on that spray day. Products use the field's product shares, service its application shares. When the office bills a product as actual or typed, what each pass's tank put on the field counts instead of the acres, so a product swapped mid-job is paid by the fields that got it. Only CRX's own supply counts. If any of those amounts is unknown, acres are used.
4. **The job's grower (P1 here) takes the rounding.** Every other payer is rounded down and the grower takes the rest. If the grower has no share of a line, the largest share takes the rest (ties: lowest customer id). Quantities are shared the same way at 4 decimals. All payers' cents add up to the line exactly. On a priced product, no cents means no line; a payer who owes a cent shows at least 0.0001.
5. **Shares are micro-percent** (100,000,000 = 100%), so thirds are 33,333,334 / 33,333,333 / 33,333,333, grower first.
6. No flat fees, no fuel charge, no tax.

**What this means in practice (tell customers if asked):** the grower can pay up to one cent per other payer more than their exact share on each line. When a product bills as planned, correcting one field's acres changes that field's payers, and at most a cent of rounding for anyone else. When it bills as a typed amount, the amount stays and a correction re-shares it between all payers. When it bills as actual, both the amount and the shares follow the tanks. The preview always shows every payer.

**Made-up prices:** product X 41.37 per gal; product Y 23.19 per gal; service 8.75 per acre. Table totals are cents; each payer's cell is their cents and quantity.

**The standard job:** fields A (P1 100%), B (P1 / P2 50/50), C (P1 / P2 / P3 thirds), same product and application shares unless a scenario says otherwise. P1 is the job's grower. Planned 51 / 110 / 71 acres; sprayed 49 / 110 / 69. Recipe: X 32 fl oz/acre (0.25 gal), carrier 15 finished gal/acre. Rig 1. Load L1: 58 gal of X in 3,480 finished gallons, sprayed all three fields, ran dry (used 58 gal).

## Money scenarios

**S1 Golden case.** Planned at the rate: 0.25 × 228 sprayed acres = 57 gal. The tank used 58, 1.75% over, so there is no flag and the job bills **57**. Stock still drops by 58. Three unposted invoices: P1 (fields A, B, C), P2 (B, C), P3 (C).

<!-- calc:S1 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 57 gal | 235809 | 131351 (31.7502 gal) | 80671 (19.4999 gal) | 23787 (5.7499 gal) |
| Service | 228 ac | 199500 | 111127 (127.0002 ac) | 68249 (77.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **435309** | **242478** | **148920** | **43911** |

**S2 Part-acre spray.** Field C sprayed 68.7 acres. X is 0.25 × 227.7 = 56.925 gal; service is 227.7 × 8.75 = 1,992.375, rounded once to 199,238 cents.

<!-- calc:S2 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 56.925 gal | 235499 | 131247 (31.7252 gal) | 80568 (19.4749 gal) | 23684 (5.7249 gal) |
| Service | 227.7 ac | 199238 | 111039 (126.9002 ac) | 68162 (77.8999 ac) | 20037 (22.8999 ac) |
| **Total** | | **434737** | **242286** | **148730** | **43721** |

**S3 Different product and application shares.** Application shares: B is P1 100%; C is P1 / P2 50/50, P3 0%. Product shares as standard. P3 gets an invoice for product only. (Field Setup cannot save this until the "different shares" PR; the calculation is proved from the start.)

<!-- calc:S3 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 57 gal | 235809 | 131351 (31.7502 gal) | 80671 (19.4999 gal) | 23787 (5.7499 gal) |
| Service | 228 ac | 199500 | 169313 (193.5 ac) | 30187 (34.5 ac) | - |
| **Total** | | **435309** | **300664** | **110858** | **23787** |

**S4 Mix changed between loads.** L1 (X) sprayed A. The mixer changed load L2 to Y at 24 fl oz/acre; L2 sprayed B and C. Used: 12.25 gal X, 33.5625 gal Y. X is flagged (57 planned, 12.25 used) and Y is flagged (not in the recipe). The office picks **actual** for both. X is paid only by the payers of field A, the only field that got it. (Picking planned for X would bill 57 gal to all three payers exactly as in S1, on top of Y; the preview shows that before anything is saved.)

<!-- calc:S4 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 12.25 gal | 50678 | 50678 (12.25 gal) | - | - |
| Y | 33.5625 gal | 77831 | 33916 (14.6252 gal) | 33915 (14.6249 gal) | 10000 (4.3124 gal) |
| Service | 228 ac | 199500 | 111127 (127.0002 ac) | 68249 (77.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **328009** | **195721** | **102164** | **30124** |

**S4b One field sprayed from two loads.** As S4, but L1 also sprayed the first 40 acres of B and L2 the other 70, the same day. Used: 22.25 gal X, 26.0625 gal Y; the office picks actual for both. Service bills B's 110 acres once, not once per load.

<!-- calc:S4b -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 22.25 gal | 92048 | 71364 (17.25 gal) | 20684 (5 gal) | - |
| Y | 26.0625 gal | 60439 | 25220 (10.8752 gal) | 25219 (10.8749 gal) | 10000 (4.3124 gal) |
| Service | 228 ac | 199500 | 111127 (127.0002 ac) | 68249 (77.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **351987** | **207711** | **114152** | **30124** |

**S5 Tank more than 5% over plan.** As S1, but 62 gal went in and was used: 8.77% over. Billing waits until the office picks. **Planned** gives S1 exactly. **Typed** 60 bills 60 gal = 248,220 cents of X. **Actual** bills 62:

<!-- calc:S5 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 62 gal | 256494 | 142873 (34.5352 gal) | 87747 (21.2105 gal) | 25874 (6.2543 gal) |
| Service | 228 ac | 199500 | 111127 (127.0002 ac) | 68249 (77.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **455994** | **254000** | **155996** | **45998** |

**S6 The job's own split.** The job screen's saved split for field B is P1 100%, while Field Setup says 50/50. The preview shows the difference. If the office picks "Use the job's split", field B moves to P1 on both lines and the job total is the same:

<!-- calc:S6 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 57 gal | 235809 | 188235 (45.5002 gal) | 23787 (5.7499 gal) | 23787 (5.7499 gal) |
| Service | 228 ac | 199500 | 159252 (182.0002 ac) | 20124 (22.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **435309** | **347487** | **43911** | **43911** |

**S7 Split changed mid-job.** Field B's split changes from 50/50 to P1 100% starting Wednesday. B was sprayed 60 acres Tuesday and 50 Thursday. Each day uses its own split. The job total is the same as S1.

<!-- calc:S7 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 57 gal | 235809 | 157207 (38.0002 gal) | 54815 (13.2499 gal) | 23787 (5.7499 gal) |
| Service | 228 ac | 199500 | 133002 (152.0002 ac) | 46374 (52.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **435309** | **290209** | **101189** | **43911** |

**S8 Prices [workflow].** The job's first spray day is Tuesday. X and Y are in the recipe at the job screen's prices, and Y's list price rises Wednesday. Then both bill the job screen's price on every field and for every payer. A substitute first sprayed Thursday is not on the job, so it bills Thursday's list price; so does a recipe product left blank or $0 on the job, at Tuesday's. The service rate is the grower's season rate, else the service's default, as of Tuesday. A product with no price anywhere needs an office price. Quotes: S36.

**S9 Zero-share payer.** Field C's product and application shares are P1 / P2 50/50, P3 0%. P3 has no share anywhere else, so P3 gets no invoice.

<!-- calc:S9 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 57 gal | 235809 | 143244 (34.625 gal) | 92565 (22.375 gal) | - |
| Service | 228 ac | 199500 | 121188 (138.5 ac) | 78312 (89.5 ac) | - |
| **Total** | | **435309** | **264432** | **170877** | **0** |

**S10 Vendor label and customer-supplied [workflow].** Product Z's job line names vendor V. Z is a normal CRX sale: ordinary price, CRX stock, 5% check, by the same rules as X. If the line instead names vendor Customer, it shows at $0 and takes no CRX stock [2026-11-29 #2738]. A payer whose every line is $0 gets no invoice.

**S30 The extra cent [workflow].** 1 gal of X priced at 10.01, sprayed over two equal fields with one payer, bills exactly 10.01. Over one 50/50 field it bills the grower 5.01 and the other payer 5.00. It never bills 10.02. Pinned in `scenarios-calc.py`.

**S36 The customer was quoted a different price [workflow].** The job screen shows X at 40.00. The grower has a quote with X at 41.37, written before the first spray day and not expired by it; it does not matter whether it was marked sent. Then billing waits, the preview lists "Job 40.00", "Quote, not sent, 41.37" and the spray-day list price, and the office or an admin clicks one or types another [2026-12-22]. Picking the job's price bills 57 × 40.00 = 2,280.00 for the whole job; who picked it and when is kept. If the quote also says 40.00, or there is no quote, nothing is asked and X bills 40.00. A quote that was declined, cancelled, expired before that day or written after it is ignored.

**S37 Cost went up [workflow].** X bills at 41.37. By billing day CRX's cost is 42.10. Then whoever bills it, an admin or a sales rep, must type a reason; it is logged and the invoices are made at 41.37 [2026-12-22]. The rep is told the price is below cost, not what the cost is; a job screen price has to be saved as this job's price (one click) before the rep is told. A marked no-cost item (water) needs no reason.

**S38 Quote changes under the preview [workflow].** The office previews S36 and picks a price; the quote's price is changed; the office presses the button. Then nothing is made and the screen says something changed. The next preview shows the new quote price beside the pick, which stands until changed.

## Stock and batch scenarios [workflow]

**S11 Batch confirmation takes stock once.** The mixer confirms L1 (58 gal X) for a job on the batch stock path. Then X on hand drops by exactly 58 gal in one ledger row linked to L1's first revision. A double tap, a retry after a timeout, or the same confirm sent twice with the same key returns L1 and moves no more stock. The same load id sent with different amounts is refused. (A "possible duplicate load" flag for a second tablet confirming the same physical tank under a new id is spring.)

**S12 Stock short.** X shows 40 gal on hand. Then L1 still confirms, X goes to −18, the ledger row has `requires_review`, and the office sees it. When the delivery is received later, on-hand returns positive through the normal receiving path; the flag stays in the history.

**S13 Mixer substitution.** The mixer removes X from L2 and adds Y. Then L2 takes Y from stock, not X; the job's original recipe is unchanged; the next load's proposal starts from L2's mix (the latest mix for that job), not the original recipe; the job is flagged for review; a substitute with no agreed price is flagged for pricing.

**S14 Load corrected after confirming.** After L1 is confirmed (58 gal), adding product to it is refused: a top-up is a new load (Mason 2026-12-06). A typo fix (58 should have been 55) is a correction: a new revision with full contents 55, one reversing row returning 3 gal, naming the first revision as the one it corrects; the spray record reads the corrected amounts. The used amount reads the load's latest contents: 55 is 3.51% under the 57 planned, so there is no flag and the job bills 57.

**S15 Carried-in leftover.** Rig 1 finishes job 1 on L1 (58 gal X in 3,480 finished gallons) with 200 finished gallons left and logs "200 carried". The next load confirmed on rig 1 (L3, job 2) records 200 gal carried in from L1 (L1 is rig 1's last confirmed load, read under the rig's lock), with L1's composition shown on the confirm screen beside the recipe (no computed fresh amount: Question 10 of `CONTRACT-review-checks.md`, Mason 2026-12-08); no stock moves for it; L1 counts the 200 gal as carried, not used. If a second load on rig 1 is confirmed before L3, only the first to confirm takes the carry; the other gets 0 carried in and a flag. Leftover nobody can use goes to a tote and is handled outside CRX. (Tracking each carry as a claim and flagging a carried mix that differs from job 2's recipe or customer is spring.)

**S16 Shared load.** L4 sprays the last field of job 1 and the first field of job 2. Its used amount is split between the jobs by acres, for the 5% check only. Job 1 can be billed as soon as it is closed, even while job 2 is still open; the preview notes "shared tank still in use". If job 2 later logs more acres from L4, job 1's invoices do not change; job 1 shows "Usage changed" only if a quantity it billed would now differ (it billed "actual").

**S17 Planned, mixed and used view.** S1 shows planned 57, mixed 58, used 58, billed 57. S15's job 1 shows mixed 58, carried out 200 finished gallons (as product: 200 ÷ 3,480 of 58 gal X = 3.3333 gal), used 54.6667: 4.09% under the 57 planned, so no flag and it bills 57. The 3.3333 gal shows as carried in on job 2.

**S18 Jobs already running when batches switch on.** Job J1 was created before the switch, so its stock path is `at_completion`. Then confirming a load for J1 is refused ("this job takes stock at completion; finish it the old way"); completing J1 deducts exactly as today. A job created after the switch, by any route (job screen, quote, booking), takes the `batch` path; closing it takes no stock and releases its hold once. A job's stock path is set when the job is created and never changes; turning the switch off later leaves existing batch jobs working. A job on the `at_completion` path is finished and billed in Chem Man, never in CRX.

**S19 Blend ticket and batch, either order.** For a batch-path job, a blend ticket recorded before or after a load takes no stock. For an old-path job, KI-187 stays open until its own fix (production has no blend tickets).

**S35 Job with no mixer-tablet load [workflow].** A Terragator job with a dry product. Whoever loaded it (or the office) enters the load on the same load screen: product amounts, no water, leftover "none". Then stock leaves at that load, acres are logged as usual, the leftover check passes, and the job bills like any other.

## Lifecycle and correction scenarios [workflow]

**S20 Leftover acres closed.** Field C planned 71, sprayed 69. The office closes the last 2 acres. Then C bills 69 and the job can move to invoices. "Missing", "recorded 0 acres" and "closed" are different states; nothing ever falls back to planned acres.

**S21 Cancel.** A job with no acres logged and no confirmed load can be cancelled. A job with acres cannot (the office closes remaining acres instead). A job with a confirmed load but no acres (rained out after mixing) is not cancelled: the office ends it with nothing billed, the stock movement stays, the load's leftover can still be recorded as carried or to a tote; a note is optional (M4).

**S22 All-or-nothing.** Making S1's three invoices fails on P2 (for example a test hook refuses it). Then none are made, and the job is still ready to bill. Posting the set works the same way, as today: one refused, none posted, and the office sees which one and why.

**S23 Two people.** Two office users have S1's preview open; one changes the price of X. Then the other's "Make invoices" is refused with "something changed; review it again". If both press the button on the same preview, one set is made and the second is told the job is already invoiced.

**S24 Correct before money is applied.** S1 is posted; nothing is paid; the month is open. Field B should have been 100 acres, not 110. An admin unposts the set, sends it back to the job, corrects the acres and closes the other 10. The rate now gives 54.5 gal over 218 acres; the tank used 58, 6.42% over, so X is flagged. The office picks planned and bills again. P3's invoice comes out the same (P3 is only on field C). Picking actual instead would bill 58 gal = 239,946 cents of X.

<!-- calc:S24 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 54.5 gal | 225467 | 126180 (30.5002 gal) | 75500 (18.2499 gal) | 23787 (5.7499 gal) |
| Service | 218 ac | 190750 | 106752 (122.0002 ac) | 63874 (72.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **416217** | **232932** | **139374** | **43911** |

**S25 Correct after a payment.** As S24, but P2 paid 100,000 of their 148,920. Then the set cannot be unposted. An admin unapplies the payment on the normal payment screen (it stays on P2's account), unposts, sends back, corrects and bills again. P2's new invoice is 139,374; the 100,000 is applied to it, leaving 39,374. If the new invoice were smaller than the payment, the rest would stay on P2's account. If the month is closed there is no route today: that needs the job-invoice credit (contract, "Needs Taha").

**S26 Spray record corrected after billing.** An admin corrects field A from 49 to 110 acres on a billed job. No invoice changes. The job shows "Usage changed" with the difference per payer, worked out the way it was billed (planned), and says X is now 19.7% under plan (72.25 planned, 58 used). Only P1 differs from S1 (+116,464 cents), because A is P1's field. To bill it, the office sends the set back and picks for X; with planned:

<!-- calc:S26 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 72.25 gal | 298898 | 194440 (47.0002 gal) | 80671 (19.4999 gal) | 23787 (5.7499 gal) |
| Service | 289 ac | 252875 | 164502 (188.0002 ac) | 68249 (77.9999 ac) | 20124 (22.9999 ac) |
| **Total** | | **551773** | **358942** | **148920** | **43911** |

**S27 Duplicate entry.** The applicator logged field A, 49 acres, Tuesday on the phone; the office then types the paper ticket for the same job, field and day. Then CRX warns "possible duplicate"; the office removes it or keeps it (a real second pass; a note is optional); acres are never doubled silently. A kept second pass bills its own service acres (M8). A retry of the same save never creates a second entry.

**S28 Invoice date backfill.** The office changes an unposted invoice's date to November 22 and posts on December 5, as today. The invoice is dated November 22 and its due date follows that payer's terms; if November is closed, or the date is in the future, it is refused.

**S29 The same work twice.** Billing the same job a second time is refused while any of its invoices is live. A hand-typed invoice for the same field, day and product is not caught by this version (follow-up).

**S31 Billing start date.** Mason gives one date once the whole field app is live (`app_settings` `field_billing_start_date`). With no date, nothing can be billed. A job first sprayed before the date is never billed in CRX (it is billed in Chem Man); on or after it can. A job CRX already billed once stays in CRX even if its first day is corrected. Once a job has been billed the date cannot change. Jobs that take stock at completion are finished and billed in Chem Man.

**S32 Custom applicator.** The standard job with X and Y (Y at 24 fl oz/acre = 42.75 gal planned; L1 also held 43.5 gal of Y, 1.75% over, so no flag), but its application service is a custom applicator, an outside company that bills the grower for the application itself. Then the invoices carry the products only, no service line; acres are still logged per field and day, and the job shows on that service's season acres report (S34). (Saving such a service is refused today; see the contract, "Needs Taha".)

<!-- calc:S32 -->
| Line | Quantity | Total (cents) | P1 | P2 | P3 |
|---|---|---|---|---|---|
| X | 57 gal | 235809 | 131351 (31.7502 gal) | 80671 (19.4999 gal) | 23787 (5.7499 gal) |
| Y | 42.75 gal | 99137 | 55222 (23.8127 gal) | 33915 (14.6249 gal) | 10000 (4.3124 gal) |
| **Total** | | **334946** | **186573** | **114586** | **33787** |

**S33 Work on the owner's own farm [workflow].** A side-dress bar job for the owner's farm company (a normal customer). Its application service is "not billed". Product from CRX stock and product labeled with any non-Customer vendor bill and draw CRX stock like ordinary CRX sales. Only a Customer-vendor line bills $0 and takes no CRX stock. If every line is $0, no invoice is made (S9); the job still closes and its acres and products appear on the season acres and blend reports.

**S34 Season acres and blend reports [workflow].** *Season acres:* the office picks a season (`jobs.season`) and an application service (or all); the report lists every work entry: date, grower, field, acres, products in the tank, and "billed by CRX" yes/no (from the service's flag on the job; whether an invoice exists is proved in slice 3); totals per service and per grower; printable and CSV. Office roles only; no cost column. Cancelled jobs and closed (unsprayed) acres are left out. Example row: `2027-04-12 · Grower 1 · Field A · 49.00 ac · X 12.4649 gal · Custom applicator V · billed: no`. It is the report the office sends a custom applicator; paying the applicator stays a normal vendor bill. *Blend report:* season and date range; one row per load, product and source: date, rig, the job(s) and grower(s) on the load (a shared load lists them in one row, its amount not repeated), product, amount, sourced from (CRX stock or the vendor). Each load also lists its linked work, so a load with no work stands out. Example row: `2027-04-12 · Rig 1 · J-1001 · Grower 1 · Z · 10 gal · sourced from vendor V`. (Not the blend-ticket screen.)

**S39 Send an unposted set back.** S1's three invoices are unposted and the office spots a mistake. One button cancels all three with a reason; pending commissions are cancelled, the spray records are unlinked, no stock moves and the job is ready to bill again. If any of the three is posted now, or has a payment or credit on it, it is refused. The old numbers are not reused.

## First real multi-payer job: hand-check list (D12)

**Before posting,** the office and Mason compare, for each payer of the first real job: every line's quantity, price and cents against the job's rate, sprayed acres and splits (rules 1–4); all payers' totals against the job total; the PDF (only their fields and lines, customer note, no internal note, no cost). Then, with Mason's yes, the set is posted. **After posting:** each payer's statement and aging. Any difference stops further field billing (clear nothing; just make no more invoices) until it is fixed.
