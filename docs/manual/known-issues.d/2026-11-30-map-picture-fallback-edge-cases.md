## 2026-11-30 — Map picture fallback misses three rare hang cases

**Severity:** LOW. **Area:** Maps (aerial picture). **Status:** OPEN.
**Owner:** unassigned. **Tracked:** deferred from the #2761 Luna round on the Sol round 4 fix.

The aerial picture falls back from Mapbox to USDA when Mapbox tiles hang (`src/components/map/useMapPicture.ts`). Three rarer cases still leave a blank or half-loaded map until the user switches picture or reloads:

- A late tile from the Mapbox picture the user just switched away from counts as the new picture's first tile, so if the new picture then hangs without errors, the fallback timer never fires.
- When USDA is the picture shown, a USDA request that hangs without an error never falls back to Mapbox.
- In `CRXMap.tsx`, any fallback notice clears the loading spinner, even if the map itself never loaded.

Nothing here touches saved data or acres. To fix: tag each settle check with the picture it was started for, give USDA the same 12 s wait, and clear the spinner only once the map has loaded.
