# Split stock for real products — behavior contract

Read at `origin/staging` `bfb4afa55` (2026-12-01). Replaces the staging-only fake-fixture pilot (#2797 migration `20270409160000_staging_fixture_stock_split.sql`, #2800 `StagingStockSplit.tsx`); neither is in `main`. Cold challenge: Codex Astra high, 75 findings, settled below. Business answers: Mason, 2026-12-01, in the split-stock session.

## Facts (with source)

- The pilot works only on products named `Fake Gen Blazer Shared <tag> 5 gal`, only on the staging database, and only when a whole single-line receipt has never been sold, billed or applied; it moves stock by reversing the receipt, cancelling its PO and re-receiving on a new PO. Real stock is partly sold and sits on multi-line, billed POs.
- Stock is one number per product at `Main Warehouse`. Holds are product-wide and every stock writer (holds, orders, tote fill) locks the `Main Warehouse` row; production has only that location (read-only query, 2026-12-01).
- Lots exist only on receipts; no per-lot balance. Lot recall (`get_lot_application_trace`) searches application lots by printed lot text across all products, so a lot typed on the new product's spray record is still found (`20260710130000`, line 82).
- Inventory has no purchase-cost layers; cost is each product's catalog `current_cost`. Catalog cost is admin-only (`get_admin_cost_fields`).
- Ledger type `transferred` is allowed and read as signed by the ledger modal, the integrity report and the stock-matches-history sweep; production has 0 such rows and 0 products with stock but no history (read-only, 2026-12-01).
- `is_admin()` and `is_office()` are fail-closed `EXISTS` checks on an active profile (`20260714185631`, `20270405130000`).
- A cycle count adds its stored variance to on-hand at completion (`20270119130000`), so a split during an open count would be undone or doubled.
- Precedent: tote fill (`20261117130000`): server preview sent back and compared, parent → product → stock lock order, two signed ledger rows, a record table.

## Settled decisions (Mason, 2026-12-01)

- Q1 Who: **admins and Office**. Sales reps, drivers, applicators and anon are refused.
- Q2 Amount: **any amount**, in whole containers (see Behavior 3).
- Q3 Booked stock: **refuse** a split larger than today's free stock.
- Q4 Undo: **none**; split back the other way.
- Q5 Lot: optional, **recorded on the move only**.
- Q6 Cost: catalog costs **shown, never changed**.
- Q7 Target: **only a product whose brands are all on the source's brand list** (shared Gen Blazer → Player-only). Stock received under the wrong product is fixed the existing way (reverse the receipt, receive again) only while none of it has been split out; after a split out, the receipt (and a received return or a stock count that added stock) can no longer be undone and is corrected with a stock adjustment (Mason, 2026-12-02, strict block).

## Behavior

1. **Outcome.** Staff move whole containers of one brand counted under a shared product size into a brand-specific size. The total across the two is unchanged; no PO, receipt, bill, invoice, order or application record changes.
2. **Change.** One migration adds `preview_product_stock_split(source, target, containers)` (read-only) and `split_product_stock(source, target, containers, lot, reason, expected, key)`, both `SECURITY DEFINER`, `search_path = public, pg_temp`, executable by `authenticated` only, plus a record table `product_stock_splits` (RLS on; admins and Office read; no direct writes). The record gives a durable retry receipt (the shared idempotency cache expires) and pairs the two ledger rows. The pilot's functions are left in place (the deployed staging screen still calls them) and retired later. Screen (second PR): Product Setup "Split stock…" on a size replaces `StagingStockSplit`.
3. **Eligibility, checked by the server on preview and again under locks.** Caller is an active admin or Office user. Source ≠ target; both active; both liquid or dry and the same form; both have a known stock unit, container size (> 0), container unit and container type, all equal (units compared case-insensitively), and the container unit equals the stock unit; stock counted by the whole item (Ea or Unit) needs a whole-number container size. Both are sizes of a parent, each parent has at least one active brand (a brand with no EPA number is never dropped and matches only a size of its own parent, never another parent's brand: Sol, 2026-12-01), and one parent's active brands, compared as name plus EPA registration (both case-insensitive; the name trimmed, every space removed from the EPA number; a differently spelled name, such as `GenBlazer` for `Gen Blazer`, does not match, so fix the brand's spelling first), contain all of the other's (a same-named brand under another EPA number is a different product; live 2026-12-01: all 156 active brands carry an EPA number): shared → Player-only, and the split back Player-only → shared, are both allowed; unrelated chemicals are not. The amount is a whole number of containers ≥ 1 (no upper limit beyond free stock); quantity = containers × container size. Today's free stock on the source (`available − prebooked − active unexpired holds`, the hold writer's formula) must cover the quantity. Neither product may be on an in-progress cycle count. Each product's stock must equal its signed history (products with no history must have 0 stock), so the sweep stays clean. The target may be negative before the move; the preview shows it.
4. **Preview binding.** The preview returns both products' identity, units, brand lists, before/after stock, prebooked, holds, free stock, history row counts and (admins only) catalog costs and the estimated value change. The writer recomputes it under locks and refuses `STOCK_SPLIT_PREVIEW_CHANGED` unless identical, so intervening sales, holds, counts, catalog or brand edits are caught. A now-ineligible move raises its own reason; nothing is submitted automatically.
5. **Write, one transaction.** Lock order: both parents (ID order, `FOR UPDATE`, as `move_product_size`), both products (`FOR SHARE`), create the target's `Main Warehouse` row at 0 if missing, both stock rows (product ID order, `FOR UPDATE`). Then source −qty, target +qty, `transferred` rows −qty (`from_location`) and +qty (`to_location`) with notes "Split stock: N containers (Q unit) from A to B, lot L: reason", and the record row with both ledger IDs. Any error rolls everything back. Reason is required (trimmed, ≤ 1000); lot optional (trimmed, ≤ 100).
6. **Retries and races.** Key required. Same key + same actor + same inputs → the saved record (original receipt), no second move; same key with different inputs or actor → `IDEMPOTENCY_PAYLOAD_MISMATCH`. Concurrent identical retries wait on a key lock. Two different moves touching the same products serialize on row locks; the second sees a changed preview. Holds and orders lock the same source row, so free stock cannot be spent twice. After a lost response and reload, the product's split history shows the completed move and a new preview shows the new balances.
7. **History.** Both ledgers show the move; the record keeps who, when, containers, quantity, lot, reason, before/after balances and both ledger IDs. A correction is an ordinary split back, recorded the same way.

## Delivery

DB PR (migration, smoke, reverse SQL, docs) into `staging` first; screen PR after the DB is on staging. Both reach production only through the normal release.

## Proof cases (local migrated database, test data; screen on local Docker then staging)

- Admin splits 16 × 2.5 gal (40) from shared A (100) to Player-only B (no stock row): A 60, B 40, two `transferred` rows −40/+40 at Main Warehouse, one record row, sweep clean. Office does the same: allowed. Sales rep, driver, anon: refused before any stock is read.
- Replay with the same key returns the same record and writes nothing; same key with 17 containers or a different user is refused.
- 100 on hand, 70 prebooked, 10 held: 9 containers (22.5) refused, 8 (20) allowed.
- Neither brand list contains the other, different container size/unit/type, seed/each form, inactive target, source = target, 0 or fractional containers: each refused, nothing written.
- Open cycle count on either product: refused.
- Stock changed after the preview (a hold, a delivery): `STOCK_SPLIT_PREVIEW_CHANGED`, nothing written.
- Split back 16 from B to A: A 100, B 0 (B's brands are within A's). A pair where neither brand list contains the other: refused.
- Two sessions: a hold and a split racing on A; never both succeed beyond free stock.
- Browser: admin and Office see the button on a real size, preview, confirm, both stock cards and ledgers update; a sales rep sees no button; Office sees no costs.

## Open business decisions

None. Q7 is applied in both directions (one brand list contains the other) so Q4's split back works; reported to Mason.
