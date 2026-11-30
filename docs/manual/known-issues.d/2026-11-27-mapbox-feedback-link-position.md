## 2026-11-27 — "Improve this map" opens Mapbox feedback without the map's position

**Severity:** LOW. **Area:** Maps. **Status:** FIXED (local change; walkthrough not yet run).
**Owner:** unassigned. **Tracked:** #2703 (Taha's delta review, LOW 2).

After the MapLibre engine swap, the "Improve this map" credit link opens Mapbox's feedback page at a fixed address. The old mapbox-gl engine, and the step 0 proof, added the map's center and zoom to the link, so the page opened at the place on screen. Now a user reporting a wrong road name has to find the place again by hand.

The follow-up sets the link from the current center and zoom at click time using one delegated container listener, without a map movement listener or state update. The Field Setup corner-drag walkthrough in `scripts/local-app/e2e/maps-step1.spec.ts` still needs to run in both lanes to verify this change.

On a 390 px phone, "Improve this map" also wraps onto a second credit line. That is cosmetic.
