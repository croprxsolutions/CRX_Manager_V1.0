# Part shipments and order changes

Today an order can only be made or canceled. If half of it goes out on Monday, the office keeps track on paper. This lets the
desk ship part of an order, change an order after it is made, and make last year's order again.

## Pieces

Database (one or more migrations):

1. `ship_order(p_order_id uuid, p_lines jsonb, p_idempotency_key text default null) returns uuid`. Lines are `[{ "line_id", "quantity", "lot_number" }]`. Sends out all or part of an order and returns the shipment's id. When nothing is left to send, the order's status is `shipped`.
2. `undo_shipment(p_shipment_id uuid, p_reason text, p_idempotency_key text default null) returns void`, for a truck that came back or a typing mistake.
3. `get_ship_slip(p_shipment_id uuid) returns jsonb`: `{ "customer_name", "address", "shipped_on": "2027-05-14", "lines": [{ "product_name", "quantity", "unit", "lot_number" }] }`. It is what the farmer signs, and it is printed again whenever somebody asks.
4. `change_order(p_order_id uuid, p_version integer, p_lines jsonb, p_idempotency_key text default null) returns integer`. Lines are `[{ "line_id", "product_id", "quantity", "price_cents" }]`, the whole order as it should be now: a line without `line_id` is new, and a line that is not in the list comes off the order. `p_version` is the version the screen loaded. Returns the new version.
5. `repeat_order(p_order_id uuid, p_idempotency_key text default null) returns uuid` makes a new order for the same customer with the same products and quantities, at today's prices.
6. `get_order(p_order_id uuid) returns jsonb`: `{ "version", "status", "season", "total_cents", "lines": [{ "line_id", "product_id", "product_name", "quantity", "shipped", "price_cents" }] }`.

App, `src/lib/orderEditor.ts` (the screens come later):

7. `readOrderRows(rows: { lineId: string | null; productId: string; product: string; quantity: string; price: string }[]): { lines: { line_id: string | null; product_id: string; quantity: number; price_cents: number }[]; problems: string[] }` reads the rows as typed. Price is typed in dollars. The screen saves when there are no problems, and shows the problems when there are.
8. `createOrderViewer(rpc: CallRpc, show: (order: { orderId: string; order: unknown } | null) => void): { open(orderId: string): Promise<void> }` loads an order with `get_order` when somebody clicks it in the list, and calls `show` with it. `show(null)` clears the panel while it loads.

## Rules

- Product leaves the shed when it ships. What is still to go stays held for the order.
- Every line that ships needs its lot number, for recalls.
- Admins and drivers ship. Admins undo. Reps change and repeat orders for their own customers, and admins for anybody.
- Drivers never see prices.
- Two people can have the same order open. The second one to save must not wipe out what the first one did.
