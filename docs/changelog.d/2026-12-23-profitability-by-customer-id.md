## 2026-12-23 - Profitability by customer keeps customers with the same farm name apart (#2970)

Reports > Profitability > By Customer added together different customers that share a farm name. Migration
`20270502180000_profitability_by_customer_id.sql` groups by the customer, not the name. Repeated names show the account
number, for example `Smith Farms (#1042)`. Totals, By Product and By Month do not change.

Proof: `scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs` on a local database with every earlier migration
replayed: one merged row before, separate rows with the right amounts after, same totals. The actor-forgery allowlist pin
for this report moves to the new body.

Not verified: nothing was applied to staging or production, and the screen was not opened with this data. The Gross Sales
report has the same fault and is logged in `docs/manual/known-issues.d/2026-12-23-gross-sales-same-farm-name.md`.
