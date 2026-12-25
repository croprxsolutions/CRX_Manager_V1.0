## 2026-12-25 — Live-database and deployment guards cover more statement shapes and tables

The agent guards only got stricter. Nothing in the app or its database changes.

- **Every live table is covered.** The live-data guard (`.claude/hooks/live-testdata-lib.mjs`) used a short
  hand-kept table list. It now reads the table names in `.claude/schema-registry.json` as well, so money, stock,
  permission and settings tables are all treated as real data, and a new table is covered once the registry is
  regenerated. If the registry cannot be read, every table except a `pg_temp` one counts as real. A table written
  with its schema counts as real whether or not it is listed, unless the schema is `pg_temp`.
- **More statement shapes.** Schema, permission and wipe statements are recognised in more places: next to
  comments, inside one-line DO blocks, and in more spellings of a table name. A DO block whose body is a quoted
  string is refused; write the body between `$$` and `$$`.
- **Codex: "ask a person" is now a refusal.** Codex supports only allow and deny before a tool runs, so
  `.codex/hooks/codex-hook-adapter.mjs` turns any other verdict into a refusal that says Mason does the step, or
  gives his yes in a Claude session.
- **Codex: more deployment commands.** `.codex/hooks/production-action-guard.mjs` refuses the Vercel promote and
  rollback commands, as it already refused a production deploy.

Unchanged: `[E2E]` rows, a fresh `REAL-DATA-OK` marker for ordinary inserts and updates, rolled-back smoke
batches, temp tables and read-only queries. Replaying the 19,468 distinct `execute_sql` queries in this
computer's session history, no query the guard used to refuse is allowed now, and 6 more are refused; all 6
wrote to live tables.
