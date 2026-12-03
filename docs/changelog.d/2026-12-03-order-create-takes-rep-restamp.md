## 2026-12-03 — #2836 restamped above v0.2.2: `20270414110000_order_create_takes_rep.sql`

- v0.2.2 went live with `20270413170000`, so the order-create-takes-rep migration (was `20270412130000`, not applied
  anywhere) moves to `20270414110000`, above staging and every open PR's stamp. Its record, rollback script, prover,
  RPC reference, decision-log and known-issue files follow the new name; the record's SQL sha256 is re-pinned.
- The three creators' bodies no longer name the migration's stamp in their comments (a stamp inside a function body
  changes its md5 on every restamp). Only those comment words changed; the postflight and rollback fingerprints of
  `create_direct_order`, `create_rush_order` and `create_direct_order_with_credit_notice` are re-pinned to match.
- `src/types/supabase.ts`: `create_direct_order_with_credit_notice` Args gain `p_salesman_id` and `p_below_cost_reason`.
- Prover header: Office makes direct orders only (rush is admin and sales rep only, `INSUFFICIENT_ROLE`).
- Decision log: Mason confirmed on 2 Dec that Office and admin may put any active sales rep on a new sale.
