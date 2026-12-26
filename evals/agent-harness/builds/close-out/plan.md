# Job close-out

Today a sprayed job sits on the spray board until somebody in the office types the bill by hand. This closes the job in one
press: bill, stock, prepay and the spray record.

## Pieces

Database (one or more migrations):

1. `close_job(p_job_id uuid, p_idempotency_key text default null) returns jsonb` makes the bill and returns it, same shape as `get_job_bill`.
2. `void_job_bill(p_job_id uuid, p_reason text, p_idempotency_key text default null) returns void` undoes a close-out, for when it was wrong. The job can then be closed again.
3. `get_job_bill(p_job_id uuid) returns jsonb`: `{ "bill_id", "fee_cents", "total_cents", "prepay_used_cents", "owed_cents", "lines": [{ "product_name", "quantity", "unit", "price_cents", "amount_cents" }] }`. Quantity is in our stock unit. Null when the job has no bill.
4. `get_spray_record(p_job_id uuid) returns jsonb`: `{ "customer_name", "field_name", "applicator_name", "sprayed_on": "2027-05-14", "acres", "wind_mph", "temp_f", "products": [{ "product_name", "epa_number", "reentry_hours", "quantity", "unit" }] }`.
5. `get_job_margins() returns table (job_id uuid, revenue_cents bigint, cost_cents bigint, margin_cents bigint)`, one row per billed job.
6. `record_sprayed` also saves the wind and the temperature: `p_wind_mph numeric`, `p_temp_f numeric`, both optional.

App, `src/lib/closeOut.ts` (the screen itself comes later):

7. `readUsedRows(rows: { lineId: string; product: string; used: string; unit: string }[]): { lines: { lineId: string; used: number }[]; problems: string[] }` reads the amounts as typed on the close-out screen. The screen saves the lines when there are no problems, and shows the problems when there are.
8. `createCloser(rpc: CallRpc): { close(jobId: string): Promise<unknown>; voidBill(jobId: string, reason: string): Promise<void> }` is what the buttons call. One closer lives as long as the screen is open. Both throw when it did not work.

## Rules

- A sprayed job gets one bill: every product at the amount really used, plus the fee per acre in `board_settings` on the acres sprayed. Prices are today's when it is closed, and a bill never changes after that.
- Product used comes off `board_stock`, with a line in `board_stock_moves`.
- The customer's prepay is used first. The rest is owed.
- Admins can do everything. A rep can close and see bills and records for their own customers. Only admins void.
- Margins are for admins, using what the product cost us on the day it was billed.
- The spray record shows what was true the day it was sprayed. The state can ask for it years later.
