# Full map boundaries and nested field groups

Rebuilt on staging `97359cd85` from the 2026-12-03 branch `claude/field-setup-db-fixes`, without its #2930 owner check (fixed separately by #3076). Issues #2931 and #2934 specify the expected behavior.

- `get_fields_with_geojson` serves the full boundary to Fields & Maps and the job field picker. Fields with only a legacy boundary still draw; fields with no boundary still return null. It qualifies its PostGIS calls with `extensions` and narrows its search path to `public, pg_temp`. Return shape, office role check, customer filter and ordering stay the same.
- Grouping keeps the single-level rule. `link_fields_to_parent` locks the parent and selected rows in ID order, then refuses the whole change (`FIELD_GROUP_CHILD_HAS_SUBFIELDS`) if any proposed child already has sub-fields. Ordinary grouping and exact retries keep working. No existing field links are rewritten. The list offers only valid parents, explains a selection with none, refreshes after a refusal, and can expand existing nested groups.

Both migrations are compatible with today's screens and can reach the database before the updated list. Grants and role checks are unchanged. The real-schema prover shows both bugs before the migrations, the fixed behavior after, the actor-forgery sweep clean for both functions, and the bugs back after the reverse scripts.

## Settled for Luna

- Luna round 2 HIGH (a sub-field used as the parent still nests): refuted. `link_fields_to_parent` calls `_link_fields_to_parent_replay_impl_20261015`, the original body renamed unchanged in `20261114200000`, which raises `Cannot use a child field as a parent` after the new row lock; the prover asserts this refusal.
- Luna rounds 1 and 3 MED (a successful grouping keeps its request key): refuted. `handleGroupFields` calls `groupIdem.resetKey()` right after the RPC succeeds; `Fields.refreshContract.test.tsx` shows two groupings in a row send different keys.
