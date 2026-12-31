## 2026-12-30 - Opening balances: only an admin or Office records a payment

- (Mason, 2026-12-08) A sales rep can no longer record a payment, prepay or credit on an opening-balance invoice, or undo one. The database refuses it on every path; admin and Office are unchanged.
- Record Payments: a rep sees the opening balance without an amount box, Auto-Allocate skips it, and a notice says to send that payment to the office and that money left over becomes prepay.
- Invoice Detail: Apply Credit is no longer offered to a rep on an opening balance.
- Unchanged: the own rep can still open the invoice; statements stay limited to own customers.
- Migration `20270504090000_opening_balance_office_only.sql` (not applied live).
