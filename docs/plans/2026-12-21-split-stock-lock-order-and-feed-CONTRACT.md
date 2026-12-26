# Split stock: fewer lock collisions and one feed line: behavior contract

Read at `origin/staging` c05d341a61. Live bodies read read-only on 2026-12-21. Builds on
`docs/plans/2026-12-01-split-stock-real-products-CONTRACT.md` (who may split, the preview hash, replay by key, the
re-check after the locks, the reconciliation check and the strict reversal block are all unchanged).
Known issues: `2026-12-02-split-stock-lock-order-retry.md` (removed 2026-12-23, now issue #3378, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/manual/known-issues.d/2026-12-02-split-stock-lock-order-retry.md)), `2026-12-10-split-stock-feed-double-line.md`.

## Facts (live, read-only)

- `split_product_stock` live source md5 = `a6c8232776b3335772969b49b4de938d`, equal to the body in
  `20270416060000_product_stock_split.sql`; no later migration re-emits it.
- `trg_inventory_significant_change` is live as `SECURITY DEFINER`, `search_path = public, pg_temp`, and writes the generic
  `inventory_adjusted` line only when `auth.uid()` is set. Its trigger is `AFTER UPDATE ... WHEN quantity changed`. The 2026-02
  migration differs from live; the live body (source md5 `665ca8d7ca73f458de8da7649c384d0b`) is in the schema baseline, so the new migration re-emits the LIVE body plus the skip and refuses to run if either live body has drifted.
- Lock orders that really exist today (all Main Warehouse stock rows):

| Path | Order | Collides with split today? |
|---|---|---|
| Split | idempotency locks, parents, products, INSERT target row if missing, then both rows by product id | n/a |
| PO receiving (`receive_po_items`), PO reversal, PO cancel/close, field loads, job completion, application-record reversal, the shared `_lock_inventory_stock_keys` | take advisory lock 73492009 FIRST, then rows (receiving in PO-line order; the shared locker existing rows first, then creates missing ones) | YES: the split does not take 73492009, so it interleaves with them |
| Count completion (`complete_cycle_count`) | locks the count's rows in inventory-row-id (stock-row) order, then the impl updates them | YES (split locks by product id; the two orders differ whenever row ids and product ids rank differently) |
| Return cancel, tote fill/reverse, count reversal and return/receipt guards | rows by product id | No: same order as the split |
| Receiving a return | rows in return-line order, no 73492009 | Yes, only for a return holding both sizes; not fixable from the split side |
| Deliveries | product id order (per the shared-locker comment) | No |
| Order lines, quick delivery | one row at a time in line order | Yes, but only for an order holding both sizes; not fixable from the split side |
| Adjustments, holds | one row | No |

## Smallest change

1. **Take the existing PO/stock advisory lock 73492009** after the split's own key locks (as `receive_po_items` does, so a same-key
   call to another operation still cannot deadlock) and after locking the parents (so a split waiting on a brand edit does not hold
   the global lock while it waits). This is the lock every receiving, load and completion path already takes before touching stock rows, so waiting on
   it serializes the split with those paths instead of interleaving. No new lock is invented; the cost is that a split waits
   for an in-flight receipt or job completion (short) and the reverse; while it waits for the products, stock rows or profile row it
   holds the global lock, so a long-held stock row would queue PO saves and receiving behind it (same people, same short windows; a 5-second `lock_timeout` on each of the split's own lock waits (several waits can stack, bounded by the 8 s statement timeout) (restored afterwards) turns that into a named, retryable `STOCK_SPLIT_BUSY` (55P03) refusal. This is the one new timer; the reason is that the split holds the global lock while it waits (Astra cold challenge, HIGH), so without it a split stuck behind a long stock change would queue receiving and job completion. It adds no retry loop.
   A stock-row delete that only TRIES the lock now says a purchase order is being saved while a split runs; it is refused safely and retried. Holders of 73492009 take no parent or product row lock
   (read-only check of the live bodies), so no new cycle through parents or products.
2. **Refuse early (before any lock) when a count that includes either product is open.** A count being completed is still `in_progress` until it
   commits, so checking before the stock-row locks turns the count-completion collision into the existing
   `STOCK_SPLIT_COUNT_OPEN` refusal instead of a deadlock. The same check inside the preview after the locks stays exactly as is.
3. **Keep creating the target row before locking** (not "existing rows first"): tote fill also creates missing rows first,
   and creating existing-first would let a split and a tote fill of the same pair deadlock on the new row.
4. **Feed:** the large-change rule skips a stock update only when a marker the split set names a split record for that
   product whose recorded before and after balance equal the update's old and new balance. To make that checkable, the split now inserts its two
   ledger rows and its split record BEFORE the two stock updates (nothing reads stock from them; the only insert trigger left is the split's own feed line; the reconciliation check after the updates is unchanged). The signal is a transaction-local marker per side that the split sets just before its two updates (naming its own split record) AND
   that record's recorded before and after balance equal to this update's old and new balance; the trigger clears the marker when it
   uses it, so only the two updates are skipped (a later identical change in the same transaction is logged) and it works inside a
   savepoint. A bare marker is not trusted: it must name a real split record (only `split_product_stock` writes that table) for this
   product with exactly this old and new balance.
   Residual: someone with raw database access or the service key (which can run read-only SQL text) who sets the marker to an old split record's id and then makes a change with exactly that
   record's balances in one transaction could hide that one feed line (feed only; the ledger row is still written). Old duplicate feed lines stay as written.

## Not fixable from the split side (stay in the trimmed known issue)

- Count completion vs split when a count is created and starts completing between the split's early check and its row locks (as long
  as the split waits on other locks, at most 5 s each): the in-lock check still refuses, but a deadlock is possible.
- An order or quick delivery that lists both sizes, completed at the same moment as a split (line order). One side is stopped by
  PostgreSQL, nothing is half-saved, retry works.

## Proof cases (local throwaway Docker database, two real sessions)

1. When a split and a PO receipt of the same two products overlap with the receipt locking the target first, then BEFORE one is
   stopped as a deadlock or a duplicate stock row; AFTER both finish and balances are right.
2. Same with a field-load style locker call (`_lock_inventory_stock_keys`).
3. When a count that includes the products is being completed while a split starts, then BEFORE deadlock; AFTER the split is refused
   with `STOCK_SPLIT_COUNT_OPEN` or runs after the count commits, never deadlocks; balances add up.
4. A large split writes exactly one feed line (its own); a large ordinary adjustment still writes the generic line; a large
   adjustment of the same product in the same transaction as a split of a different quantity still writes its line.
5. Existing split smoke chains (replay, preview hash change, reconciliation) still pass.
