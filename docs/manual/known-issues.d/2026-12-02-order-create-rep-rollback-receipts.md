## 2026-12-02 — Order create takes the rep: after a rollback, a retry of a save that included a rep is refused

**Severity:** LOW. **Area:** New Order create (`20270412130000_order_create_takes_rep.sql` and its rollback). **Status:** ACCEPTED.
**Owner:** Taha. **Tracked:** #2836.

A save that named a rep stores that rep in its retry receipt. If `20270412130000` is ever rolled back (with the screen),
a retry of such a save within the 24 h replay window, through the restored functions, is refused as a different
request (`IDEMPOTENCY_INTENT_MISMATCH`). Nothing is created twice: the refusal carries the saved sale's `order_id` and
New Order opens that sale. Raised by Sol on #2836 (rounds 1-4). Accepted by Taha, 2 Dec: the rollback is
emergency-only and the gap closes when the replay window ends.
