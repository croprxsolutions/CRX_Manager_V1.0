## 2026-12-01 — Map picture fallback no longer hangs in three rare cases

Fixes in `src/components/map/useMapPicture.ts` and `CRXMap.tsx`: (1) a late tile from the Mapbox picture just switched away from no longer counts as the new picture's first tile (the tile only counts while the map source carries the new picture's address), so a hung new picture still falls back after 12 s; (2) a USDA picture that hangs without an error now falls back to Mapbox/Google after the same 12 s wait, but only when another picture is left to show; (3) the "Loading map..." spinner clears after a fallback only once the map style has loaded. A first USDA picture that never delivers a tile now falls back to Mapbox (the old test that kept it was replaced). No saved data or acres change.

Proof: 3 new hook tests and 2 new CRXMap tests; the 3 hook tests fail on the old code. `src/components/map` suite, `tsc --noEmit` and eslint pass. Not run: a live browser walkthrough (needs real hanging tiles).

The known-issues file `2026-11-30-map-picture-fallback-edge-cases.md` is deleted: all three items are fixed.
