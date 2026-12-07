## 2026-12-07 — The March 2026 idempotency round-3 migration cannot run as written

`supabase/migrations/20260332700000_fix_idempotency_column_refs_round3.sql` puts `$$...$$` strings inside `DO $$` blocks, so the first inner `$$` ends the block. Postgres 17 answers `syntax error at or near ","`. The file is applied history and must not be edited. Not checked: how its intended fix to four quote functions reached the live database, or whether those functions are correct there today. Next step: a read-only look at the four live function bodies.
