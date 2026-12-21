# Behavior contract: $0-cost products + quote save "ambiguous cost" fix

Date: 2026-12-20. Read at `origin/staging` a5794d66e6 and live production (read-only).
Trigger: Mason could not save a live quote tonight (Q-2026-0019/0020 era): first
`COST_BASIS_REQUIRED:38fe6c9c…` ("Water - De-Chlorinated", cost $0.00), then
`QUOTE_ITEM_AMBIGUOUS_COST` on every retry, including after a reload.
Mason: "enable a $0 cost basis on products, fold that in and do the fix".

## Facts (with source)

- F1. Live: 804 active products; 7 have NULL cost, 1 has $0.00 (the water product, created
  2026-12-21 02:34 UTC with a governed cost-basis row at 0). (read-only query)
- F2. Today "$0 cost" means "no cost entered" everywhere money is judged:
  - `_snapshot_quote_item_cost` refuses `cost_at_quote_cents <= 0` ("Unknown/non-positive money is
    never converted into a real zero-cost basis").
  - `_enforce_below_cost_line` refuses `products.current_cost <= 0` (`COST_BASIS_REQUIRED`) for quote,
    order and invoice product lines.
  - `_convert_quote_to_order_owner_impl`, `_draw_down_quote_below_cost_impl_20260810`,
    `_duplicate_quote_below_cost_impl_20260810`, `_restore_quote_version_owner_impl` each refuse cost <= 0.
  - Order edit (A1 kept cost) and save_invoice treat a $0 `cost_per_unit` as "missing" and fall back to
    the cents snapshot, then today's cost (`_enforce_below_cost_line`, Taha 2026-12-01 Q-B, Final Sol HIGH 1).
  - `calculate_prices_from_margin` skips price derivation when cost <= 0.
  - Screen: `src/lib/inventoryValue.ts` counts zero-cost stock as "no cost, value unknown";
    `ProductStockSplit.tsx` the same.
- F3. `QUOTE_ITEM_AMBIGUOUS_COST` (a) in `_save_quote_below_cost_impl_20260810` fires when a save has
  2+ id-less lines of product X AND at least one saved line of X that the save did not name. The
  current QuoteBuilder names every saved line it still shows (`savedLineIdFor`), and drops the id of a
  line switched to another product (`pickQuoteProduct`). So the unnamed saved line is one the user
  **deleted or switched away**, and the 2+ id-less lines are **new or switched-in** lines. Reload cannot
  clear it, because redoing the same edit rebuilds the same payload (live edge logs: four identical
  20,866-byte payloads at 04:41–04:47 UTC, before and after the reload).
- F4. The fallback exists for old bundles that send no ids; the earlier caller flag "I send ids" was
  rejected because a rep could set it, omit ids, and re-stamp unchanged lines at today's (lower) cost.

## Established decisions

- D1. A1 (Mason 2026-11-25): "An edit never re-costs a line, including the edited line. Only a new
  product line or a product swap takes today's cost."
- D2. Cost is admin-only (Mason 2026-10-15). Below cost needs an admin (Mason 2026-11-22).

## Outcome

1. A product an admin deliberately marks as **"no cost item"** can carry a $0.00 cost and be quoted,
   converted, drawn, duplicated, restored, ordered and invoiced. Its lines record $0 cost; price $0 or
   more is never "below cost". A NULL cost, or a $0 cost on a product NOT marked, is refused exactly as today.
   (Pending decision Q1/Q2.)
2. A quote save that deletes (or switches away) a saved line of product X and adds two or more new lines
   of X in the same save succeeds: the deleted lines are deleted, the new lines take today's cost (D1).

## Design (smallest change)

### Part A: $0-cost products
- New column `products.zero_cost_ok boolean NOT NULL DEFAULT false`. Only an admin can set it, through
  the existing governed product pricing path (`apply_product_pricing_change_set`); browser roles get no
  column UPDATE grant. History: the change is logged with the existing product pricing audit.
- One helper `_cost_cents_is_real(p_cost_cents bigint, p_product_id uuid) RETURNS boolean`:
  `cost > 0 OR (cost = 0 AND products.zero_cost_ok)`. Every refusal listed in F2 (SQL) uses it instead
  of `> 0`. Order/invoice "kept cost" fallbacks: a flagged product's stored $0 is real, not missing.
- Unflagging a product whose cost is $0 is refused while its cost is $0 (set a cost first).
- Screen: Products page shows/edits the flag (admin only) beside cost; inventory value counts a flagged
  $0 product as value $0, not "unknown". QuoteBuilder needs no change for Part A.
- The water product gets flagged by Mason through the screen after deploy (not by a data migration).

### Part B: release deleted lines explicitly
- QuoteBuilder sends `released_item_ids`: the saved line ids it held at load/last save that this save
  no longer names (deleted lines and lines switched to another product).
- `save_quote` accepts it; each id must be a line of THIS quote (else `QUOTE_ITEM_ID_INVALID`); released
  ids are marked consumed before the fallback, so they are never inherited by an id-less line. An id both
  named and released is refused. Old bundles send nothing: behavior unchanged.
- No new power: releasing a line equals deleting it, which a caller may already do and then re-add the
  product at today's cost in a second save. Released lines keep every existing delete guard (drawn /
  ordered line stamps, deferred FK).

## State and failure
- Existing rows: no row changes. All past lines with cost > 0 are unaffected. Order/invoice lines with
  $0 dollar cost and a cents snapshot keep today's fallback unless the product is flagged.
- Timing: idempotency key and row-version checks of save_quote unchanged; a stale page still gets the
  existing stale-save refusal.
- Rollout: DB PR first (compatible with deployed screen: new param optional, flag default false). Screen
  PR after the DB is live.

## Proof cases (local migrated DB / real screen, never production data)
1. Flagged $0 product: quote save, convert, draw, duplicate, restore succeed; lines store 0 cents.
2. Unflagged $0 product and NULL-cost product: every path above still refuses `COST_BASIS_REQUIRED`.
3. Rep cannot set `zero_cost_ok` (RPC and direct PostgREST UPDATE denied); admin can.
4. Unflag while cost is $0 → refused.
5. Order edit of a flagged $0 line keeps $0 and is not judged below cost at price $0.
6. Invoice from that order line: cost 0, not below cost; Reports/inventory show $0 value, not "unknown".
7. Save with line X(saved) deleted + 2 new X lines + `released_item_ids=[X]` → succeeds; new lines take
   today's cost; X line gone. Same payload without `released_item_ids` → still `QUOTE_ITEM_AMBIGUOUS_COST`.
8. `released_item_ids` with another quote's line id → `QUOTE_ITEM_ID_INVALID`; id both named and released → refused.
9. Releasing a drawn/ordered line → same refusal as deleting it today.
10. Real screen: reproduce tonight's edit (delete a saved line, add two lines of that product) → saves.

## Open business decisions
- Q1. What makes a $0 cost real? (a) Admin marks the product "no cost item" (recommended: a forgotten
  cost can never quote at 100% margin). (b) Any $0 cost counts (simpler; a product with a cost left at
  $0 by mistake would quote, order and pay commission at full margin).
- Q2. Who can mark it: admins only (recommended, matches cost is admin-only) or admins and reps.

## Mason's answers (2026-12-21)
- Q1: **(a)** an admin marks the product "no cost item"; only marked products may carry $0.
- Q2: **admins only**.

## Cold challenge (Astra gpt-6.3-astra, high, 2026-12-21): FINDINGS 160 — contract returned for revision
Main themes, to settle before any code:
- Split into two independent PRs (Part A $0 cost, Part B quote line identity), each with its own proofs.
- Part A: a booked $0 line must stay valid after the product flag or cost later changes (store the
  authorization with the line/decision, do not re-read a mutable flag); stored cost and judged cost must
  be the same number on every path; order/invoice "0 means missing" fallbacks; inventory value; rollback
  that keeps honoring already-booked $0 lines. New DECISIONs raised: commission on full-margin revenue,
  price setting for a $0 product, what happens when a marked product later gets a real cost.
- Part B: diagnosis not yet proven against the real failing payload (UNVERIFIED); a release list can
  re-open the rejected "omit ids to re-cost at today's price" hole and remove sent-price protection;
  drawn/billed and job-locked lines; switch-away-then-back and section deletion. Needs redesign
  (candidate: committed saved-line baseline with complete identity accounting).
Full output: session scratchpad `astra/out.txt` (not committed; public repo).
