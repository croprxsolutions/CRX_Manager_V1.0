## 2026-12-01 — Map end-to-end walkthrough: two weak checks made real, and the spec repaired

Test-only change in `scripts/local-app/e2e/maps-step1.spec.ts`; no app code, data or acres change.

- The "Mapbox key rejected, showing USDA" check now also requires a real USDA tile to load (HTTP 200), not just the USDA credit line.
- The "reloaded parts add up to the stored total" check now also measures the saved parts in the local database (merged area in acres) and compares it with the stored total, so the page and the stored number cannot agree while both are wrong.
- The spec was already failing on staging: a "Follow me" button made the locate-button selector ambiguous, and since #2831 two overlapping drawn sections merge into one. The locate selector is narrowed and the second section is drawn without overlap.

Proof: `walkthrough.mjs test maps-step1.spec.ts` passed on the local Docker app. The known-issues file keeps the two accepted deferrals (boundary label placement, #2834 late-tile MED).
