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
   (`NOT_AUTHORIZED`), refuses unless `current_cost = 0` exactly (`NO_COST_ITEM_COST_NOT_ZERO`),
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
   quote/order/invoice line (`_enforce_below_cost_line` refuses `PRICE_FIXED_AT_ZERO`). With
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
   no below-cost prompt. Same at price $0.50 → `PRICE_FIXED_AT_ZERO` on every path.
2. Unmarked $0 product and NULL-cost product: every path above still refuses exactly as today.
3. Rep calling `mark_product_no_cost_item` → `NOT_AUTHORIZED`; admin with cost $0.01 →
   `NO_COST_ITEM_COST_NOT_ZERO`; admin with $0 → marked, record (actor, time, reason) on the product row; repeat key → same result.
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

## M5 and targeted re-check settlement (2026-12-21)
- **M5 (Mason, 2026-12-21, "Ship $0-price-only first"):** A1 ships with the interim rule (a no-cost item
  is sold only at $0, so it can never earn commission); chargeability arrives with A2. This is Mason's
  deliberate, temporary narrowing of M4, not a contradiction (re-check 1–5, 66 → DECISION, answered).
- Re-check (Astra gpt-6.3-astra high, FINDINGS 68) settled as follows; the build follows these, which
  override the earlier sections where they differ:
  - **Eligibility (6, 18–27, 67, accepted):** `mark_product_no_cost_item` also refuses
    (`NO_COST_ITEM_HAS_HISTORY`) a product with any quote line, quote version snapshot mention, order line,
    invoice line, blend-ticket product, job chemical line, PO line, supplier price observation or
    reservation. Every line of a marked product is therefore written after marking. Water: 0 of each
    (read-only checks 2026-12-21). This removes every historical-cost case.
  - **Constraint (7, 9, 10, accepted):** `CHECK (NOT no_cost_item OR current_cost IS NOT DISTINCT FROM 0)`,
    plus a BEFORE UPDATE trigger that raises a readable `NO_COST_ITEM_COST_LOCKED` (staff create a new product)
    before the CHECK. The governed pricing path writes the cost-basis row and `current_cost` in one
    transaction, so a positive basis for a marked product rolls back whole.
  - **Insert / unmark (8, 13, accepted):** BEFORE INSERT refuses `no_cost_item = true`; BEFORE UPDATE refuses
    true→false and allows false→true only inside the marking RPC. New sizes and copies start unmarked.
  - **One enforcement point (28–32, 35, accepted):** at the TOP of `_enforce_below_cost_line`, before every
    early return, for a product line whose product is marked: price must be exactly $0 and any stored
    extended/total amount $0 (`PRICE_FIXED_AT_ZERO`), and every stored cost field is set to 0
    (quote `cost_at_quote_cents`/`current_cost`, order `cost_per_unit`/`cost_at_time_cents`, invoice
    `cost_cents`). Covers rush pending lines, invoice descendants, conversion and draw copies, all writers.
    The quote snapshot trigger runs first and stamps 0 for a marked product.
  - **Rounding (33, 34, 36):** a marked product's cost is exactly 0 by CHECK and price exactly 0 by the rule,
    so no fractional or rounding path exists for its lines; fractional checks for other products unchanged.
  - **Visibility (56, 61, accepted):** the column gets no browser SELECT grant (cost columns are already
    column-restricted); admins read it through `get_admin_cost_fields('products')`, which gains `no_cost_item`.
  - **Inventory (57–59, accepted):** valuation needs known-zero vs unknown only for admins; one shared
    classification in `inventoryValue.ts` used by both the row label and the total; a marked product's
    value is 0 regardless of any supplied row value. Stock split keeps its current policy (63: technical,
    moves already allowed; value shown as today).
  - **Marking RPC (62, 65):** requires a typed reason (stored on the product row), confirm names product and
    size and says "permanent: cost stays $0, sold at $0 until charging is enabled, a real cost needs a new
    product". Idempotent per key; same key for another product refused; concurrent marks serialize on the
    row lock; already-marked returns success without writing again.
  - **Timing (64):** marking takes the product row lock and the history check in one transaction; a quote
    or duplicate that read the product unmarked just refuses as today (no wrong money possible either way).
  - **Commission (46–55):** moot for A1 (profit is always $0 under M5); carried to the A2 contract with
    Astra's two-table definition (eligible vs actual profit) as its starting point.
  - **Delivery (65):** one PR, DB + screens; migration applied before the screens deploy; rollback is
    forward-only once a product is marked (relaxed checks stay).

## Build-time scope note (2026-12-21)
- Inventory valuation (design step 4) is **deferred** to a follow-up: a marked product's stock still shows as
  "no cost, value unknown" on Inventory and Reports instead of "$0". The dollar total is identical either way
  ($0 adds nothing); only the "value unknown" count is one higher. Doing it right needs the flag in the
  Reports inventory RPC (admin-only), which is out of this PR's smallest change. Tracked in known-issues.d.

## Review fixes (2026-12-21, before Luna)

Reviewer agents (rls-security, migration-drift, compliance, types) found no BLOCKER and one HIGH. Settled:
- **HIGH, prices:** a marked product's tier prices are held at exactly $0 and per-acre prices at $0 or blank
  (CHECK `products_no_cost_item_price_zero`, guard `NO_COST_ITEM_PRICE_LOCKED`); marking refuses a product
  whose prices are not $0 (`NO_COST_ITEM_PRICE_NOT_ZERO`). Every new code has a plain-words screen message.
- **Race:** `_enforce_below_cost_line` re-checks the price after its FOR SHARE product read, so a line saved
  while the mark commits is still held to $0.
- **Record:** the mark's actor, time and reason live on the product row (required by CHECK, permanent by the
  guard). No activity-feed row: sales reps read the feed, and the mark tells a product's exact cost.
- **Eligibility:** reservations (`inventory_holds`) added to the history check. Stock, cost-history and
  catalog-pricing tables carry no sale cost and stay outside it; inventory value is its own known issue.
- **Residual (LOW, accepted):** writers that never lock the product (purchase orders, receiving, supplier
  prices, job chemicals, blend tickets) can commit beside a mark; admin-only, one product at a time, and none
  carries a sale price. The below-cost triggers run only on their column lists; no browser role can write the
  other price or cost columns, and every RPC price update sets `price_per_unit`.
- **Screen:** the cost button and tier price fields are locked for a marked product; the mark uses the kit
  ReasonModal with a question title naming the product and size.

## Pre-staging apply review round 1 (2026-12-21): 3 HIGH, fixed

- **H1, history race:** the mark now holds the product `FOR UPDATE`, which conflicts with the `FOR KEY SHARE`
  every foreign-key insert takes; a pointing record mid-insert is waited for and then seen by the history check.
- **H2, demoted admin:** after the product lock the mark re-reads and holds (`FOR SHARE`) the caller's active
  admin profile, so a demotion during the wait refuses the mark.
- **H3, disclosure:** the rep-facing refusal is now `PRICE_FIXED_AT_ZERO` (price rule only, never the mark or
  cost). What remains is inherent to M5: a line that saves at $0 without a below-cost refusal implies a $0 cost.
- **Coverage:** new trigger `zzzz_crx_no_cost_item_line` (last BEFORE trigger on quote, order and invoice
  lines) runs on every insert and update, reads the mark under `FOR KEY SHARE` (waits out a mark in progress),
  refuses a non-zero price and puts every cost field back to $0. Only marked products are affected.

## Pre-staging apply review round 2 (2026-12-21)

- **H1, pricing history:** marking also refuses a product whose `cost_history` ever records a cost or tier price
  other than $0 (a product priced at $0 from the start, like water, stays eligible).
- **H2, $0 cost inference (repeat of round 1 H3):** Mason accepted it (decision log
  `2026-12-21-no-cost-item-rep-sees-zero-cost.md`); inherent to M5. Only that inference is accepted.

## Pre-staging apply review round 3 (2026-12-21)

- **H1, per-acre price:** the line trigger also holds `quote_items.price_per_acre`, `order_items.suggested_price`
  and `invoice_items.quoted_price_cents` at $0 (`invoice_items.rate_per_acre` is an application rate, not a
  price). Proven: a units line stores no per-acre price; a rate line with one is refused.
- **Verification asked:** marking also refuses a product with a non-zero `product_cost_basis` (or pending
  change row) cost, even with its catalog history gone. Proven.

## Pre-staging apply review round 4 (2026-12-21): stop rule, Mason decided

- **H2, archived invoices** was the third round the eligibility check drew a new HIGH (rounds 1, 2, 4), so the
  stop rule applied. Mason chose "only when created new": `products.no_cost_eligible` (false for every existing
  product, default true for new ones, false for good at the first cost or price above $0; the guard refuses
  turning it back on). Marking refuses `NO_COST_ITEM_NOT_NEW` otherwise. Decision log:
  `2026-12-21-no-cost-items-only-new-products.md`. Water: Mason turns off today's product and adds a new one.
- **H1, spray jobs:** `zzzz_crx_no_cost_item_line` also runs on `job_chemicals`: a priced line of a marked product
  is refused at save and its cost per unit is $0.

## Pre-staging apply review round 5 (2026-12-21)

- **H1, spray-job cost:** a marked product's job chemical line with a cost above $0 is refused
  (`NO_COST_ITEM_COST_LOCKED`) instead of being zeroed after `save_job` totals the job.
- **H2, removed draft PO line:** the history check also reads `purchase_order_item_cost_changes` and
  `supplier_price_import_rows`. Proven with a kept purchase-cost record.
- Mason approved rounds past 5 (decision log `2026-12-21-no-cost-item-review-round-6.md`).

## Pre-staging apply review round 6 (2026-12-21)

- **H1, blend recipes:** the history check also reads `blend_recipe_items` (recipes can carry their own price).
- **H2, blend-ticket billing:** out of scope by Mason's decision (decision log
  `2026-12-21-no-cost-item-blend-tickets-later.md`; known issue `2026-12-21-no-cost-item-blend-tickets.md`): a
  blend ticket with a no-cost item is refused safely until a follow-up teaches blend invoice billing (orders from blend tickets are
  already disabled for every product).

## Pre-staging apply review round 7 (2026-12-21)

- **H1, history that vanishes (moved or deleted draft lines):** eligibility now ends at the source.
  `zzzz_crx_end_no_cost_eligibility` (AFTER INSERT or product change) on 25 sale, purchase, stock, job, blend,
  rebate, pricing-evidence and approval tables turns `no_cost_eligible` off for good the first time any record
  points at an unmarked product. Product setup (inventory row, supplier links, label drafts, pricing at $0) does
  not. Proven with a spray-job line added then deleted.
- **H2, whitespace reason:** the RPC trims every kind of whitespace and the CHECK needs a visible character.

## Pre-staging apply review round 8 (2026-12-21)

- **H1, Split Billing:** out of scope by Mason's decision (decision log
  `2026-12-21-no-cost-item-split-billing-later.md`; known issue `2026-12-21-no-cost-item-split-billing.md`). It and
  any other billing path that refuses a no-cost item safely join the blend-ticket follow-up; a path that would bill,
  charge or pay on one wrongly still blocks this release.
- **H2, stock counts:** `cycle_count_items` now ends eligibility, proven with a finished count that found no
  difference. A sweep of every product-linked table added `delivery_remainders`, `field_load_inputs`,
  `rebate_programs` and `tote_fills` (both product columns). The postflight now refuses the migration if any table
  pointing at a product neither ends eligibility nor is named as product setup, a pricing record or line detail.

## Pre-staging apply review round 9 (2026-12-21)

- **H1, invisible reason:** the RPC and the CHECK need a letter or digit in the reason.
- **H2, MSRP:** `msrp_cents` was the one price column on `products` the guard did not read. Any MSRP above $0 now ends
  eligibility for good, and a marked product's MSRP stays blank or $0 (field locked on the product page).

## Luna round 2 (2026-12-21, head 948f59d10d)

- **MED, purchase orders:** a marked product could be bought at a real cost that its locked $0 cost never shows. The
  line guard now also covers `purchase_order_items`: any cost above $0 is refused (M3: a real cost is a new product).
- **MED, reverse script:** refuted as a failure (the prover runs the script; dropping the column drops the CHECK), but
  the CHECK is now dropped by name.
- **Screen check:** the quote screen showed the raw `PRICE_FIXED_AT_ZERO:<id>`; it now names the product.

## PR review (2026-12-22, PR #4341)

- **Taha, LOW, one transaction:** the migration and its reverse script now set a 5-second lock timeout and refuse to run
  statement by statement, so a failure partway cannot leave the database half changed.
- **Sol's minor notes, fixed in the same round:** a reason over 500 characters is refused instead of cut; the reverse script
  locks `products` before it checks for marks; ending eligibility moves `updated_at`; the coverage check names every
  `product_` table; the panel reports success only when the reply confirms this product, and otherwise names it.
- **Pre-staging review 12, H1:** naming each `product_` table showed that `product_stock_splits` had been skipped; it now ends
  eligibility for both products, like a tote fill.
- **Accepted:** two simultaneous first saves of the same new products can deadlock; one needs a retry.

## Sol round 3 (2026-12-22)

- **HIGH, stock moved into a no-cost item:** Office could split paid stock into a marked product, so its inventory value
  disappeared and it could be sold at $0. A stock split or tote fill between a marked product and any other product is now
  refused, both ways (`STOCK_SPLIT_NOT_ALLOWED`, `TOTE_FILL_NOT_ALLOWED`). The message does not name the mark.
- Also: the rollback script stops on any refusal and refuses over a later version of a function it restores; the reason
  box counts characters as the database does.
