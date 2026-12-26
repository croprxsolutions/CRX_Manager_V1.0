## 2026-12-23 — Older decisions kept from documents removed in the cleanup

**Decision (recorded, not new):** each rule below was already settled on the date shown. It was written only in a plan or audit that the 2026-12-23 cleanup removes, so it is copied here. The removed files and how to restore them are in `docs/audits/2026-12-23-removed-finished-docs.md`.
**Why:** a finished plan can go, but the rule it settled still binds.
**What this forbids/implies:** nothing here changes a rule. If a line disagrees with a later decision or with the live database, the later one wins.

### Prices, cost and quotes

- Never create dated supplier or price history without the original source document. (Pricing audit, 2026-08-04)
- A margin over 0% and under 1% is not refused. The screen warns "did you mean 35 for 35%?" and asks for a tick. (Mason, 2026-11-25)
- A price within 2% of cost needs a tick, one per product. The tick is a screen check only and is not saved as a record. There is no tick-all button. (Mason, 2026-11-25 and #2599)
- The price sheet exports as margin-driven only when today's margins give exactly today's prices. (Mason, 2026-11-25)
- The creator or an admin edits a draft quote, not the named salesperson. Schedule Job stays outside the draft lock. (Mason, 2026-11-14: "Keep creator/admin editing and leave Schedule Job unchanged.") A later decision sets who may schedule: an admin or the booking's saved rep. (Mason, 2026-12-14, #3886)

### Payments, invoices and rebates

- A payment dated back into last season but entered after October 1 still puts its prepay in the new season. (Mason, 2026-10-29)
- To undo `20261029160200`, write a new forward migration. Never restore the old function as it was: it must keep reading the `_date_intent_version` marker and the older unmarked receipts, or valid retries are refused.
- Payment terms: Net 30 is the default, with Net 15, due on receipt or a custom date allowed. Due dates are never backfilled onto invoices already posted. (July 2026 decision packets)
- Every customer billed on a split order qualifies for a linked rebate claim, and admins follow the same rule as sales reps. (Mason, 2026-11-26)
- A new rebate claim on a deleted order is refused. A receipt already committed still replays. (Mason, 2026-12-03)
- Keep the two credit-notice database functions installed even if the screen is rolled back, so older open screens can still save. (#2810)

### Products, stock and deliveries

- A product with any order, delivery, purchase, return, receipt, hold or stock movement keeps its stock unit. To stock it in another unit, make a new product. (2026-11-17)
- Do not clear label values automatically after an EPA number change. This reverses the 2026-12-04 choice to clear them. (Mason, 2026-12-22, #2952)
- The "Look up all" button skips EPA numbers that already have a lookup pending. Replacing a pending lookup is a separate, deliberate action, allowed after 30 minutes. (2026-12-13)
- Keep all five planned structures from decision packet 5: the ingredient map, crop programs, per-acre tier prices, the empty tables and the delivery remainders function. (2026-07-16)
- Voiding a delivery is refused when it would put a turned-off product back on an open order. Reversing a purchase order receipt may reopen an order that holds a turned-off product, so stock can be corrected. Drawing down a booking refuses a turned-off product; templates and rollover skip the line instead since 2026-12-07.
- Receipts already tried on a manual delivery must be resent with exactly the same text, so new wording may apply only to new receipts.

### Customers

- Customers an admin imports stay unassigned. A rep's imports go to that rep. (Mason, 2026-11-19)
- A look-alike customer gets a warning, never a block. Decide the sales pipeline before customer segmentation. (CRM audit, 2026-08-04)

### Program acres

- Count confirmed application acres only. Leave out removed, declined, expired and cancelled plans. Blend tickets do not count. (Mason, 2026-11-27)
- Credit goes to the exact quote, section and farm in the source quote's season. Each section caps at 100 percent in the summaries. A farm's plan also counts work on a field it pays for. (Mason, 2026-11-27)
- On a booked job, only an admin or the booking's creator may change the paying-farm link. On a standalone job, an admin or the job's creator may; with no creator recorded, admin only. (Mason, 2026-11-30)
- The split must be saved on the job first. A linked payer cannot be removed until it is unlinked. The link changes no invoice or stock.
- To undo the links, revert the picker, the Tracker caller and the Today caller first, and keep the link rows and audit history.

### Job cost (#3330)

- Job cost is the saved quantity times the original exact cost basis, rounded once per line to whole cents. Only the database supplies that basis, and sales reps never see it.
- A rep's line whose unit cannot convert and has no saved cost is refused. An admin may type the cost.
- When a job's supplier changes, a matching saved rate for the new supplier is reused if the matching lines agree. If they disagree, an admin types the cost. If none match, today's catalog cost is used. (Mason, 2026-12-10)
- A rollback restores the old routines and keeps the cost basis columns.

### Shared bookings and jobs (#3546)

- Each booking and product has one quoted-price balance across jobs and orders, and each gallon uses it once. (Mason, 2026-12-13)
- The stock share is worked out separately. Only Firm and Maybe lines can absorb it, so a quote that is only a price reserves nothing. Example: 10 Firm and 15 Just quoting, with a job for 15 on the Just quoting line. The price balance used is 15, the job holds 15 at the shed, and 10 can still be picked up.
- Inventory takes shared draws off Firm first. Purchasing keeps a separate, more careful estimate that takes them off Maybe first.
- A blank unit means the stock unit. A new schedule is refused when a quantity or price unit does not match the stock unit, and prices are never converted.
- To undo, reverse the scheduling change, then the remaining-inventory reader, then Purchasing with its screen, and reconcile the holds before more activity.

### Vehicles

- Before changing vehicle access, recheck the four logbook report functions and their registration helper, and keep the four vehicle columns they read.
