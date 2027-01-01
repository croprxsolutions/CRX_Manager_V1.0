# Field Profitability footer cent (#3406)

Read at staging `cb25973779`. No open business decisions: the rounding rule and which rows count are already settled (#2948, `docs/plans/2026-12-10-field-margin-2948-CONTRACT.md` (removed 2026-12-23, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/plans/2026-12-10-field-margin-2948-CONTRACT.md))).

## Outcome

The footer Margin / Acre is the assigned-field margin divided by the exact total acres, cut toward zero to a whole cent. 40.10 + 50.20 acres and $903.00 shows $10.00, not $9.99. Display only: no stored value, database function, permission or CSV column changes.

Files: `src/pages/FieldProfitability.tsx`, one small helper `src/lib/fieldProfitabilityTotals.ts`, and tests. It reuses `exactDecimalSum` from `src/lib/chemCalculator.ts`.

## Facts

- `get_field_profitability` (`20260722092928`, wrapped by `20261019010000`) computes each row as `TRUNC(margin_cents::numeric / total_acres_applied)`, or 0 when acres are 0. `TRUNC` goes toward zero, negatives included.
- Stored acres (`field_app_locations.applied_acres`, `field_app_location_shares.acres`, `invoice_shares.acres`) are `numeric(12,2)`.
- For split invoices without location shares the function spreads a customer's acres over the group's fields: `total_acres * (field_acres / group_acres)`. Those rows carry a repeating decimal (66.6666666666666667), which JSON parsing shortens to about 16 digits (66.66666666666667). The pieces of one customer's total are all in the report, so the true report total is always whole hundredths of an acre.
- Adding those shortened pieces exactly gives 100.000000000000006, which would itself lose a cent. An exact sum alone is therefore not enough.
- Revenue, cost and margin totals add whole-cent integers, which is already exact. The CSV has no totals; its rows are the database's own figures.

## Rules

1. Add the acres as exact decimals, then round the total to the nearest millionth of an acre. That removes the leftover digits of split rows and cannot change a total in hundredths. A row under 100,000 acres loses less than 0.00000000001 acre in JSON, so even 10,000 such rows stay far inside the half-millionth limit.
2. Divide in integers and cut toward zero. A loss under one cent per acre shows $0.00 with no minus sign.
3. Zero total acres shows $0.00.
4. Unassigned rows (null field ID) stay out of the per-acre margin but stay in the money totals. Assigned rows with zero acres still count.
5. The footer acres figure uses the same exact total.

## Proof cases

- When acres are 40.10 and 50.20 with $903.00, then $10.00 (page test; fails before the fix).
- When rows are 2/3 and 1/3 of 100 acres with $1,000.00, then $10.00.
- When the real report function runs in a throwaway database on a three-field split invoice, then its returned acres carry the leftover digits and the footer is still exact.
- When the report has one row, then the footer equals that row's database figure, positive and negative.
- When margins are negative, exact, fractional or under a cent, acres are zero, or there are many rows, then the result equals independent integer arithmetic on hundredths of an acre.
- When unassigned money is present, then the existing #2948 tests still pass.
- Watch the page in a browser with invented rows.

## Cold challenge

Astra (`gpt-6.3-astra`, high) returned 35 findings on 2026-12-22. None needs a business decision for this fix.

- **Rounding precision:** the counterexample needs billions of acres on one field. Rule 1 now states the bound. Millionths stay instead of hundredths, so an unexpected finer acreage would move the result by almost nothing.
- **Exact division against the database's `TRUNC`:** the database keeps at least 16 decimals. With acres in hundredths, a quotient that is not whole is at least 1 / (total hundredths) away from a whole cent, so both give the same cent.
- **Whole-cent sums:** exact below 2^53 cents (about $90 trillion).
- **Unreadable acres:** the columns cannot hold infinity, and JSON cannot carry it. The existing "unreadable is 0" row rule is unchanged.
- **Server attribution, legacy shares, permissions, paging and season switching:** unchanged by this fix. "Total acres" means the acres the report returns.
- **Proof gaps:** settled by the proof cases above.

## Settled for Luna

- MED, `exactDecimalSum` passes every row to `Math.max`, which throws at roughly 125,000 rows: refuted as unreachable here. The report has one row per invoiced field, customer and season, is read 1,000 rows at a time, and the page draws a table row for each, so the browser would stall long before that. A change belongs in the shared helper, which job acreage and product stock also use, not in this fix.

Roll back by reverting the commit.
