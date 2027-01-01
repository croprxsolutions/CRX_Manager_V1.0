## 2026-12-30 - Field Profitability puts each bill on its own fields

New migration `20270507180000_field_profitability_names_fields.sql` (not applied anywhere live).

Bills made with Transfer to Invoice and tank jobs' bills were under "(unassigned field)" with 0 acres, and a Split Billing bill was spread over all the job's fields, also those the farm has no share of. Each bill made from a job is now on the fields and acres its farm was billed for. The report's money total does not change, and neither does any bill.

- "(unassigned field)" stays for bills whose fields are not certain. A Split Billing bill without a job is still spread over all its fields.
- Where one farm pays the chemical and another the spraying of a field, its acres are counted once. Margin per acre is the margin of the bills that show acres on the field, over those acres. A line under the table says so, and that the total divides all field margin by all acres.
- A bill's money is shared over its fields by acres, so when fields got different rates the money by field is an estimate.
