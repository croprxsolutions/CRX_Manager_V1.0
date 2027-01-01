# New Delivery stock warning: behavior contract (2027-01-01)

## Outcome and authority

Staff scheduling a delivery from a chemical order see a true stock warning. Today the order's own reservation is
subtracted before its own load is compared, so 114 on hand, 80 held for this order and a 60 load warns "only 34".

- Warning only. Nothing is blocked, and no stock, reservation, order or delivery write changes. No SQL.
- Files: `src/lib/inventoryShortage.ts` (arithmetic), `src/lib/deliveryStockCheck.ts` (reads and wording),
  `src/pages/NewDelivery.tsx`, their tests. All reads use the caller's own
  row security. The page is for `admin` and `sales_rep`; both may read every row of `inventory`, `orders` and
  `order_items` (`20270405130000_m8_office_role.sql`, `orders_select`, `oitems_select`, `inventory_select`).

## Rules, per product (lines of one product are one need)

- **On hand** = sum of `inventory.quantity_available` over all locations, as today. No row counts as 0; negative stock counts as negative.
- **Live commitment** = `order_items.quantity_remaining` > 0 on orders that are `confirmed` or `partially_fulfilled`
  and not deleted: the same set the database's reservation invariant uses (`20261007150200` postflight).
  Read fresh together with the stock, never from the page's earlier load.
- **Held back** = what other live orders are still owed, plus any **unexplained reservation**: `quantity_prebooked`
  above what all live orders together are owed. This equals the larger of the pick list's rule (F15: reserved less this
  order's own) and the other orders' own needs. An old order that never recorded its reservation is therefore never
  handed stock reserved for someone else, and a leftover reservation is never offered. The message names the two apart.
- **Available** = on hand less held back, never below 0. Every other open order is assumed to get all it is owed;
  dates do not rank loads or orders.
- **This load needs** = its quantity plus what this order already has on other scheduled or in-progress loads
  (they leave from the same stock), by the same rows the server's cap counts (`create_delivery_with_items`). Lines the
  user removed still count their open loads while the product is on this load.
- **Warn short** when that need is above Available. With other open loads the message says the order's loads *together*
  are short. It gives on hand, what is held back, and stock by location when it sits in more than one. Stock is a
  company-wide total, as today.
- **Load covered, order not:** when the loads fit but the order's whole undelivered quantity (open loads already inside
  it) does not, the line says the load is covered and how much the whole order is short.
- A product with a zero quantity on this load gives no line.

## Timing and failure

- Stock, live commitments and this order's open loads are read together. They are separate requests, so a change landing
  between them can show for one look. Accepted: the warning decides nothing.
- While the check runs the page says "Checking stock…", so silence never reads as enough stock. Saving never waits.
- A late answer for an earlier order or product set is ignored.
- While a new order's stock is being read, no warning from the previous one stays on screen.
- A failed read, or one that returns no list, says stock could not be checked; it never looks like "enough stock". The same
  applies when a figure is not a number, or the order is no longer live for a product on the page.
- Editing quantities recalculates at once from the figures read for that order; changing the order reads again.

## Proof cases

1. 114 on hand, 80 reserved for this order, load 60: no warning.
2. 41.5 on hand, 45 reserved for this order, load 45: short 3.5. Load 40: covered, rest of order short 3.5.
3. 114 on hand, 130 reserved (80 ours, 50 other), load 80: 64 available, short 16.
4. Ours never recorded: 90 on hand, 50 reserved (all another order's), ours 50, load 50: 40 available, short 10.
5. Two lines of one product are added together; 20 on another load of this order is added to the need.
6. Cancelled, voided, fulfilled or deleted orders are owed nothing; 90 reserved with 50 owed keeps the extra 40 back.
7. No inventory row: whole need short. Two locations: totals plus a per-location breakdown.
8. Slow answer for order A after switching to order B: only B's result shows. Failed read: "could not be checked".

## Open business decisions

None. Known-issue 17 asked whether to add back this load or the whole order. Mason's request of 2027-01-01 settles it:
follow the pick list, keep protecting other orders and open loads, and tell the load and the whole order apart.
Expected purchase orders are not counted, as today.

## Challenge

Astra (`gpt-6.3-astra`, high), 2027-01-01: 46 findings.

- **Taken into the contract:** combined-loads wording (02, 03), unexplained reservations named apart (05, 24, 29, 46),
  a reachable legacy case (07), exact formulas (08), decimal tolerance (13), complete paged reads (19), a live-order
  cross-check (20, 33), removed lines (09, 27), open loads re-read with stock (31), one request generation per order
  load (34), recalculating on edit without reading again (35, 36), a visible pending state (37), a failed check never
  blocks saving (39), "no inventory record" (22).
- **Settled by the request or today's behavior:** 01, 04, 06, 10, 12 (negative stock counts as negative), 21.
- **Answered by evidence:** 11 (one stock unit per product, `INVENTORY_RULES.md`); 14 (the reservation set,
  `20261007150200`, and the `prebooked_inventory` check in `reconciliation.ts`); 15, 16 (the server cap counts open
  loads without a `deleted_at` test, so this page does too); 17, 18 (policies above, proven on screen as both roles);
  26 (`delivery_items.order_item_id` is NOT NULL); 23, 25, 28 (no lifecycle write changes here).
- **Accepted limits:** 30 (no shared snapshot), 32 (stock is read when the order loads, not on a timer), 38 (a stalled
  read keeps saying "Checking stock…"), 40 (nothing is read again after a save), 44.
- **Proof and rollback:** 41 to 43 are in the proof cases; 45: revert the PR, nothing stored changes.
