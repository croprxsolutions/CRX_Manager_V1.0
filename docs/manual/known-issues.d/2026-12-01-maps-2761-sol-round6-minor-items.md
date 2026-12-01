## 2026-12-01 — Minor map items left over from #2761 Sol round 6

**Severity:** LOW. **Area:** Maps and Field Setup. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** deferred from #2761 Sol round 6 (MED/LOW findings); the hang cases are in `2026-11-30-map-picture-fallback-edge-cases.md` and the stale acres preview in `2026-11-29-field-setup-part-acres-stale-after-overlap-save.md`.

None of these changes saved data or acres:

- Field Setup's duplicate field-name warning can lag a fast rename (the check races the typing).
- A boundary label can sit slightly off a part when the part has a deep notch (`src/components/map/boundaryLabels.ts`).
- Opening the Mapbox "Improve this map" link from the keyboard context menu uses the position from the last mouse click, not the current view.
- Two end-to-end checks in `scripts/local-app/e2e/maps-step1.spec.ts` (around lines 362 and 595) pass on weaker evidence than their names say.

To fix: debounce or re-check the name warning on save, place labels with a pole-of-inaccessibility point, refresh the feedback link on `contextmenu` and `focus`, and tighten the two assertions.
