## 2026-12-21 — No-cost items: blend tickets in a follow-up

**Decision (Mason, 2026-12-21):** The first no-cost item release (`20270501100000_no_cost_item_products`) covers quotes, orders, invoices and spray jobs. Blend-ticket billing of a no-cost item comes in a follow-up PR that Taha reviews.
**Why:** Blend-ticket invoice billing reads a $0 tier price as "no price on the price list". Teaching them otherwise changes Taha's blend-billing functions, which adds review rounds and needs his review; the incident that started this work was a quote.
**What this forbids/implies:** Until the follow-up, invoicing a blend ticket that includes a no-cost item is refused with `BLEND_TICKET_PRICE_MISSING`, unless its invoice price comes from a quote that lists the item at $0 or every grower share that would pay the list price has a price override. Nothing is billed or charged wrongly. Known issue: `docs/manual/known-issues.d/2026-12-21-no-cost-item-blend-tickets.md`.
