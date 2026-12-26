## 2026-12-26 — Spray record and job page can show different product amounts for one tank

**Severity:** MED. **Area:** Field application, tank-stock jobs (`field_batch_stock_enabled` is off). **Status:** OPEN.
**Owner:** Mason (business rule). **Tracked:** issue 3231.

Two amounts are worked out for the same spraying, each by its own written rule:

- **Spray record, label comparison and Season Reports:** the tank's product ÷ (tank gallons ÷ the pass's gallons per acre) × acres (`_field_work_pass_products`, `_field_job_label_check`; `docs/plans/2026-11-29-field-work-entries-CONTRACT.md`, item 16).
- **"From the tanks" on the job page:** everything in the tank less a recorded leftover, shared by acres (`_field_job_tank_used`; `docs/plans/2026-12-21-field-25-lite-CONTRACT.md`).

They agree when the gallons per acre entered match the tank. When they do not, they differ. Example: 8 gallons in a 400-gallon tank that ran dry on 40 acres, entered at 6.5 gallons per acre, is 5.2 on the record and 8 from the tank. The phone and the job page already warn that gallons are unaccounted for, but not that the record's rate and the label comparison follow the entered gallons per acre. Saving the pass again with the right gallons per acre makes both agree.

Billing and stock do not use the record's amount. Season Reports now names its column for the spray record and says when the two can differ. What the job page and the label comparison should do in this case is a business rule for Mason, to settle before tank stock is switched on.
