## 2026-12-01 — New Order saves the sale's rep with the sale

- New migration `20270414110000_order_create_takes_rep.sql` (not applied live; record in `docs/reference/migrations.d/`).
- `create_direct_order` and `create_rush_order` take an optional `p_salesman_id`. The rep is checked before anything is written and saved on the new sale in the same transaction, so a sale is never left without the rep that was picked. A rep set this way is logged once in the audit log; a sales rep's own sale is filled by the database as before, with no extra entry. New Order switches to sending the rep in the create in the screens PR that follows this one; until then it keeps today's flow.
- `create_direct_order_with_credit_notice` (New Order's direct save after #2790) takes the same `p_salesman_id` and passes it to `create_direct_order`; without one it behaves as before.
- Admins and Office pick any active sales rep (Office's New Order fills in the customer's rep, M8 Q5); a sales rep names only themselves; nobody else names one. An inactive rep or a non-rep is refused.
- A retry with the same key returns the first sale and changes nothing; the same key with another rep is refused. `set_order_salesman` is unchanged (admin-only).
