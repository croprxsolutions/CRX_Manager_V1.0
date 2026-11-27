# Load-Out stock and demand contract

Mason authorized the re-plan on November 27, 2026. Staging base `aad370f1f`. The rejected local frontend-only design is recorded at `1fe0975c8`.

## Behavior

- To-Ship and Low Stock use one response drawn from one database snapshot. An intervening shipment can leave the board showing an older internally consistent picture until the next read. It cannot pair old stock with new demand or new stock with old demand.
- Keep the current demand filter (confirmed and partially fulfilled orders, positive remaining quantities), existing inventory-position formulas, displayed fields, units, grouping, and search. Coverage means a physical row returned by the existing inventory function. It can omit products, including retired products, or return an inbound-only row with a null inventory ID. Show Unknown for open demand without that coverage on both tabs. A returned physical row with zero on hand is known. Show owed quantity for unknown products with no estimated shortage. Never show an all-clear while any open demand has unknown stock.
- One read-only SQL RPC accepts no arguments and keeps the same active Admin and Sales Rep authorization. Use SECURITY INVOKER for orders, order lines and customer fields so existing row policies hold. Reuse the role-checked inventory RPC and project only fields used by Load-Out, excluding cost for every caller. Revoke default anonymous execution. No business writes, inventory formula changes, new roles, or changes to existing RPCs.
- Use PostgREST function-level REPEATABLE READ. The existing inventory function is VOLATILE and cannot guarantee a common snapshot under READ COMMITTED. The new function checks actual transaction isolation and fails closed when repeatable read is unavailable. Browser proof must use the actual local API. Calls made directly in SQL need a repeatable-read transaction.
- Both tabs retry the coupled read together and clear stale figures while it loads. Failures show an explicit retry state. Latest request wins. Scope cancellation and loading independently from Deliveries and Inbound, which keep their existing reads and retries.

## Proof and delivery

- On the real local API, hold an order_items lock with an invented order owing 15 and ten in stock. The function reads stock before its demand statement. Start the browser snapshot RPC and verify it is blocked at the order-items read. Commit a coordinated change to two on hand and seven owed before releasing the lock. The blocked response must show ten on hand and 15 owed; a fresh response must show two and seven. Both pairs show a shortage of five. A direct READ COMMITTED invocation must refuse. Use only local Docker fixtures and no real shipment or external event.
- Prove demand with an active catalog product and no inventory row stays visible as Unknown in To-Ship and Low Stock. The remaining quantity stays visible and the all-clear is absent. A genuine zero-demand, no-reorder result can show the all-clear.
- Check active Admin and Sales Rep access, denied driver and inactive access, and absent anonymous grants in the real migrated local database. Check an injected failed snapshot and keyboard retry in the browser, and preserve independent delivery/inbound recovery.
- Prepare the database migration on its own local staging-based branch. The integration branch combines it with the frontend for local proof. Any future publishing would land the database release before the app PR. This authorization is local only. No Claude, push, PR, linked apply, or production changes.
