## 2026-12-31 - Prepay: a sales rep applies it only to their own invoices

- (Mason, 2026-12-31) The database lets a sales rep apply a customer's prepay only to an invoice under the rep's own name: they are its salesperson, or it has none and they created it. This is the rule credit memos already follow.
- Unchanged: admin and Office apply prepay to any invoice, one at a time or in a batch. No screen changes; reps have no prepay screen.
- Migration `20270504170000_prepay_apply_own_invoices_only.sql` (not applied live).
