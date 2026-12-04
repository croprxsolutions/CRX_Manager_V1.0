## 2026-12-04 — Profitability By Customer keeps same-named customers apart; Sales Reports Orders card counts each order once (#2970, #2969)

- **Migration `20270417065000_profitability_by_customer_id.sql` (#2970).** `_get_profitability_report_cost_impl_20261019`
  (behind `get_profitability_report`) now groups Reports > Profitability > By Customer by the customer account, not
  the farm name. Two accounts both called "Smith Farms" used to show as one combined row. A name that repeats in the
  result gets a tag: `(#<account number>)`, or the customer id when there is no unique account number. Signature,
  return columns, security mode, search_path, owner and grants are unchanged; By Product and By Month are unchanged.
  Preflight pins the 20270117130000 body; postflight pins the new one. Proof:
  `node scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs`. The db-invariant-sweeps allowlist pin for
  the private report moves to the post-apply digest (shows as a sweep flag until the migration is applied live).
- **Sales Reports Orders card (#2969, `src/pages/SalesReports.tsx`).** On By Product, By Customer and By Sales Rep the
  card added up each group's order count, so an order with two products counted twice. It now reads the By Month
  grouping under the same filters (one order sits in exactly one month) and shows that total, which equals the Sales
  Detail count. Per-group order counts in the tables are unchanged.
