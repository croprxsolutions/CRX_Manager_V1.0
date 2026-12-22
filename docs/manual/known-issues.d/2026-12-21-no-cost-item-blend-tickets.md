## 2026-12-21 — No-cost items on blend tickets are refused

**Severity:** MED. **Area:** Billing (blend tickets). **Status:** OPEN (follow-up to the no-cost item change; Mason chose to ship it separately).
**Owner:** unassigned; Taha reviews (his billing lane).

Blend-ticket invoice billing prices from the catalog through `_blend_tier_price_cents_20261020`, which reads a $0 tier price as missing. A blend ticket that includes a no-cost item (for example water) is therefore refused with `BLEND_TICKET_PRICE_MISSING`, except that invoice billing accepts the item at $0 when the ticket takes its price from a quote that lists it. Nothing is billed or charged wrongly; a refused ticket cannot be billed until the item is removed. Orders cannot be made from blend tickets at all (`BLEND_TICKET_ORDERS_DISABLED`), whatever the products. Fix: let blend invoice billing price a marked product at exactly $0 while still refusing a missing price for unmarked products, with a real-schema proof. Decision log: `2026-12-21-no-cost-item-blend-tickets-later.md`.
