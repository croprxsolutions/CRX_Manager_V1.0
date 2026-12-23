## 2026-12-22 — A rep's quick-delivery cancel can zero an invoice an admin unposts at the same moment

**Severity:** MED, rare timing case. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270502000000`).

The rep rule (a rep may not cancel when an invoice was posted then unposted, or belongs to someone else) is checked once at the start and locks open, posted and overdue invoices but not paid ones. If an admin reverses a payment and unposts the invoice in the middle of a rep's cancel, the rep's cancel could still cancel that invoice at zero. The audit row keeps its total and no applied money is wiped. Fix: lock paid invoices too, or recheck the rule at the final write; then add the two-session proof (see the concurrency known issue).
