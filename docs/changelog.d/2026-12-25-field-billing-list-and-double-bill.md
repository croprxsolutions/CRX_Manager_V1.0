## 2026-12-25 - Field job billing: no false "Possible Double-Bill", and which jobs are on hold

New migration `20270507080000_field_billing_list_and_double_bill.sql` (not applied anywhere live; goes after `20270504070000` and `20270507023000`).

- **Possible Double-Bill.** The invoices one tank-stock billing made, one for each payer, no longer flag each other. A second set, an ordinary invoice beside a set, and an ordinary job billed twice are flagged as before. An invoice from a blend ticket of the same job now also counts beside a set, while an invoice of that set is live. A false flag already showing goes at the next check of that job, or of all jobs.
- **Jobs on hold.** The Unbilled list can now ask which of its jobs field billing does not take: first sprayed before the field billing start date, or nothing sprayed.
