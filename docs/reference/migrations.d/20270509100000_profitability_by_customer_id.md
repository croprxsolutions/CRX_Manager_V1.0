**LOCAL CANDIDATE — NOT APPLIED.** #2970: `20270509100000_profitability_by_customer_id.sql` (SQL sha256: `09cf3298e8a17ca4c30d8d9d2f1d85f8231901eb207888fb67aa517fd1ada0fd`). Reports > Profitability > By Customer groups by customer id instead of farm name, so customers that share a farm name get their own rows; a repeated name is tagged with the account number, or the customer id when that is blank, repeated, or would match another farm's real name.

Replaces one read-only function body, `_get_profitability_report_cost_impl_20261019`, starting from its `20270117130000` body. Signature, columns, admin check, grants and By Product / By Month results are unchanged. It refuses to apply on any other body. No screen change is needed.

**Proof:** `node scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs` (Docker, every earlier migration replayed). The covering live smoke chain is `smoke-cost_margin_admin_only_rpc_leaks.sql`.

**For the release (ship.md Step 5):** the cost-exposure allowlist key for `get_profitability_report` moves from `#ade75cd8843b` to `#da770da10e0e` once this is applied, if nothing else in its call chain changes first. It is the only cost-exposure key that moves.

**Rollback:** its own reviewed migration that restores the `20270117130000` body.
