## 2026-12-22 — Delivery cancel dialogs keep stale selection and reason; cancel does not recheck page access

**Severity:** LOW. **Area:** Deliveries. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4492 (found by review of the quick-delivery cancel fix; older code, not changed by it).

Listed by the Sol review of the cancel fix as problems that were already there. On the Deliveries page, a pending bulk cancel can still clear a newer selection or close a reopened dialog when its reply arrives after the person closed the dialog and picked something else. The bulk and single cancel dialogs keep an unsent reason when closed and reopened, and the bulk dialog clears the reason before the save is confirmed, so a retry after a lost reply can send different text under the same key and be refused. The cancel also does not recheck the person's Deliveries page access if it was removed while the dialog was open. Decide whether each is worth a fix and give it its own change.
