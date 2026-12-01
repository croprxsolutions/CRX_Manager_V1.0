## 2026-12-01 — Split stock, then reversing its receipt or cancelling its return, miscounts stock

**Severity:** HIGH. **Area:** Inventory, Split stock (#2835). **Status:** ACCEPTED.
**Owner:** Mason (follow-up decision). **Tracked:** #2835 (Sol round 3, skipped by Mason 2026-12-01).

If stock from a receipt, or from a received customer return, is moved to another product with
Split stock, and someone later reverses that receipt or cancels that return, only the original
product is reduced. The moved quantity stays on the product it was split to, so total stock is
overstated and the original product can be understated. Nothing refuses this today.

Workaround (written rule in `docs/workflows/INVENTORY_RULES.md`): split the stock back first,
then reverse the receipt or cancel the return. Follow-up: if this ever happens in real use,
make receipt reversal and return cancellation refuse while split stock from them is still out.
