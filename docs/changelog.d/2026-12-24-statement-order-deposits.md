## 2026-12-24 - Customer statements do not subtract order deposits (T2.4)

**Database.** Migration `20270505030000_statement_order_deposits.sql` (local candidate, not applied; it merges together with T1.3's order deposits, `20270505020000_order_deposits.sql`, or not at all). It re-emits `get_detailed_statement_data` from its T2.1 body and changes only the prepayment figures (rule D14: a deposit taken on an order is never netted from what the customer owes, and never pays other invoices):

- `held_for_orders`: each order with money held for it, `{ order_number, held_cents }`, in order-number order; `held_for_orders_cents` is their sum. A past-dated statement shows what was held at the end of that date.
- `prepay_available_cents` is now the customer's free prepayment only (prepayment on file less what is held), and `amount_due_cents` subtracts only that. Example: a $1,000.00 invoice and a $5,000.00 check taken on a $4,800.00 order: $200.00 available prepayment, $800.00 due, "Held for order ORD-…: $4,800.00".
- Held more than the prepayment on file: a statement for today refuses (`PREPAY_HELD_FOR_ORDERS_DRIFT`, like `PREPAY_BALANCE_DRIFT`); a past-dated statement refuses with `HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE` (the prepayment changed after that date). Nothing is ever clamped.
- Past dates are either right or refused. What was held on a day comes from T1.3's ledger alone (holds minus releases dated on or before it), so nothing done later changes it. A deposit taken after the date, or held at the date and then released and applied or refunded after it, refuses (the existing later-prepay guard, or the rule above); a deposit held at the date and released by hand after it shows as held on that date, which is what it was. T1.3 moves no held money by itself: posting the order's invoice or cancelling the order leaves the hold until someone releases it.
- A customer with no deposits gets exactly the same statement as before, plus `held_for_orders: []` and `held_for_orders_cents: 0`. Who can read a statement is unchanged (admin and Office).

**Statement PDF.** The totals box and the payment stub print one line per held order under the Balance ("Held for order ORD-…: $4,800.00"); the Balance does not include it. The first 12 held orders are listed; more than that print one more line for the rest ("and 68 more orders: $326,430.94 held"), so the stub always fits the page. A payload without the new keys refuses to print (the database goes first).

**Past-due reminders.** Only free prepayment pauses a past-due reminder (Mason, 25 Dec 2026). `get_ar_reminder_candidates` now returns the prepayment on file less what is held for orders, so a customer whose money is held for an order is reminded about an overdue invoice. Unapplied credit memos count as before.

Finance charges need nothing: no finance-charge function reads prepayment.

Proof: `scripts/smoke/prove-deposits-in-statement-real-schema.mjs` (Docker, every migration replayed with T1.3's: red before the apply, green after; wrong base and second apply refused; the reverse script `scripts/smoke/statement-order-deposits-reverse.sql` restores the T2.1 body byte for byte); smoke chain `scripts/smoke/smoke-statement-order-deposits.sql`; vitest `statementBalance`, `statementPdf`, `statementPdf.render`, `statementEmail`. No live or staging database was touched.
