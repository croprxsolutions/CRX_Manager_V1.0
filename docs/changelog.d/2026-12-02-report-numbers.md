## 2026-12-02 - Correct Sales Reports, customer profitability and rebate totals

- The Orders card counts each matching order once, including when the same order appears in several groups (#2969).
- Customer profitability shows separate rows for different accounts that share a farm name (#2970).
- Rebates loads claim totals on page open and shows when the figures are loading or unavailable (#2974).
- Migration `20270415140000_fix_report_order_and_customer_groups.sql` updates the two report queries. It has not been applied.
- Re-key both reports’ actor-forgery allowlist digests and cost-exposure-review keys using the sweep’s own expressions on a Docker replay or after apply. The repository-derived digests are unproven.

Known follow-ups

- LOW-3. Distinguish same-name accounts on Sales Reports By Customer.
- LOW-4. Group profitability by product ID instead of product name.
- LOW-5. Decide how draft orders should count in the sales summary.
- NIT-2. Keep account label suffixes consistent across date ranges.
- NIT-4 and NIT-5. Address card values flickering during refreshes.
