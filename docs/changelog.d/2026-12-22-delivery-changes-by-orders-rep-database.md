## 2026-12-22 — A delivery is changed by its order's sales rep or an admin (database half)

Not applied live. Migration `20270501090000`:

- Editing a delivery, changing its driver and cancelling it (one or many) are for the order's own sales rep or an admin. An order with no rep named is open to any rep.
- Any rep can still move the date from the Deliveries list, so a grower is not stuck when the rep is away.
- A bulk cancel that includes another rep's delivery cancels nothing and names the deliveries.
- Drivers, starting, completing and follow-up deliveries are unchanged.

Works with the screens already built; they start hiding the buttons in the next PR. Contract: `docs/plans/2026-12-22-delivery-own-order-CONTRACT.md`. Proof: `node scripts/smoke/prove-delivery-orders-rep-real-schema.mjs`.
