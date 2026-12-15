**LOCAL CANDIDATE — NOT APPLIED. Main restamps at merge time.** `20270430150000_credit_exposure_rep_scope.sql` (SQL sha256: `c56ae2c41fb3900bdbdd160ede21bf64c27eec31dda3d22c73f3b2a1d7d5a1ca`) changes only the read response of
`customer_credit_exposure(uuid)`: sales reps outside the customer's commission split receive
`customer_id`, null `credit_limit_cents`, null `exposure_cents`, and boolean `over`.
The existing `customer_financing_rep_owns(uuid)` helper defines split membership;
`is_billing_staff()` exempts Admin and Office. Billing staff and split reps retain the exact
prior response. Exposure arithmetic, role admission, signature, owner and grants stay unchanged.

The quote credit line shows “Over credit limit, talk to an admin” when redacted and over,
and nothing when redacted and not over. Transaction warning callers cannot compute projected
exposure from redacted amounts: already over gives that same warning; otherwise the existing
unverified path applies. No positive transaction is silently passed as having no limit.

MD5 investigation: a search of every migration finds definitions only in `20261027030000`
and `20270405130000_m8_office_role.sql`, with one uuid signature. The latter's exact dollar-quoted
body (including leading and trailing newline), after removing CR, hashes to
`687c1b9655ce7b7c0cd91ae3a302ebc4`. M8's postflight pin
`0c1496cd9bd6843337ed2c0fa8269c74` is a DIFFERENT fingerprint: its SQL concatenates normalized
prosrc with prosecdef, proisstrict, provolatile, proleakproof, owner, sorted proconfig,
pg_get_function_arguments and sorted ACL entries, separated by pipes (and chr(31) inside lists).
It is not a body-only hash or a second overload. This candidate pins the body-only value and
checks metadata separately; no historical migration is edited. Expected new body-only hash:
`6bb1d234a158eb13a31360f5aeeb22a5`. CREATE OR REPLACE preserves ACL/owner; the postflight also
compares exact metadata against a transaction-local snapshot. One-transaction temp marker refuses
autocommit before replacement.

Rollback: `scripts/smoke/reverse-20270430150000_credit_exposure_rep_scope.sql` restores the
byte-exact M8 definition after pinning the new body. This restores the prior response scope.

Proof: `node scripts/smoke/prove-credit-exposure-rep-scope-real-schema.mjs` restores the real
schema using the existing undo-path harness, demonstrates the prior response fails the redaction
assertion, checks off/on split, Admin, Office, at-limit/no-limit, denied driver, transaction guard,
and reverse/reapply. It requires the pinned Docker image already cached and never pulls it.
**Not executed to completion here:** Docker socket access is denied by the sandbox; DB behavior,
DDL compilation, and catalog pins still require Taha's local Postgres confirmation.

Local verification (2026-12-15; no commit, push, network or database apply):

- RED: `vitest run src/lib/creditStatusLine.test.ts`: 4 passed, 2 failed
  (`shows only the admin message when over`, `shows nothing when not over`).
  `vitest run src/hooks/useGuardrails.creditLimit.test.ts`: 28 passed, 1 failed
  (`warns without amounts when already over`). These failures preceded the implementation.
- GREEN: `vitest run src/lib/creditStatusLine.test.ts src/hooks/useGuardrails.creditLimit.test.ts
  src/lib/splitGroupPostChecks.test.ts src/pages/InvoiceDetail.test.tsx`: 203 passed, 0 failed.
- GREEN: `vitest run src/__tests__/browserTableMaintenanceGrants.test.ts src/lib/rpcContracts.test.ts
  src/lib/rpcIdempotencyScope.test.ts src/lib/rpcFixtureLiveDiff.test.ts`: 134 passed, 0 failed.
- `node --test scripts/smoke/credit-exposure-rep-scope.test.mjs`: 3 passed, 0 failed;
  newest definition, both hashes, exact old definition restored, and only the new body block differs.
- `npm run typecheck`: passed. Targeted ESLint on the four changed TS files: passed.
  `git diff --check` and `node --check scripts/smoke/prove-credit-exposure-rep-scope-real-schema.mjs`: passed.
- `node scripts/check-migration-hard-rules.test.mjs`: 140 assertions / 33 scenarios passed.
  `node scripts/check-migration-stamp-collision.test.mjs`: 10 passed.
  `node scripts/check-migration-drift.test.mjs`: 13 passed.
- These `node` guard suites also passed: `scripts/next-migration-stamp.test.mjs`,
  `scripts/restamp-migration.test.mjs`, `scripts/check-doc-drift.test.mjs`,
  `scripts/smoke/later-migration-redefines.test.mjs`, `scripts/lib/migration-restamp-hint.test.mjs`,
  `.claude/hooks/migration-rename-warn.test.mjs`, `.claude/hooks/dollar-quote-warn.test.mjs`,
  `.claude/hooks/migration-ordering-lib.test.mjs` (28 assertions),
  `.claude/hooks/migration-prerequisite-lib.test.mjs`, `.claude/hooks/migration-pending-lib.test.mjs`
  (70 assertions), `.claude/hooks/sql-safety.test.mjs` (23 assertions),
  `scripts/refresh-applied-migrations.test.mjs` (10 assertions),
  `scripts/list-post-baseline-migrations.test.mjs` (555 replay, 9 one-shot withheld), and
  `scripts/smoke/supplier-pricing-phase1a-artifact-hashes.test.mjs` (7 live/3 replay artifacts).
  Suites without numeric summaries report pass only, not invented counts.
- `npm run check:docs`: passed after correcting this record's first paragraph and SQL SHA pin.
  The earlier formatting failures also caused 3 RPC-contract failures; all passed on rerun.
- `node scripts/check-migration-hard-rules.mjs --audit-all`: exit 0, 1392 files inspected;
  reports one pre-existing RLS policy omission in `20260221200000_rate_limiting.sql`.
  An exploratory `--help` invocation exited 2 because this tool has no help flag.
- `npm run check:agent-guidance`: FAILED, 11 unchanged configuration checks:
  auto-allow for `Bash(git push:*)` plus execute_sql/apply_migration for the three Supabase
  tool-name variants (7 checks); deploy_edge_function approval for those variants (3);
  and `production-gate roots are derived from the hook manifests` (1). No agent settings changed.
- Real-schema prover: FAILED before DB setup, Docker socket `operation not permitted`.
  No SQL behavior assertion ran. Reviewer must confirm body/catalog pins, successful apply,
  off/on-split behavior, Admin/Office behavior, transaction refusal and reverse/reapply locally.

Changed files: the migration; its reverse SQL; real-schema prover; integrity test; this migration
record; the changelog fragment; `src/lib/creditLimitGuard.ts`; `src/types/index.ts`;
`src/lib/creditStatusLine.test.ts`; `src/hooks/useGuardrails.creditLimit.test.ts`.
No remaining business question was needed for implementation. Taha owns local DB validation and
subsequent review/delivery; the migration remains unapplied.
