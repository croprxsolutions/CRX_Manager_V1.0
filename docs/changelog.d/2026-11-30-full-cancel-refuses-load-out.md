## 2026-11-30 - A full cancel never cancels a load a driver has out (A3 follow-up)

- Migration `20270407120000_full_cancel_refuses_load_out.sql` (local candidate, not applied; after `20270407110000`).
- Gap: A3 stopped Cancel Remaining from cancelling a Started load, but cancelling a confirmed order (nothing delivered yet) still cancelled every scheduled or Started load and released their units from stock and the booking, including a load already on the truck.
- Fix: the cancel router refuses a full cancel before any write while a load is Started: `ORDER_LOAD_OUT: delivery D-1042 with Sam Driver is out. Complete it or cancel it, then cancel the order` (shown in plain words by `errorSanitizer.ts`). Scheduled loads are still cancelled with the order. Both `cancel_order` and `cancel_order_with_notice` get it.
- Proof: `node scripts/smoke/prove-full-cancel-load-out-real-schema.mjs` prints `FULL_CANCEL_LOAD_OUT_PROOF_PASS` (before: the Started load cancelled with the order; after: refused through both callers, nothing written; a scheduled load still cancelled; rollback reproduces). Rollback text: `scripts/smoke/full-cancel-load-out-reverse.sql`. Not verified: staging or live data.
