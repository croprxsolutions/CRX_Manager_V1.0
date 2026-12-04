## 2026-12-04 - Field Setup: an older tab no longer undoes another user's change of field owner (#2930)

Migration `20270417075000_save_field_writes_only_changed_details.sql` (not applied live). `save_field` on an existing
field now reads an optional `changed_columns` list in the field details: when present it writes only those details and
keeps the saved value of every other one. Untouched columns keep their stored values as-is, including `NULL` irrigation
and empty strings. Bulk import and creates still write every detail. Older app bundles cached by the PWA service worker
keep the previous full write behavior until the user refreshes and loads the new version. Malformed lists and non-object
details are refused (`FIELD_PAYLOAD_INVALID`). Grants are unchanged.

Field Setup (`src/pages/FieldSetup.tsx`) sends the full details plus the list of details its user changed, so a database
without the migration ignores the list and accepts the full payload. Either deployment order is compatible. After a save,
Field Setup reloads the saved details so a concurrent owner change is visible and the screen has a fresh baseline.

The local Docker proof in `scripts/smoke/prove-save-field-keeps-unsent-details-real-schema.mjs` checks the original bug,
the fix after the migration, a lock wait, and retry behavior. A two-user walkthrough in the live app is unverified.
