## 2026-12-02 — Split stock can still collide with a count created and finished at the same moment, or an order listing both sizes, and one must retry

**Severity:** LOW. **Area:** Inventory, Split stock (#2835). **Status:** OPEN (narrowed 2026-12-21; the rest of the original entry is fixed by `20270430120000_split_stock_lock_order_and_single_feed_line.sql`).
**Owner:** unassigned. **Tracked:** #2835, #2998.

Fixed from the split side: a split now takes the PO/stock lock (73492009) that PO receiving, field loads, job completion and the shared
stock-row locker already take, so those no longer deadlock with it or fail with a duplicate-row error; and it refuses
`STOCK_SPLIT_COUNT_OPEN` before locking stock rows, so a count being finished no longer deadlocks with it. Return cancel, tote fill and
delivery completion already lock stock rows in product-id order, the split's order.

Still open (cannot be fixed from the split side, which was the scope):
- Stock-count completion locks rows in stock-row-id order (the split uses product-id order). A count created and started completing between the split's early check and its row locks
  (the split's lock waits are capped at 5 s, then it answers "another stock change is in progress, try again") could still meet it; the check under the locks refuses it, but PostgreSQL may stop one side first.
- Order lines, quick deliveries and receiving a return lock stock rows in line order and do not take the PO/stock lock. An order or
  return listing both sizes, saved at the very moment of a split between them, can deadlock.
- Deleting a stock row only TRIES the PO/stock lock, so while a split runs it is refused with the "a purchase order is being saved" message; retry.
- The same idempotency key sent to a split and to a PO save at once can deadlock (the split takes its key lock before the PO/stock lock, as
  `receive_po_items` does; PO saves take them the other way round); only a client bug reuses a key across operations.
- A return that starts before a split and restocks after it keeps the earlier transaction timestamp, so cancelling it can wrongly refuse stock that arrived after the split (found by the Sol review; not caused by this change).
- Split screen (`ProductStockSplit.tsx`): reopening a split that another tab already settled can show a late target-list error beside the recovered receipt (found by the Sol review; not caused by this change).
- After this migration is applied, re-pin the `split_product_stock` entries in `scripts/db-invariant-sweeps/allowlist.json` (ungated-secdef-mutators contract; cost-exposure-review key).
Either way one side is stopped with "deadlock detected", nothing is saved by it, and the person retries. Follow-up: have those paths
lock in product-id order (supplier order, dispatch and counting code, owned elsewhere).
