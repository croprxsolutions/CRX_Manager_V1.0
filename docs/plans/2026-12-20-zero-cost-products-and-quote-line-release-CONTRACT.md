# Behavior contract: "No cost item" products ($0 cost)

Date: 2026-12-21. Read at `origin/staging` a5794d66e6 and live production (read-only).
Scope: **Part A only** ($0-cost products). The quote-save `QUOTE_ITEM_AMBIGUOUS_COST` fix (Part B) is a
separate, later contract (Mason, 2026-12-21: "$0 cost first"); its first draft was returned by the cold
challenge (160 findings) and is not carried here.

Trigger: Mason could not quote "Water - De-Chlorinated" (product `38fe6c9c…`, cost $0.00):
`COST_BASIS_REQUIRED`. Mason: "enable a $0 cost basis on products".

## Facts (with source)

- F1. Live: 804 active products; 7 NULL cost, 1 at $0.00 (water). (read-only query, 2026-12-21)
- F2. Live: **no** quote, order or invoice line has ever stored a $0 cost, and no line of any kind uses
  the water product (quote_items 0 / NULL cents: 0; order_items $0: 0; invoice product lines $0: 0).
  So there is no legacy $0 line to interpret.
- F3. Water's $0 was set the governed way: `product_cost_basis` row `manual_override`, 0 cents, reason
  "Water is free to customers (Mason)", by an admin through the product page.
- F4. Browser roles hold no column UPDATE grant on `products`; products are written only through
  SECURITY DEFINER RPCs (`apply_product_setup` → `_apply_product_setup_update`,
  `apply_product_pricing_change_set`, `_copy_parent_to_size`, `_insert_parent_size`, label/rate/metadata
  RPCs). Only `apply_product_pricing_change_set` writes `current_cost`. (live `pg_proc` scan)
- F5. Today "$0 cost" is refused as "no cost entered" at: `_snapshot_quote_item_cost`,
  `_enforce_below_cost_line` (`COST_BASIS_REQUIRED` for quote/order/invoice product lines),
  `_convert_quote_to_order_owner_impl`, `_draw_down_quote_below_cost_impl_20260810`,
  `_duplicate_quote_below_cost_impl_20260810`, `_restore_quote_version_owner_impl`,
  `_job_transfer_line_price_20270207` (`JOB_LINE_COST_MISSING`). Valuation treats $0 as unknown:
  `_product_stock_split_preview`, `src/lib/inventoryValue.ts`, `ProductStockSplit.tsx`.
  `create_invoice_from_blend_ticket` only warns about $0-priced lines of products with cost > 0, which
  is already right for a no-cost item.
- F6. Order/invoice "kept cost" fallbacks (`_enforce_below_cost_line`) treat a $0 dollar cost as missing
  and fall back to the cents snapshot, then today's cost. For a no-cost item today's cost is always $0,
  so every fallback lands on $0, the same number that is stored.
- F7. Commission = % of profit (`compute_commission_amount`); a no-cost line's profit is its full revenue.
  Commission paths: see "Commission" below (mapped separately).

## Mason's decisions

- M1 (2026-12-21): an admin marks a product **"No cost item"**; only marked products may carry $0.
- M2 (2026-12-21): **admins only** may mark it.
- M3 (2026-12-21): the mark is **permanent**: once marked, cost stays $0 and the mark cannot be removed;
  a product that later has a real cost is added as a new product.
- M4 (2026-12-21): **a no-cost item never earns commission**, and it stays **chargeable** (any price ≥ $0),
  even though that means changing the commission math (Mason chose this over "always free").
- Established: cost is admin-only (2026-10-15); below cost needs an admin (2026-11-22).

## Outcome

A marked product can be quoted, converted, drawn, duplicated, restored, ordered, invoiced (order, job
transfer / field app, blend ticket) at $0 cost. Its lines store $0 cost; any price ≥ $0 is never below
cost; its profit never counts toward commission. A NULL cost, or $0 on an unmarked product, is refused
exactly as today.

## Design (smallest change)

1. Column `products.no_cost_item boolean NOT NULL DEFAULT false`.
   - `CHECK (NOT no_cost_item OR current_cost = 0)`: a marked product's cost can never move off $0, on
     any write path (F4), with no per-RPC edits.
   - BEFORE UPDATE trigger: `OLD.no_cost_item AND NOT NEW.no_cost_item` → `NO_COST_ITEM_PERMANENT`.
     Marking (false → true) is allowed only inside the new RPC (transaction-local setting, the same
     pattern as `crx.quote_cost_snapshot_passthrough`); any other write that flips it is refused.
2. RPC `mark_product_no_cost_item(p_product_id uuid, p_idempotency_key text DEFAULT NULL)`,
   SECURITY DEFINER, `search_path = public, pg_temp`, EXECUTE to `authenticated` only, refuses non-admin
   (`INSUFFICIENT_ROLE`), refuses unless `current_cost = 0` exactly (`NO_COST_ITEM_COST_NOT_ZERO`),
   locks the product row, idempotent (same key → same result; already marked → returns marked), writes
   `logActivity`-equivalent activity row (actor, product, time).
3. One SQL helper `_is_no_cost_item(p_product_id uuid) RETURNS boolean` (STABLE, reads the flag).
   Each F5 refusal accepts **exactly 0** when the product is marked; NULL, negative, non-finite,
   fractional cents and $0-unmarked keep today's refusals. In `_enforce_below_cost_line` the flag is
   read in the same `SELECT … FOR SHARE` as `current_cost` (one consistent read).
4. Valuation: `_product_stock_split_preview`, `inventoryValue.ts`, `ProductStockSplit.tsx` count a marked
   product at $0 (known), not "no cost". Readers need the flag (add it to the product select).
5. Products page (admin only): "No cost item" shown on the product; a "Mark as no-cost item" action,
   offered only when cost is $0.00, with a confirm that says it is permanent. Reps see nothing new.
6. **Interim price rule (until Part A2 lands):** a marked product's line must have price $0.00 on every
   quote/order/invoice line (`_enforce_below_cost_line` refuses `NO_COST_ITEM_PRICE_MUST_BE_ZERO`). With
   price $0 its profit is $0, so it can never earn commission (M4) before the commission change exists.
   Water is free to customers today (F3), so this blocks nothing real. Part A2 lifts it.
7. Water gets marked by Mason on the screen **after** the whole change is live (no data migration).

## State and failure
- Existing rows: none affected (F2). No backfill.
- Timing: the mark RPC locks the product row; the CHECK makes a concurrent pricing change that sets a
  non-zero cost on a marked product fail. A quote save that read the product before marking simply sees
  it unmarked and refuses as today.
- Undo: none by design (M3). A mistaken mark = keep it inactive and create a new product.
- Rollout: DB PR first (column default false, helper, relaxed checks only for marked products; deployed
  screens unaffected since nothing is marked). Screen PR after DB is live. Rollback: forward-only; once a
  product is marked and used, the relaxed checks must stay (reverting would strand those lines).

## Proof cases (local migrated DB / real screen; never production data)
1. Marked water at price $0: quote save, sent-quote save, convert, draw, duplicate, restore, order edit,
   invoice from order, job transfer invoice, blend-ticket invoice all succeed; every line stores 0 cost;
   no below-cost prompt. Same at price $0.50 → `NO_COST_ITEM_PRICE_MUST_BE_ZERO` on every path.
2. Unmarked $0 product and NULL-cost product: every path above still refuses exactly as today.
3. Rep calling `mark_product_no_cost_item` → `INSUFFICIENT_ROLE`; admin with cost $0.01 →
   `NO_COST_ITEM_COST_NOT_ZERO`; admin with $0 → marked, activity row written; repeat key → same result.
4. Pricing change setting a marked product's cost to $1.00 → refused (CHECK); un-marking via any RPC → refused.
5. Direct PostgREST UPDATE of `no_cost_item` by rep and admin → denied (no grant).
6. Commission: order with a $10 normal line (profit $4) + water at $0 × 100 → commission rows equal the
   same order without water, on create, edit, post and settle.
7. Inventory page and stock split show water's stock at $0 value, not counted as "no cost".
8. Real screen: admin marks water; rep builds and saves a quote with water; converts; invoices.

## Part A2 (separate PR, later): commission exclusion
Mapped 2026-12-21 (read-only): commission is % of one profit number per order (`orders.total_profit`) or
per job invoice. Exclusion points: `_insert_commissions_for_order`, `_order_commission_base_20270306`,
`_settle_order_commission_20270306`, `_update_order_items_impl`, `_close_undelivered_order_remainder_20260718`,
`_insert_commissions_for_job`, `_save_invoice_lineage_unaware_impl_20260827`, via one shared helper; P&L
reads stored rows and follows. All are Taha's billing lane: per ship.md › Taha's PRs the rule goes to
Mason and Taha as a decision before code, and the PR needs Taha's Approve. A2 then lifts the interim
price rule.

## Delivery
- PR A1 (this contract minus A2): one migration + Products/inventory screens. Sol-listed. Touches
  Taha-lane functions (`_enforce_below_cost_line`, convert, draw, job transfer pricing) → his review
  before merge.
