## 2026-11-27 — "Improve this map" opens Mapbox feedback without the map's position

**Severity:** LOW. **Area:** Maps. **Status:** FIXED on staging, not yet released (re-checked 2026-12-02: PR #2840 `72cd71dc7` and #2884 `0f589d474` are on `origin/staging`, not in `origin/main`).
**Owner:** unassigned. **Tracked:** #2703 (Taha's delta review, LOW 2); fixed in the #2703 Sol follow-up PR.

After the MapLibre engine swap, the "Improve this map" credit link opens Mapbox's feedback page at a fixed address. The old mapbox-gl engine, and the step 0 proof, added the map's center and zoom to the link, so the page opened at the place on screen. Now a user reporting a wrong road name has to find the place again by hand.

**Fixed:** `useMapPicture` adds one click listener to the map's container. When "Improve this map" is tapped, it writes the map's current center and zoom into the link (`feedbackHref` in `mapCredits.ts`). It adds no map move listener and no React state update. The dropped first attempt had both, and it broke the corner drag. Both map wrappers (`CRXMap` and `MapContainer`) get the fix. `maps-step1.spec.ts`, corner drag included, passed in both lanes at `d86811f8b`. Unit test: `useMapPicture.test.tsx`.

On a 390 px phone, "Improve this map" also wraps onto a second credit line. That is cosmetic.
