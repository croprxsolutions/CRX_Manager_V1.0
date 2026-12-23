# Behavior contract: Reports > Profitability > By Customer, one row per customer (#2970)

Read at commit 3b6319145 (origin/staging).

## Facts
- The report body is the private function `_get_profitability_report_cost_impl_20261019`; its newest definition is `20270117130000_standing_discount_in_order_profit.sql`. It groups customer rows by `COALESCE(c.farm_name, 'Unknown')`. Farm names are not unique, so two accounts with one name become one row.
- The public function `get_profitability_report` checks `require_admin()` first, then returns the private function's rows. No other function calls the private one.
- `src/pages/Reports.tsx` shows `group_key` as the customer name, searches and exports it, and sorts pages by it. It needs no change.
- Every customer gets an account number by default (a sequence), but the column is not unique and may be blank.
- The replayed function's sweep digest equals the one read from production on 2026-11-24. UNVERIFIED: whether production still matches today. The migration refuses to apply if it does not.

## Outcome and authority
- By Customer groups by the order's customer id. Smallest change: replace one read-only function body. Same signature, return columns, admin check and grants.
- A farm name used once in the result shows as today. A repeated name gets a tag: `Smith Farms (#1042)`, or the customer id when the account number is blank or repeated. Issue #2970 suggested this ("add a short identifier when names repeat").
- By Product and By Month are unchanged. No row is written, so timing, undo and history do not apply.

## Rules that always hold
- Booked sales, cost, profit and orders summed over By Customer equal the same sums before the change, to the cent. Units are rounded to two decimals per row, so splitting a row can move their sum by about 0.01; the screen does not show units by customer.
- Every order has a customer (`orders.customer_id` is NOT NULL), so an "Unknown" row cannot appear unless a customer has that name.
- Old orders need no change; the row they fall in is worked out when the report runs.

## Delivery
One database-only PR. The deployed screen works with both versions, so order does not matter. Recovery: a new migration that puts back the `20270117130000` body.

## Proof cases
Run by `scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs` on a local throwaway database with every migration replayed, signed in as an admin.
- When two customers share a name, then before the change they are one row (the bug) and after it two rows, each with only its own sales, cost, profit, units and orders.
- When same-named customers have no account number, or the same one, then the customer id tells them apart.
- When a farm name is used once, then its row is identical before and after.
- When a date range is used, then it also keeps them apart and its totals match.
- When a line has a standing discount, then only its own customer's row is reduced.
- When a rep or signed-out visitor calls the report, then it is refused as before.
- When the function is not the reviewed version, or the migration is applied twice, then it refuses.

## Accepted limits
- The tag depends on who is in the result. If only one of two Smith Farms has orders in the chosen dates, it shows without a tag.
- A farm whose real name already ends in another farm's tag, for example `Smith Farms (#1042)`, could show the same label twice. The database still returns separate rows. The screen reads 1,000 rows at a time sorted by label, so with over 1,000 customers and that exact name a row could be missed.

## Open business decisions
None.

## Challenge
NOT RUN. The required cold challenge by the other model (Astra) needs the Codex CLI, which this cloud session does not have. It is owed before the PR leaves draft.
