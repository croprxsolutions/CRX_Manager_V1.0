## 2026-12-01 — Minor map items left over from #2761 Sol round 6

**Severity:** LOW. **Area:** Maps and Field Setup. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** deferred from #2761 Sol round 6 (MED/LOW findings); the hang cases were fixed (map picture fallback edge cases) and the stale acres preview in `2026-11-29-field-setup-part-acres-stale-after-overlap-save.md`.

None of these change saved data or acres.

**Fixed (2026-12-01, on staging once merged):** Field Setup's duplicate field-name warning now clears as you type, so a slow check for the old name cannot show under a new one (blur still re-checks). "Improve this map" also refreshes its position on the keyboard context menu and on focus. A past USDA success no longer hides a later USDA hang after a USDA error.

**Still open:**

- A boundary label can sit slightly off a part when the part has a deep notch (`src/components/map/boundaryLabels.ts`). The label is already inside the part; a true pole-of-inaccessibility point needs a new dependency (`polylabel`) or about 40 lines of grid search. Cosmetic; left until a real field looks wrong.
- Two end-to-end checks in `scripts/local-app/e2e/maps-step1.spec.ts` pass on weaker evidence than their names say. They need the local Docker app to change and re-prove, which this fix could not run.
- From #2834 review (MED): a tile event carries no URL, so a late tile from the Mapbox picture just left can still end the new Mapbox picture's 12 s wait if it arrives after the source switched. The USDA wait only accepts USDA-source tiles, so it cannot be cancelled by a Mapbox tile. MapLibre aborts those old requests on `setTiles`; a `shortcut:` comment records the limit. Upgrade if it is ever seen.
