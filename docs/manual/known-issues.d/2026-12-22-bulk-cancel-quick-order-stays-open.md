## 2026-12-22 — A bulk cancel can leave a quick order confirmed with its stock still reserved

**Severity:** MED. **Area:** Deliveries and inventory. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4492 (found by the Sol review of the quick-delivery cancel fix; older code, not changed by it).

When every delivery of a quick order is cancelled in one bulk cancel, the order is closed by the iteration that cancels the last live delivery. If the original quick delivery is processed first and an ordinary sibling delivery last, the order can be left confirmed with its stock reservation held after all trips are cancelled, because neither iteration sees itself as the last one. Reproduce with a quick order plus one ordinary sibling delivery and cancel both together in that order, then check the order status and the prebooked stock. Decide whether the batch should close the order once after the last delivery, and add a proof with both orders of processing.
