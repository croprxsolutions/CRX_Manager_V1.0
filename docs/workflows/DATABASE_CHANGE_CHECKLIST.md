# Database Change Checklist

Step-by-step guide for ANY database schema change. Follow every step — skipping steps causes bugs.

---

## CRX Dev reference

For Dev schema questions, use [the Dev registry](../../.claude/schema-registry.dev.json). In a current Dev task worktree, run `node scripts/regenerate-schema-registry.mjs --dev` after confirming the matching Dev database run shows `success` for its **Apply new migrations** step. A skipped step gives no proof of application. The command reads the CRX Dev schema and migration history and writes only the Dev reference. Check its source and applied names under `_meta`. Review `skipped_constraints` for checks that cannot be reduced to a list of allowed values.

In a Dev-based checkout the four schema checks (status values, generated columns, SQL columns, SQL safety) and the session-start check use this Dev registry; everywhere else they use the live one. A refusal names the reference it used. If a Dev check warns that the file is missing, damaged or mislabelled, restore it from `origin/Dev`; the live registry is never used in its place. A session-start warning lists files the Dev reference does not hold: your own new migrations are expected there until they land in Dev, so check the Dev ledger before concluding that Dev is missing one. Leave shared freshness flags in place: they record live applies, and a Dev refresh does not clear them.

**Scope of the steps below:** they cover every schema change, but applying to the live database and refreshing the live registry (Step 3) belong to a hotfix or release. A Dev pull request's migration is applied by the `Dev database` run after the merge; then refresh the Dev registry with the command above.

## Before You Start

1. **Read the existing schema** — check `docs/reference/database-schema.md` to understand what already exists
2. **Read the canonical SQL patterns** — use `docs/reference/sql-canonical-patterns.md` for SECURITY DEFINER, actor binding, idempotency, and mutation-result shapes
3. **Check for related tables** — if you're adding a column to `orders`, think about whether `order_items`, `deliveries`, or `invoices` also need changes
4. **Plan the migration** — write out what SQL you need before creating the file
5. **New functions with app callers? Split database-first from the start.** One PR cannot land a migration together with `src/` code that calls its new RPCs, because `src/lib/rpcFixtureLiveDiff.test.ts` fails until those functions are live. Put the migration, its `docs/reference/migrations.d/` record, its proofs and its changelog note in a database-only PR, and name that PR's owner. Database-first works only when the migration still accepts every write the live app sends; if it refuses a write that current `src/` code still makes, land the app change that stops sending it first, or plan one coordinated cutover. Apply it and merge it first; its stamp goes stale if other migrations go live ahead of it (re-date it with `node scripts/restamp-migration.mjs <old-stamp>`, which keeps a clean Sol proof when only the stamp changed). **When you split an existing PR, delete the migration, its record and its proofs from the app PR at split time.** The app PR keeps only the screens, the RPC callers and its changelog line. If you leave the app PR's copy in, a restamp of the database PR puts the same SQL on `main` twice.

---

## Step 1: Create the Migration File

### File naming convention
```
supabase/migrations/YYYYMMDDHHMMSS_description.sql
```

Example: `20260226150000_add_notes_to_deliveries.sql`

- Get the timestamp prefix from `npm run next-migration-stamp -- --live <live high-water>`; it is above `origin/main`, every local worktree, every open PR and the live high-water you pass
- Use snake_case for the description
- Keep the description short but clear

### Where the file goes
```
supabase/migrations/
```

### CRITICAL RULE: Never modify existing migration files. Always create a NEW one.

---

## Step 2: Write the SQL

### Every new TABLE must have:
```sql
-- 1. The table itself
CREATE TABLE IF NOT EXISTS public.my_new_table (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  -- your columns here
);

-- 2. RLS enabled (MANDATORY — no exceptions)
ALTER TABLE public.my_new_table ENABLE ROW LEVEL SECURITY;

-- 3. RLS policies — DECIDE THIS TABLE'S ACCESS MODEL FIRST. The SELECT below
--    lets EVERY active profile read EVERY row; use it only for data all staff
--    may see. For role- or owner-restricted data, replace the USING clause
--    with the table-specific predicate (a role helper such as
--    (select public.is_admin()), or an ownership check).
--    "All authenticated" means an ACTIVE profile, never USING (true) — a
--    deactivated profile is still authenticated (convention since
--    20260727174657_broad_reads_require_active_profile.sql).
DROP POLICY IF EXISTS "my_new_table_select" ON public.my_new_table;
CREATE POLICY "my_new_table_select" ON public.my_new_table
  FOR SELECT TO authenticated
  USING ((SELECT public.is_active_profile()));

-- 4. Updated_at trigger (drop-then-create keeps the file re-runnable)
DROP TRIGGER IF EXISTS set_updated_at ON public.my_new_table;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.my_new_table
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- 5. Indexes on frequently queried columns
CREATE INDEX IF NOT EXISTS idx_my_new_table_created_at
  ON public.my_new_table(created_at);
```

### Column naming conventions
| Convention | Example | Rule |
|-----------|---------|------|
| Boolean prefix | `is_active`, `is_planned`, `is_quick_delivery` | Always use `is_` prefix |
| Timestamp suffix | `created_at`, `updated_at`, `expires_at`, `cancelled_at` | Always use `_at` suffix |
| Foreign key suffix | `customer_id`, `order_id`, `product_id` | Always use `_id` suffix |
| Money columns | `balance_cents`, `unit_price_cents`, `line_total_cents` | Always use `_cents` suffix, bigint type |
| Status columns | `status TEXT NOT NULL DEFAULT 'draft'` | Use TEXT with a sensible default |

### Making migrations idempotent
Always use these patterns so the migration can be re-run safely:
```sql
-- Tables
CREATE TABLE IF NOT EXISTS ...

-- Columns
ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...

-- Policies (drop then create)
DROP POLICY IF EXISTS "policy_name" ON table_name;
CREATE POLICY "policy_name" ...

-- Triggers (check first)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trigger_name') THEN
    CREATE TRIGGER ...
  END IF;
END $$;

-- Functions
CREATE OR REPLACE FUNCTION ...

-- Indexes
CREATE INDEX IF NOT EXISTS ...
```

---

## Step 2b: CHECK Constraint & Function Safety (CRITICAL)

> These rules were added after 40+ bugs were caused by migration drift in March 2026.

### If your migration touches a CHECK constraint:
1. **BEFORE writing SQL**, query the existing constraint values
2. Your new CHECK MUST include ALL existing values plus any new ones
3. Never assume you know all the values — other migrations may have added values you don't know about

### If your migration creates or modifies a function:
1. Check if overloads exist: query `pg_proc` for the function name — should return exactly 1 row
2. If overloads exist (>1 row), you must DROP all overloads and recreate a single version
3. Every `SECURITY DEFINER` function must include `SET search_path = public, pg_temp`
4. Every mutating RPC must accept and enforce `p_idempotency_key text DEFAULT NULL` (`AGENTS.md` hard rule; see `docs/reference/sql-canonical-patterns.md`)

### If your migration rewrites a trigger function:
1. Search ALL migrations for previous versions of the trigger function
2. Read the LATEST version to understand what logic exists
3. Your rewrite must preserve all critical logic from previous versions

---

## Step 3: Review, THEN Apply the Migration

> **Do NOT paste migration SQL into the Supabase Dashboard SQL Editor.** That path skips
> every guard this project has (migration-review proof, the apply-guard hook, the Codex
> gate, and Mason's approval) and leaves no record in `schema_migrations` — the file on
> disk and the live database silently drift apart. It caused exactly the incidents the
> guard system was built to stop. (Rewritten 2026-07-16 — the old text here predated the
> guard system and taught the dashboard path.)

The only sanctioned way to apply a migration to the live database:

1. Run `/migration-review` on the migration file. It dispatches the security/drift
   reviewers and, if clean, stamps the apply-guard proof for this exact file content.
2. Every migration also needs a fresh independent `gpt-6.2-sol` high-effort Codex review of
   this exact migration content — the content-bound Sol proof in `AGENTS.md`; a clean
   Luna round does not count (the `/migration-review` flow mints it; the apply-guard checks it).
3. Authorization (`AGENTS.md`, Mason's autonomous-landing rule, 2026-09-26; CodeRabbit
   approval dropped 2026-10-19): when a fresh exact-SHA Sol review of the frozen final head is
   clean and every required check is green, the agent applies the change's NON-destructive migration
   (its GRANT/REVOKE lines routine, none widening access) through the migration-apply-guard proof gate (both reviewer proofs and a fresh content-bound
   Sol proof, each under 24 hours since 2026-10-29, with live state re-checked at apply), in any session, no ask. Three kinds are Mason's: a
   migration that DELETES data (rows or data-bearing tables/columns), one that OVERWRITES
   existing rows, and one that CHANGES WHO CAN ACCESS WHAT (anything beyond routine lock-down
   lines on objects it creates). Each needs Mason's own approval of that exact file, given by
   chat reply (Mason, 2026-09-29; by reply instead of Windows Hello since 2026-10-09); the apply
   gate refuses them without it: once every proof above is fresh, run
   `node scripts/owner-approve-migration.mjs supabase/migrations/<file>.sql` from the PR's
   checkout. Show Mason the plain-English summary it prints (with its Reference line) as the
   last message of your turn, ask him nothing else in that message, and wait for his reply in the
   conversation that showed it (since 2026-11-23 any conversation, and any session may then apply
   it, so a merge captain carries his yes): `I approve` as a whole message (since 2026-10-13;
   `approve <code>` also works; he can send it from his phone). If you say anything else
   first, show the request again: a plain `I approve` only counts when your last message before it
   shows the Reference line. The
   `owner-approval-prompt.mjs` hook records it; the approval covers that file, PR and head, once,
   for 30 minutes after he replies, and every other check in this list still applies. Never send
   the reply yourself or relay it from another session; a GitHub approval, label or comment is
   not that approval (agents act through his GitHub token). See `docs/manual/OWNER_PLAYBOOK.md`.
4. Apply through the gated file-bytes caller: dry run with
   `node scripts/apply-migration-file.mjs supabase/migrations/<file>.sql` (transmits nothing),
   then the same command with `--confirm`. It asks the same rule book as the apply-guard hook
   (`.claude/hooks/migration-apply-lib.mjs`) and transmits only on "allow". It is the only
   door that accepts Mason's chat-reply approval, and it uses the approval up before
   transmitting; see
   `docs/reference/agent-guardrails.md`. The Supabase MCP `apply_migration` tool goes through
   the same gate, but the current tool sends only `{name, query}` with no `project_id`, so the
   gate's exact-project check refuses it — do not try to work around that.
5. If the apply fails, do NOT retry variations against live — fix the migration file,
   re-run `/migration-review`, and apply again through the same gate.
6. After a successful schema change, run the `regen-schema-registry` workflow against
   that same database source. Do not use stamp-only mode as a substitute for live
   introspection; the schema-aware hooks must see the new columns and constraints.
   **Provers apply the candidate with `applyAsOneMessage`** (`scripts/smoke/undo-paths/harness.mjs`): it
   sends the file as one `BEGIN ... COMMIT` message like `apply-migration-file.mjs`, so a
   `statement_timestamp()` vs `transaction_timestamp()` guard fails in proof, not on the live apply (#3150).
   Self-test: `node scripts/smoke/undo-paths/apply-as-one-message.selftest.mjs`. Use an `ON COMMIT DROP` marker, not timestamps.
   **The harness reuses its replayed database.** A run with the same migrations before the candidate, baseline,
   harness, image and day starts from a copy of it in its own container, and says so (`from replayed snapshot`).
   After changes to the builder or its snapshots, run `node scripts/smoke/undo-paths/snapshot.integration.mjs`
   locally with Docker. It compares a fresh build with an actual restore and fails if the restore falls back to a rebuild.
   `CRX_PROOF_FRESH=1` rebuilds from scratch (CI always does). Set it for a proof you cite as live-apply evidence.
7. **Plan one follow-up commit if the migration adds or replaces a function.** Three checks
   compare files with the live database, so they pass before the apply and fail only after it
   (WP-PM-10, #1486/#1494, 2026-11-05). Name this commit in the PR plan and push it right
   after the apply, before the merge:
   - **Smoke body pins** (`scripts/smoke/`): re-pin any smoke or prover that pins the old
     function body, then run that smoke live.
   - **Sweep allowlist** (`scripts/db-invariant-sweeps/allowlist.json`): run
     `npm run db-sweeps:live`; a new or changed function a sweep flags needs a reviewed entry
     (or a fix), never a blanket one.
   - **Live function list** (`src/lib/rpcFixtureLiveDiff.test.ts`): a new function name needs
     the saved list, count and md5 refreshed from live.

---

## Step 4: Update TypeScript Types

After changing the database, update the TypeScript interfaces:

### File: `src/types/index.ts`

Add or modify the interface that matches your table. Example:

```typescript
// If you added a 'notes' column to deliveries:
export interface Delivery {
  // ... existing fields ...
  notes: string | null;  // ADD THIS
}
```

### Rules
- All shared interfaces go in `src/types/index.ts`
- Use `string | null` for nullable columns
- Use `number` for bigint cents (TypeScript doesn't have bigint in JSON)
- Use `string` for UUIDs and timestamps
- Use `boolean` for `is_` prefixed columns

---

## Step 5: Update Affected Components

Find and update every file that uses the changed table:

1. Search the codebase for the table name (e.g., search for `'deliveries'` in `.from()` calls)
2. Update any `.select()` calls that need the new column
3. Update any forms or display components that should show the new data
4. Update any RPC functions that reference the table

---

## Step 6: Verify

Run these commands (or ask Claude to run them):

```bash
npm run typecheck    # Catches type mismatches
npm run build        # Catches import/compile errors
npm run test         # Catches broken tests
```

If `typecheck` fails, it usually means you forgot to update `src/types/index.ts`.

---

## Common Mistakes

| Mistake | Consequence | Prevention |
|---------|------------|------------|
| Forgetting RLS on new table | Data exposed to unauthorized users | Always add RLS + policies in the same migration |
| Forgetting `updated_at` trigger | `updated_at` never changes | Always add a `public.update_updated_at()` trigger for new tables |
| Modifying an existing migration | Migration won't re-run (already applied) | Create a NEW migration file |
| Using `FLOAT` for money | Rounding errors in financial calculations | Always use `BIGINT` for cents |
| Forgetting to update types | TypeScript compile errors or missing data | Always update `src/types/index.ts` |
| Not making migration idempotent | Fails on re-run | Use `IF NOT EXISTS`, `DROP ... IF EXISTS` |
| Using bare `auth.uid()` in RLS | Performance issue (evaluates per-row) | Use `(select auth.uid())` (evaluates once) |
| Forgetting indexes on FK columns | Slow queries on large tables | Add index on every `_id` column |
| **Rewriting CHECK without reading existing** | Removes values other functions rely on — causes runtime crashes | Query existing values first, add yours to the list |
| **Creating function overloads** | PostgREST calls the wrong version — your fix never runs | Check pg_proc for existing overloads before CREATE OR REPLACE |
| **SECURITY DEFINER without search_path** | Function fails when called from trigger context | Always add `SET search_path = public, pg_temp` |
| **DROP FUNCTION without replacement** | Deletes the only working version — RPC calls fail with "function not found" | Verify replacement exists BEFORE dropping |

---

## Quick Reference: Adding a Column

The most common database change. Here's the minimal checklist:

1. Create migration file: `supabase/migrations/YYYYMMDDHHMMSS_add_column_name.sql`
2. SQL: `ALTER TABLE public.table_name ADD COLUMN IF NOT EXISTS column_name TYPE DEFAULT value;`
3. Apply through `/migration-review` → `scripts/apply-migration-file.mjs` (see Step 3 above — never the Dashboard SQL Editor)
4. Update interface in `src/types/index.ts`
5. Update components that use this table
6. Run `npm run typecheck` and `npm run build`

---

## Adding an Index on a Large Table (`CREATE INDEX CONCURRENTLY`)

> Use this pattern when adding an index to a table that has live writes you don't want to block.
> The canonical example is `supabase/migrations/20260511070000_perf_fk_indexes.sql` (perf sweep #3).

### Why CONCURRENTLY exists

`CREATE INDEX` takes an `ACCESS EXCLUSIVE` lock on the table for the entire build — every read AND write is blocked until the index finishes. On a multi-million-row table that can mean minutes of downtime.
`CREATE INDEX CONCURRENTLY` builds the index in two passes without blocking writes. The cost: it takes ~2× longer overall and **cannot run inside a transaction block** (Postgres rejects it).

### The deployment trap

Every "transactional" migration runner — including `apply_migration` on the Supabase MCP — wraps each file in `BEGIN; ... COMMIT;`. Inside that wrapper, `CREATE INDEX CONCURRENTLY` fails with:
```
ERROR: CREATE INDEX CONCURRENTLY cannot run inside a transaction block
```

**There is currently NO autonomous live path for a CONCURRENTLY migration — it parks for Mason.**
Every route is hard-blocked by design (verified 2026-07-16, Codex review):

| Path | Why it does not work |
|------|----------------------|
| `apply_migration` MCP | Wraps the file in a transaction — CONCURRENTLY fails immediately. |
| Supabase MCP `execute_sql` | `live-testdata-guard` denies raw DDL outside a `BEGIN;...ROLLBACK;` smoke test ("schema changes must travel the migration gauntlet") — and CONCURRENTLY cannot run inside a transaction, so the smoke-test escape does not apply either. Historical note: perf sweep #3 (2026-05-11) used this path BEFORE the guard existed; that workflow is closed now. |
| `supabase db push` / `supabase migration up` (any spelling) | Blocked by the bash-safety hook — they apply ALL pending local migrations at once, bypassing the review gate. |
| Direct `psql -f file.sql` | Local dev only. NEVER against production. |

What to actually do: (1) for small or low-write tables, use plain `CREATE INDEX IF NOT EXISTS`
(no CONCURRENTLY) in an ordinary migration through the normal Step 3 gate — this covers almost
every case; (2) for a genuinely hot, large table, write the CONCURRENTLY migration, run
`/migration-review` on it, then PARK it and ask Mason — applying it is one of the few remaining
owner actions (he runs it himself, or a future wave extends the guard with a proof-gated
CONCURRENTLY path). Do NOT look for a way around the guards — that is the incident class this
document exists to prevent.

### File template

```sql
-- Migration: <description>
-- Source: Supabase performance advisor / specific reason
-- Goal: <one-line explanation>
--
-- supabase-no-transaction
--
-- DEPLOYMENT NOTE: Contains CREATE INDEX CONCURRENTLY. NO autonomous live
-- path exists for this file (apply_migration fails on the transaction wrap;
-- execute_sql DDL is guard-blocked; CLI applies are guard-blocked). After
-- /migration-review passes, PARK it for Mason — see the CONCURRENTLY section
-- of DATABASE_CHANGE_CHECKLIST.md.
--
-- IF NOT EXISTS makes the file replay-safe — re-running is a no-op.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_<table>_<column>
  ON public.<table> (<column>);

-- ... repeat for each index ...

-- Verification: run separately as a regular SELECT (not part of this file)
-- SELECT count(*) FROM pg_indexes
-- WHERE schemaname='public' AND indexname IN ('idx_...', 'idx_...');
```

### Quick checklist

1. **Need this only on tables with significant size or write traffic.** Empty / low-traffic tables: plain `CREATE INDEX IF NOT EXISTS` is fine and runs inside a transaction.
2. **Put the `-- supabase-no-transaction` marker on its own line near the top.** Supabase CLI looks for the literal substring.
3. **Always pair with `IF NOT EXISTS`** so the migration is replay-safe (CONCURRENTLY can leave invalid indexes behind on failure; `IF NOT EXISTS` won't re-attempt a name that already exists, so check `pg_indexes WHERE indisvalid = false` after a failed run and DROP any invalid index manually before retry).
4. **Verification block goes in a separate execution**, not inside the file. CONCURRENTLY can't run alongside other statements in one transaction, and a verification SELECT inside the file would force one.
5. **Run `/migration-review`, then PARK the file for Mason** — there is no autonomous live path for CONCURRENTLY files (see the table above: apply_migration fails on the transaction wrap, execute_sql DDL and CLI applies are hard-blocked by the guards). Prefer plain `CREATE INDEX IF NOT EXISTS` through the normal gate whenever the table is small or low-traffic.
6. **After apply, query `pg_indexes`** to confirm all expected `idx_*` names exist and `indisvalid = true`.
