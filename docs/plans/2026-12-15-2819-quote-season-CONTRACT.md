# #2819 quote season behavior contract

Source: owner's task and Taha-approved section 2 of the 2026-12-15 plan. Local baseline
`76a59d1bfc50c4de3b148ae5c637e1ff380282a0`; cached `origin/main` has no commits missing
from this checkout. Remote freshness and live bodies are unverified: network use is prohibited.

New app saves, duplicates and template copies get `compute_season` of the Chicago creation
business date, reusing #3850's helper. October 1 through September 30 is the following named
year; December 2026 is season 2027. A re-save never overwrites a stored season, including a
future rollover season. Rollover keeps its explicitly selected target season, as required by
its existing business behavior and #3850. All authorization, idempotency and pricing stay as-is.

Only three INSERT column/value pairs change, in the private implementations last defined by
`20270426170000_quote_sales_rep.sql`. Every other function-body byte is preserved. All four
current SQL writers were searched across the migration history: save, duplicate, template and
rollover (`20270424000000_offseason_quote_lines.sql`). No newer definition replaces these bodies.

A separate migration fills only NULL seasons from each quote's `created_at` Chicago date,
including soft-deleted quotes. It captures IDs and assigned values in a private owner-only
backup before updating, under a table write lock in the same transaction. Quote UPDATE triggers
remain enabled, so normal updated_at/row_version effects occur. Existing non-NULL seasons stay.
A reversal clears only captured IDs; a different non-NULL season refuses the whole reversal.
Repeated reversal is harmless. The backup remains after undo; forward backfill refuses an
existing backup so recovery evidence cannot be overwritten.

Database-only local artifacts: two supplied stamps, their reverse SQL, count query, migration
records, changelog, Vitest regression and real-schema prover. No UI/API shape changes. No commit,
push, network or live application. Backfill at release requires Mason's own exact-file approval
after the read-only count. Freeze on staging and review/delivery gates remain for the later owner.

Proof cases in `scripts/smoke/prove-quote-season-real-schema.mjs`:

- Before the fix, a real signed-in save has NULL season and `_job_payer_program_options` omits it.
- After the fix, each of save/duplicate/template creation gets today's Chicago season; duplicate
  does not copy a future source season. The real downstream reader offers the app-made program.
- A re-save retains the existing future season despite a conflicting payload season.
- Backfill derives the right year on both sides of Chicago's October 1 boundary, preserves a
  non-NULL season, leaves zero NULLs, and makes the historical app-made program eligible.
- Autocommit refuses forward/reverse files; function reverse restores exact bodies and the
  candidate reapplies. Data reverse refuses drift, clears only captured IDs, and can repeat.

Regression tests first: 5 failed / 1 passed before implementation (three semantic omissions,
plus two missing-artifact checks). Then 6 passed. These are static checks, not database proof.
Docker daemon access is sandbox-denied; real-schema proof is blocked, not passed. Cold-model
challenge and implementation reviews require external model access and were not run under the
no-network restriction. They remain delivery gates, along with the local database proof.

Open business decisions: none. No live approval has been requested or recorded.

## Local verification record

No commit, push, network request or live apply. The supplied stamps were used directly;
the network-dependent stamp allocator and cold-model review were not invoked.

| Command | Observed result |
| --- | --- |
| `vitest run src/lib/quoteSeasonMigration.test.ts` before implementation | RED: 5 failed, 1 passed; the three original writers omit season |
| Same command after implementation | GREEN: 6 passed |
| `vitest run src/lib/quoteSeasonMigration.test.ts src/__tests__/*Migration.test.ts` | 8 files, 68 passed |
| `vitest run src/lib/*Migration*.test.ts` plus the MD5/guard-related files listed below | 36 files, 390 passed |
| `tsc --noEmit -p .` | exit 0 |
| `npm run typecheck` (`tsc --noEmit -p tsconfig.app.json`) | exit 0 |
| `npm run test:drift` | 4 files, 263 passed / 78 skipped; live DB layer not run |
| `npm run test:migration-hard-rules` | 140 assertions across 33 repository scenarios passed |
| `node scripts/check-doc-drift.test.mjs` | passed (prints no numeric count) |
| `npm run check:docs` | passed, including both candidate SQL SHA256 records |
| `bash scripts/validate-sql-migrations.sh` | FAILED: 1,393 files, 61 violations / 229 warnings in historical audit; full log `/tmp/2819-sqlcheck.log` |
| `bash scripts/validate-sql-migrations.sh --changed-only --base=HEAD` | 2 candidates, 0 violations, 0 warnings |
| Direct `analyzeMigrationSql` / `comparesStatementWithTransactionTimestamp` checks | both candidates passed |
| `node --check scripts/smoke/prove-quote-season-real-schema.mjs` | exit 0; syntax only |
| `node scripts/smoke/prove-quote-season-real-schema.mjs` | BLOCKED at cached-image inspection: Docker socket operation not permitted; no DB assertions ran |
| `pg_isready -h /tmp` | no response on `/tmp:5432` |
| `npm run check:agent-guidance` | FAILED: 11 unchanged configuration checks, listed below |

The 36-file Vitest command included `src/lib/*Migration*.test.ts`,
`src/__tests__/replayBindingBatch3bCallSites.test.ts`,
`src/__tests__/return-credit-remediation-guards.test.ts`, and these `src/lib/` files:
`quoteVersionWriteBoundary.test.ts`, `section9ReceivingApSafety.test.ts`,
`deliverySplitBilling.test.ts`, `deliveryAssignmentNoticeBoundary.test.ts`,
`commissionPaymentBusinessDateGuard.test.ts`, `section9ApIntentBinding.test.ts`,
`gauntletSections26Remediation.test.ts`, `rpcIdempotencyScope.test.ts`.
Counts across these commands overlap; do not add them as unique tests.

Additional guard scripts were invoked individually with `node <path>` (22 passed, 3 failed):

- `.claude/hooks/actor-binding-check.test.mjs`: PASS
- `.claude/hooks/dollar-quote-warn.test.mjs`: PASS
- `.claude/hooks/grant-change-guard.test.mjs`: PASS
- `.claude/hooks/idempotency-body-check.test.mjs`: PASS
- `.claude/hooks/migration-access-lib.test.mjs`: PASS
- `.claude/hooks/migration-apply-guard.test.mjs`: FAIL
- `.claude/hooks/migration-apply-lib.test.mjs`: PASS
- `.claude/hooks/migration-ordering-lib.test.mjs`: PASS
- `.claude/hooks/migration-pending-lib.test.mjs`: PASS
- `.claude/hooks/migration-prerequisite-lib.test.mjs`: PASS
- `.claude/hooks/migration-rename-warn.test.mjs`: PASS
- `.claude/hooks/sql-column-check.test.mjs`: FAIL
- `.claude/hooks/sql-safety.test.mjs`: PASS
- `.claude/hooks/status-enum-check.test.mjs`: PASS
- `scripts/check-migration-drift.test.mjs`: PASS
- `scripts/check-migration-stamp-collision.test.mjs`: PASS
- `scripts/db-invariant-sweeps/save-field-actor-binding-predicate.test.mjs`: FAIL
- `scripts/db-invariant-sweeps/save-field-actor-binding-static.test.mjs`: PASS
- `scripts/lib/migration-restamp-hint.test.mjs`: PASS
- `scripts/list-post-baseline-migrations.test.mjs`: PASS
- `scripts/next-migration-stamp.test.mjs`: PASS
- `scripts/refresh-applied-migrations.test.mjs`: PASS
- `scripts/restamp-migration.test.mjs`: PASS
- `scripts/smoke/later-migration-redefines.test.mjs`: PASS
- `scripts/smoke/rate-review-later-migrations.test.mjs`: PASS

Failure details (outside the changed files; no baseline rerun or unrelated fix claimed):

- `migration-apply-guard.test.mjs`: assertion at line 718, “a proof minted in the worktree
  the session is working in satisfies the gate”; fixture was denied for missing subagent proof.
- `sql-column-check.test.mjs`: assertion at line 182, “hook denies a bad column”; expected
  permissionDecision `deny`, received undefined.
- `save-field-actor-binding-predicate.test.mjs`: Docker socket sandbox-denied before database setup.
- Guidance check: expected auto-allow entries missing for `Bash(git push:*)` and execute_sql /
  apply_migration under each of the three Supabase tool aliases (7 failures); expected approval
  entries missing for deploy_edge_function under all three aliases (3 failures); production-gate
  roots differ from hook manifests (1 failure). These configuration files were not changed.

MD5 method: extract the exact text between the two `$function$` delimiters in each newest
20270426170000 definition, remove only CR (`chr(13)`), then hash its UTF-8 bytes with MD5.
The candidate and reverse preflight/postflight repeat these pins and check one definition per
name, postgres owner, SECURITY DEFINER, jsonb return, volatility, search_path and postgres-only
EXECUTE ACL. Static tests prove exact rollback and that deleting only the added column/value
text reproduces the complete original bodies byte for byte.

```text
_save_quote_below_cost_impl_20260810: 3986fb5186bf13bca6eb8c05f2717f64 -> aecbd0ce4b216000148495c720bf2918
_duplicate_quote_below_cost_impl_20260810: 6f6fc3708a1cb66f50d917c7b72f42f7 -> 590a358acfff19e10b2caa036ed4206d
_create_quote_from_template_replay_impl_20261015: 730bfb1c3c7be063e248fecd66172a44 -> c7955ec0a56af2f1908f43950bdf9470
```

Remaining owner: implementation/release reviewer with local Docker access must run the real-schema
prover (including `QUOTE_SEASON_RED=1`), resolve the unrelated guard failures, and complete the
required cold-model / Luna / Sol / final Opus reviews before protected delivery. Mason’s exact-file
backfill approval belongs at release after the real count; none is recorded here.

## Files and writer inventory

| Current quote INSERT writer | Latest definition before this task | Result |
| --- | --- | --- |
| `_save_quote_below_cost_impl_20260810` | `20270426170000_quote_sales_rep.sql` | INSERT adds creation season; UPDATE unchanged |
| `_duplicate_quote_below_cost_impl_20260810` | `20270426170000_quote_sales_rep.sql` | INSERT adds creation season |
| `_create_quote_from_template_replay_impl_20261015` | `20270426170000_quote_sales_rep.sql` | INSERT adds creation season |
| `_rollover_quote_to_season_replay_impl_20261015` | `20270424000000_offseason_quote_lines.sql` | Already inserts `p_new_season`; unchanged |

All files added; no existing tracked files modified:

- `supabase/migrations/20270430140000_quote_season_on_save.sql`
- `supabase/migrations/20270430140100_quote_season_backfill.sql`
- `scripts/smoke/quote-season-on-save-reverse.sql`
- `scripts/smoke/quote-season-backfill-reverse.sql`
- `scripts/smoke/count-null-quote-seasons.sql`
- `scripts/smoke/prove-quote-season-real-schema.mjs`
- `src/lib/quoteSeasonMigration.test.ts`
- `docs/reference/migrations.d/20270430140000_quote_season_on_save.md`
- `docs/reference/migrations.d/20270430140100_quote_season_backfill.md`
- `docs/changelog.d/2026-12-15-2819-quote-season.md`
- This behavior contract and local verification record.
