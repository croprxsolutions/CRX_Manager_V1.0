## 2026-12-22 — Delivery page follows the order's sales rep (screen half)

- On a delivery that belongs to another rep's order, a sales rep no longer sees Edit, Take Delivery or Cancel. One line says who can change it and that its date can still be moved from the Deliveries list. Admins, the order's own rep, and any rep on an order with no rep named see no change.
- Edit is no longer offered on a voided delivery, which the server already refused.
- A refused change says why in plain words, and a refused bulk cancel lists the deliveries, says nothing was cancelled, and keeps the dialog and typed reason.

Goes live with, and after, migration `20270501090000`. Contract: `docs/plans/2026-12-22-delivery-own-order-CONTRACT.md`. Tests: `src/pages/DeliveryDetail.brandEdit.test.tsx`, `src/lib/errorSanitizer.test.ts`.
