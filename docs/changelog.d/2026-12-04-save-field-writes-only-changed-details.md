## 2026-12-04 - Field Setup: an older tab no longer undoes another user's change of field owner (#2930)

Migration `20270417075000_save_field_writes_only_changed_details.sql` (not applied live). `save_field` on an existing
field now reads an optional `changed_columns` list in the field details: when present it writes only those details and
keeps the saved value of every other one. Untouched columns keep their stored values as-is, including `NULL` irrigation
and empty strings. An empty list leaves the field row untouched and still records one save activity and refreshes the
billing defaults copy when no split is written. Bulk import and creates still write every detail. Older app bundles
cached by the PWA service worker keep the previous full write behavior until the user refreshes and loads the new
version. Malformed lists, listed columns missing from the payload, and non-object details are refused
(`FIELD_PAYLOAD_INVALID`, SQLSTATE `22023`). Grants are unchanged.

Field Setup (`src/pages/FieldSetup.tsx`) sends the full details plus the list of details its user changed, so a database
without the migration ignores the list and accepts the full payload. Either deployment order is compatible. After a save
on an existing field, Field Setup refreshes the saved details in place so a concurrent owner change is visible. A split
save still reloads the page. If a later save step fails after acreage was saved, a retry treats those acres as already saved.

The local Docker proof in `scripts/smoke/prove-save-field-keeps-unsent-details-real-schema.mjs` checks the original bug,
the fix after the migration, a lock wait, and retry behavior. A two-user walkthrough in the live app is unverified.
