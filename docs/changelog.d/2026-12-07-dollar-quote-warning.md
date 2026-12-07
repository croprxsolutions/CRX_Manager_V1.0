## 2026-12-07 - Agent warning for broken `$$` quoting in migration and smoke SQL

What changed: after an agent writes or edits a `supabase/migrations/*.sql` or `scripts/smoke/*.sql` file, `.claude/hooks/dollar-quote-warn.mjs` (run by `posttool-router.mjs`) warns if a dollar-quoted body is never closed or a lone `$` sits where a delimiter belongs. It never blocks. Cause: a JavaScript `String.replace` turned `$$` into `$` on #1372 (twice) and #3181.

Proof: `.claude/hooks/dollar-quote-warn.test.mjs` fails with the check switched off and passes with it on. Across 1336 migrations and 303 smoke files it warns on one file, which Postgres 17 also rejects with a syntax error; it raises no false alarm. Replaying the accident on every real file with a `$$` body caught 509 of 509 migrations and 32 of 32 smoke files.

Not covered: a delimiter mangled inside another dollar-quoted body.
