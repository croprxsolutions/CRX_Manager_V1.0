## 2026-12-01 — Split stock for real products: Mason's business answers

**Decision (Mason, 2026-12-01, split-stock session).** Split stock moves whole containers of one brand counted under a shared product size into a brand-specific size, on real products. Contract: `docs/plans/2026-12-01-split-stock-real-products-CONTRACT.md`.
- Who: admins and Office. Sales reps, drivers and applicators are refused.
- Amount: any amount, in whole containers.
- Booked stock: refuse a split larger than today's free stock (on hand less booked less active holds).
- Undo: no Undo button; split back the other way.
- Lot: optional, recorded on the move only.
- Cost: catalog costs shown (admins), never changed.
- Target: only a product whose brands match: one product's brand list must contain all of the other's, so shared → Player-only and the split back are both allowed, unrelated chemicals are not. Stock received under the wrong product is still fixed by reversing the receipt.

**Sol round 1 answers (Mason, 2026-12-01).** (1) The split's reason and lot number stay on the stock-history line that sales reps can read, as manual adjustments already do; Office does not type costs into the reason. (2) A receipt reversed after part of it was split is not refused: the inventory rules say to split back first (`docs/workflows/INVENTORY_RULES.md`), matching the field rule of flags and notes over blocks. **Superseded 2026-12-02:** after Sol round 4 showed the wrong product keeps the stock silently, Mason said "Fix them": reversing a receipt or cancelling a received return is now refused in the database while stock split out of that product since it came in is still on another product; split back first. **Superseded again 2026-12-02 (Sol round 5):** Mason chose "Strict block for #2835": any split out since then refuses, splitting back does not lift it; correct with a stock adjustment.
