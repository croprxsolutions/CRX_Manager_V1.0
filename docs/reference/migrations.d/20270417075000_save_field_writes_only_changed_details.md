**LOCAL CANDIDATE — NOT APPLIED.** #2930. `20270417075000_save_field_writes_only_changed_details.sql` (LF SQL SHA-256 `769f0fab352189dc75bbac0edae6d452e7aa26c6b700fb4d8834751afd3e1b3a`) replaces `_save_field_replay_impl_20261015` with the same signature and grants. The `save_field` wrapper stays in place. On an existing field, `changed_columns` restricts detail writes to the named columns. An empty list leaves the field row untouched. An omitted list or a create writes every detail. Malformed lists and non-object payloads raise `FIELD_PAYLOAD_INVALID`. The legacy split uses the saved owner for automatic main payer ranking when the owner is absent from the change list, and activity uses the saved name.

The Docker proof command is `node scripts/smoke/prove-save-field-keeps-unsent-details-real-schema.mjs`. It covers the bug before the change, the fix, a confirmed lock wait, legacy splits, compatibility, refused inputs, and replay.

**Required after live apply.** Run `npm run db-sweeps:live` and use its reported digest to re-pin `_save_field_replay_impl_20261015` in `scripts/db-invariant-sweeps/allowlist.json` (currently `59ebaf31fa97797129c3f3b6ee5e9336`). Rerun the live sweep to verify the new pin.

To roll back, re-create the function from `20270413110000`.
