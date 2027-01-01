## 2026-12-30 - Each farm's Split Billing invoice shows its own acres and fields

In the same migration as leaving off an unsprayed field, `20270505100000_split_billing_sprayed_fields_and_farm_acres.sql` (not applied live).

Split Billing put the whole job's acres on every farm's invoice. A farm with 8.2 of 59 acres got an invoice that said 59 and a price per acre worked out from 59, and the lists and the year-end summary counted the job's acres once for each farm. It also named every field of the job, with fields the farm has no share of. Each invoice now carries its own farm's acres and fields. No stored amount, price or split changes; the price per acre on the statement and the printed invoice, and the year-end acres, become right for bills saved from now on.

- Invoices saved before this, drafts and posted, keep their acres and field list. Do not save one again only to correct this: a save prices its lines again.
- The Unposted and Posted field invoice lists, what they print, and the emailed invoice now read the invoice's own acres, fields and crop for a Split Billing invoice. The emailed one needs the `send-email` Edge Function deployed.
- A share so small that it rounds to 0.00 acres prints no acres, not the whole job's.
- Each farm's acres are rounded to the hundredth, so the invoices of one job can add up to about 0.01 more or less than the job.
