## 2026-12-23 — Gross Sales by customer adds together customers that share a farm name

**Severity:** LOW. **Area:** Reports > Financial > Gross Sales. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found while fixing #2970; no issue of its own yet.

The Gross Sales report groups its customer rows by farm name (`GROUP BY c.farm_name`, newest body in
`20260611002043_gross_sales_report_column_fix.sql:129`, renamed since to `_get_gross_sales_report_cost_impl_20261019`).
Two customers with the same farm name show as one row. The report's totals are right; only the split between those
customers is lost. This is the fault #2970 had in Profitability by customer, and the same fix would work: group by the
customer id and tag repeated names. Read in the code, not reproduced.
