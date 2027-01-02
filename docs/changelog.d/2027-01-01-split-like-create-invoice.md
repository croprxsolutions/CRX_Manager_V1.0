## 2027-01-01 - A split made from a job bills what Create Invoice would

Saving a split on Split Billing closes its job. Until now a product of the job, or its spraying charge, that was on no line of the split was not billed and nothing said so. The save now stops once, names what is missing with the amount, and asks: Go back, or Save anyway. Saving anyway keeps the person's name and what was left off in the activity entry. The customer's own product, a product given at $0, a line with 0 sprayed and a service without a charge are not asked about.

A list price on a split made from a job is now the one of the day the job was sprayed, at each farm's own price level, as Create Invoice already did. It used to be today's. A job without a season is billed at the current season's spray rates, as on Create Invoice, whatever the invoice date. A product marked as given at $0 is still refused on a split; the message now says to take it off, and leaving it off is not asked about. A price typed on a line still bills every farm on the split: the box and the saved result now say so, and saving again lists the prices that changed, except one typed for a single farm.

Checked and left as they were: quotes are read for the sprayed day, and page access is checked when a split is saved.

Database (local candidate, not applied): migration `20270510120000_split_billing_like_create_invoice`. Record: `docs/reference/migrations.d/20270510120000_split_billing_like_create_invoice.md`. Proof: `scripts/smoke/prove-split-billing-like-create-invoice-real-schema.mjs`. Page tests: `src/pages/FieldAppSplitInvoiceEditor.leftOff.test.tsx`. Contract: `docs/plans/2027-01-01-split-billing-like-create-invoice-CONTRACT.md`.
