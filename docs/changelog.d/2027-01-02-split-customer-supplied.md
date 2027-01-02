## 2027-01-02 - The customer's own product is $0 on a split too

A product the customer supplied for a field job, typed on a split of that job, was charged like one of ours, with our cost and a commission. It is now listed as "(customer supplied)" at $0, as Create Invoice lists it. A price typed on it, for every farm or for one, is not used. When a product was partly ours and partly the customer's, the split charges ours only: more than that is not saved, and the message says how much was ours. The page says beside the line what the customer supplied.

A draft split saved before this keeps its lines until it is saved again. A split without a job, and the question about what is left off a split, are as before.

Database (local candidate, not applied): migration `20270510130000_split_customer_supplied_at_zero`. Record: `docs/reference/migrations.d/20270510130000_split_customer_supplied_at_zero.md`. Proof: `scripts/smoke/prove-split-customer-supplied-real-schema.mjs`. Page tests: `src/pages/FieldAppSplitInvoiceEditor.customerSupplied.test.tsx`. Contract: `docs/plans/2027-01-02-split-customer-supplied-CONTRACT.md`.
