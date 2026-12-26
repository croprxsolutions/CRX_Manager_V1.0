# Behavior contract: Reports > Profitability > By Customer, one row per customer (#2970)

Read at commit 3b6319145 (origin/staging).

## Facts
- The report body is the private function `_get_profitability_report_cost_impl_20261019`; its newest definition is `20270117130000_standing_discount_in_order_profit.sql`. It groups customer rows by `COALESCE(c.farm_name, 'Unknown')`. Farm names are not unique, so two accounts with one name become one row.
- The public function `get_profitability_report` checks `require_admin()` first, then returns the private function's rows. No other function calls the private one.
- `src/pages/Reports.tsx` shows `group_key` as the customer name, searches and exports it, and sorts pages by it. It needs no change.
- Every customer gets an account number by default (a sequence), but the column is not unique and may be blank.
- The replayed function's sweep digest equals the one read from production on 2026-11-24. Production was read again on 2026-12-23 (read-only): body, owner, grants and search_path are the ones the migration expects. It refuses to apply on anything else.

## Outcome and authority
- By Customer groups by the order's customer id. Smallest change: replace one read-only function body. Same signature, return columns, admin check and grants.
- A farm name used once in the result shows as today. A repeated name gets a tag: `Smith Farms (#1042)`, or the customer id when the account number is blank or repeated among the customers in the result with that name. If a tagged label still equals another farm's real name, both rows use the customer id. Issue #2970 suggested this ("add a short identifier when names repeat").
- By Product and By Month are unchanged. No row is written, so timing, undo and history do not apply.

## Rules that always hold
- Booked sales, cost, profit and orders summed over By Customer equal the same sums before the change, to the cent. Units are rounded to two decimals per row, so splitting a row can move their sum by up to 0.005 per resulting row; the screen does not show or add up units by customer.
- Every order has a customer (`orders.customer_id` is NOT NULL with a validated foreign key, and `customers.farm_name` is NOT NULL; both read in production 2026-12-23), so an "Unknown" row cannot appear unless a customer has that name.
- As before, an order belongs to the customer on the order, with its whole standing discount, even when its bill is split. Labels use the customer's current name and account number.
- Old orders need no change; the row they fall in is worked out when the report runs.

## Delivery
One database-only PR. The deployed screen works with both versions, so order does not matter. Recovery: a new migration that puts back the `20270117130000` body.

## Proof cases
Run by `scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs` on a local throwaway database with every migration replayed, signed in as an admin.
- When two customers share a name, then before the change they are one row (the bug) and after it two rows, each with only its own sales, cost, profit, units and orders.
- When same-named customers have no account number, or the same one, then the customer id tells them apart.
- When a farm's real name equals another farm's tagged label, then both show the customer id and all labels differ.
- When a farm name is used once, then its row is identical before and after.
- When a date range is used, then it also keeps them apart and its totals match.
- When a line has a standing discount, then only its own customer's row is reduced.
- When a rep or signed-out visitor calls the report, then it is refused as before.
- When the function is not the reviewed version, or the migration is applied twice, then it refuses.

## Accepted limits
- The tag depends on who is in the result. If only one of two Smith Farms has orders in the chosen dates, it shows without a tag.
- Two labels could still match if a farm name or account number contained another customer's internal id (a random 36-character code). Nobody types those, so nothing more is built for it.
- Names that differ only by capitals or spaces count as different names and get no tag. They are still separate rows. Production has none today.
- The screen reads 1,000 rows at a time in separate requests, so a change made between two requests can move a row. This was so before this change; production has 154 customers.

## Open business decisions
None.

## Challenge
Astra (`gpt-6.3-astra`, high), cold challenge, 2026-12-23: 22 findings.
- **Fixed in the function:** two rows could end up with one label when a farm's real name equals another's tag (1, 2). Both now show the customer id; the proof has this case.
- **Corrected here:** the size of the units rounding (5), the foreign key and name evidence (8, 9), what "repeated" covers (10), current names and order ownership (3, 14).
- **Answered by evidence:** the function's money lines are the old ones unchanged, and the proof checks each customer's own figures by hand-added numbers, not only totals (4, 6, 7). Access, grants, the drift guard and production's current body are checked by the migration, the proof and a production read (18, 21). Blank account numbers are trimmed (11); production has none.
- **Older behavior this change leaves alone:** split bills follow the order's customer (3), search does not narrow the CSV (16), screen number handling and loading (15, 17, 20), reads across several pages (19).
- **Declined:** matching names that differ by capitals or spaces (12) and shortening the customer id (13), because production has no such rows; a rehearsed rollback (22), because recovery is its own reviewed migration.

Targeted re-check of the label rule, same model and day: 2 findings, both only when a farm name or account number contains another customer's internal id. Accepted limit above. It found no case where money, grouping, By Product or By Month change.

## Settled for Luna
- Labels can still match when a farm name or account number contains another customer's UUID: accepted, UUIDs are random and never typed into those fields.
- Search does not narrow the CSV, and pages are read in separate requests: older behavior, not changed here.
