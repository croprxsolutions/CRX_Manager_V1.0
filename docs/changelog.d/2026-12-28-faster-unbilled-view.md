## 2026-12-28 - Billing the rest of a delivery no longer slows down as the history grows (T1.3)

- Migration `20270505010000_faster_unbilled_view.sql` (local candidate, not applied).
- Before: the view `delivery_billing_remainders` (units delivered, billed and still to bill) looked up the billed units four times for every delivered line on file. With 6,000 deliveries on file, Bill the rest took about 23 seconds in the harness, and so would taking a payment on an order that has a completed delivery (T1.3), which reads the same view.
- Now it sums them once and joins: about 0.2 seconds at the same size. Every figure is the same, and so are who may read the view and every function that uses it.
- Proof: `node scripts/smoke/prove-faster-unbilled-view-real-schema.mjs` prints `FASTER_UNBILLED_VIEW_PROOF_PASS`. Rollback text: `scripts/smoke/faster-unbilled-view-reverse.sql`. Not verified: staging or live data.
