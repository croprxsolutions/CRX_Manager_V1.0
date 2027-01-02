# Live re-check leftovers (found 2027-01-02)

**MED · OPEN · release process · owner: agent, each redeploy on Mason's approval**

- Three live Edge Functions are behind `main` and need a redeploy: `send-email` (emailed invoice PDFs lack the early-pay
  discount lines and the newer invoice layout), `send-delivery-receipts` (receipt wording) and `reset-user-password` (KI-122).
  Evidence: [Current State](../CURRENT_STATE.md), live read of 2027-01-02.
- 26 migration records, `20270427160300` to `20270429140000` in `docs/reference/migrations.d/`, still say "NOT APPLIED" though the
  live ledger has all 26 (applied 2026-12-17 and 2026-12-19). Reword each to APPLIED LIVE with its ledger version.
- Move KI-193 and #2066 (fixed and live) and #2061 (main case fixed, the remainder closed as not planned) to the closed list. The live row counts in Current State need a fresh read.
