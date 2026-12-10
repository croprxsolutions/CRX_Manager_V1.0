## 2026-12-08 — Commission follows credited returns: smaller review follow-ups

**Severity:** LOW. **Area:** Commissions, profit reports. **Status:** OPEN.
**Owner:** Taha. **Tracked:** `20270422200100_commission_follows_credited_returns` (Sol r2 MED 12, 13, 14, 16, LOW 20; Sol r3 MED 12-20, LOW 23, 25; Sol r4 HIGH 5).

- Cents (Sol r2 MED 12, r3 MED 14-17): the reports round each row's take-back to the cent, as they round its billed share, and the rows split the set's take-back by largest remainder. On a sale of a few cents split three ways, a row can differ from the reports by a cent, a later return can move a cent between reps, and a mixed frozen/pending set can keep a stale or -1¢ `returned_cents`. No dollar amount is affected.
- Unit price (Sol r3 MED 18): a return is valued at its line's extended cents ÷ quantity, so a fractional quantity at an odd price can differ by a cent from the stored unit price.
- Legacy amounts (Sol r2 MED 13, r3 MED 19): a commission row with a non-finite legacy amount takes nothing back; the reports already fail on such a row, as before. No such row is known; a whole-cent check on `commissions.commission_amount` would close it.
- Legacy returns (Sol r2 MED 14, r3 MED 12, 13): a credit memo that names no invoice line (written before A2), or credits a line on a legacy invoice with no sale on its header, takes nothing back.
- Rollback (Sol r2 MED 16, r3 MED 20): the reverse puts a pending row back at its amount before returns, but cannot restore an older writer's original `order_profit`. It checks the eleven function bodies it replaces, not trigger definitions or function settings (LOW 23).
- Proof (Sol r3 LOW 25): the concurrency checks use elapsed time to show the second session waited.
- Apply (Sol r4 HIGH 5, accepted by Taha 8 Dec): a writer that holds a sale's row lock and then reads invoices while the apply holds the invoice tables can deadlock with the apply; PostgreSQL aborts one side and nothing is half-written. Runbook: apply (and any reverse) at a quiet time with no users on.
