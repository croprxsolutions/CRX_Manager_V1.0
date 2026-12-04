## 2026-12-04 - Field Setup: an older tab no longer undoes another user's change of field owner (#2930)

Migration `20270417075000_save_field_writes_only_changed_details.sql` (not applied live). `save_field` on an existing
field now reads an optional `changed_columns` list in the field details: when present it writes only those details and
keeps the saved value of every other one. No list (bulk import, a create, a tab from before this change) writes every
detail, as before. Malformed lists and non-object details are refused (`FIELD_PAYLOAD_INVALID`). Grants unchanged.

Field Setup (`src/pages/FieldSetup.tsx`) sends the full details plus the list of details its user changed, so a database
without the migration ignores the list and nothing is wiped; either deploy order is safe.

Proof: `scripts/smoke/prove-save-field-keeps-unsent-details-real-schema.mjs` (Docker, real schema) reproduces the bug
before the migration, then shows the other user's owner change kept after it, including a save that waited on the
other session's row lock. Not verified: a live browser walkthrough with two signed-in users.
