## 2026-12-08 — Commission follows credited returns: smaller review follow-ups

**Severity:** LOW. **Area:** Commissions, profit reports. **Status:** OPEN.
**Owner:** Taha. **Tracked:** `20270420090000_commission_follows_credited_returns` (Sol r2 MED 12, 13, 14, 16; LOW 20).

- Rounding (MED 12): the reports round each row's take-back to the cent, as they round its billed share. On a sale with many small rows the reports can differ from the rows' own `returned_cents` by a cent per row.
- Legacy amounts (MED 13): a commission row with a non-finite legacy amount is skipped by the take-back record. The reports already fail on such a row, as they did before this change. No such row is known; a whole-cent check on `commissions.commission_amount` would close it.
- Legacy returns (MED 14): a return credit memo that names no invoice line (written before A2) takes nothing back, even when the sale has a single line.
- Rollback (MED 16): a pending row an older writer left off its sale's base is moved onto it by a return, as M4 does for a discount. The reverse cannot restore that row's original amount.
- Rollback (LOW 20): the reverse checks the six function bodies it replaces, not the two invoice trigger definitions or function settings. A later change to those triggers would be overwritten by a reverse.
