## 2026-11-29 - Connect Google imagery and search in staging

- Add Google satellite imagery and Places search to the shared map with configured fallback pictures and bounded search recovery.
- Scope the two existing restricted browser bindings and the Google connection policy to staging.
- Keep the Field Setup camera steady during boundary edits and move it when a search result is chosen. Preserve typed text when the picture falls back and validate coordinates before moving the map. These fixes also apply without Google configured.
- Keep drawings on the same map when pictures switch and pause location following during map edits and search.
