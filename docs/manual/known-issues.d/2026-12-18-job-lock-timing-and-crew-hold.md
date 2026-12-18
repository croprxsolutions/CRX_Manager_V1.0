## 2026-12-18: Start, Complete and offline processing lock the job before the access check, and crew rows are not held

**Severity:** LOW (needs split-second timing). **Area:** Jobs, Field Mode. **Status:** OPEN, accepted by Taha for after v0.5.0.
**Owner:** Taha (CRX engineering). **Tracked:** v0.5.0 release review, 18 Dec (H1, H2), `20270429140000_release_apply_review_fixes_8.sql`.

1. H1: Start, Complete and offline processing take the lock on the job or delivery row before they check whether the caller may see it. The refusal text is the same either way, but how long the call waits can differ, so a caller without access could tell whether a job or delivery id exists. Nothing is changed or shown.
2. H2: crew-based Start and Complete hold the caller's profile row while they work, but not the crew membership or crew rows. A crew deactivated during that call can still let that one Start or Complete save.
3. Effect: both need the change to land within the same split second as the call. Neither moves money or stock.
4. Fix H1: check visibility and authority before taking the lock, then check again under the lock.
5. Fix H2: make crew deactivation wait for a job change in progress (or the reverse), and add a two-session test for both orders.
