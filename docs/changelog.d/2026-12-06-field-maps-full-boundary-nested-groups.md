## 2026-12-06 - Complete map boundaries and visible sub-fields

- Fields & Maps and the job location picker receive every part of a saved boundary, not only the largest part (#2931). The map reader qualifies its PostGIS calls and uses the standard `public, pg_temp` search path.
- Grouping refuses to make a field that already has sub-fields into a sub-field. The list explains when the selection has no eligible parent and refreshes after a refusal. Existing nested groups can be expanded in the list (#2934).

Screen tests cover the grouping choices, the refresh after a refusal, and expanding an existing nested group. `scripts/smoke/prove-field-setup-db-fixes-real-schema.mjs` proves both migrations and their reverse scripts on the real schema.
