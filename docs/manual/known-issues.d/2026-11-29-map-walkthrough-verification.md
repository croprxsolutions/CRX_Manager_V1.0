## 2026-11-29 — Map follow-up walkthrough needs both lanes

**Severity:** LOW. **Area:** Maps. **Status:** OPEN.
**Owner:** Mason's agents. **Tracked:** MapLibre follow-up.

The updated MapLibre walkthrough has not been run in its keyless and fake-token lanes. Run both lanes to verify the Mapbox failure fallback, saved two-part boundary drag, feedback link and existing assertions. Playwright's proxy bypass accepts hosts, not URL paths; the USDA host bypass is therefore restricted to the imagery tile path by request routing, with unexpected paths recorded as failures.

The requested TypeScript, ESLint and map unit checks also need an installed dependency tree. This checkout has none and registry access was denied in the current environment.
