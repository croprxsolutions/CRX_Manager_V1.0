**LOCAL CANDIDATE — NOT APPLIED.** `20270509130000_pnl_commission_detail.sql` (canonical LF SQL sha256: `0af63aca297dca4337de8dc38dc15750bce2b91e7628df09b9a2b586dd7c6eaf`). One new read-only function; no row, table, policy, trigger, existing function or grant changes.

**Functions**

- `get_pnl_commission_detail(p_start_date date, p_end_date date)` returns jsonb, new, admin only (`require_admin()` first; EXECUTE for authenticated and service_role, as `get_bottom_line_pnl`), STABLE, SECURITY DEFINER: `{start_date, end_date, earned_cents, adjustment_cents, net_cents, pnl, entries}`, whole cents.
  - `entries`: `{kind, id, date, rep, order_id, order_number, job_id, job_number, invoices: [{id, number}], amount_cents}`, by day. `earned`: a commission row's billed part that day, with the sale's invoices of that day (a row tied to an invoice: all of it on that invoice's day). `return`: one `commission_return_takebacks` row, sign turned round (negative taken back, positive given back); the ledger stores the sale and the day, no credit memo.
  - `pnl`: the rows of `get_bottom_line_pnl` for the same dates, from the same snapshot. `net_cents` is its Commissions line.
  - Raises `PNL_COMMISSION_DETAIL_MISMATCH` when the entries do not add up to that line. It repeats the recognition rule of `_report_commission_cents_20270203`, so **a change to that function must change this one too**; the check makes a forgotten one fail instead of showing a wrong split.
  - A missing date or a start after the end: zeros and no entries, as the P&L.

**Order: after `20270508150000`.** The deployed app does not call it; the P&L screen's Commissions detail ships after it. Contract: `docs/plans/2027-01-01-pnl-commission-detail-CONTRACT.md`. Proof: `node scripts/smoke/prove-pnl-commission-detail-real-schema.mjs` (Docker, network off). After an apply: `npm run smoke:live -- --spec get_pnl_commission_detail` (read-only). Rollback: `scripts/smoke/pnl-commission-detail-reverse.sql` as its own reviewed migration, after the screen is reverted.
