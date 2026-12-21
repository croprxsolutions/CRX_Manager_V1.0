# Quote send: re-check the sender's role after the quote lock (behavior contract)

Read at `origin/staging` 3c2df10ce5, 2026-12-20. Source: Sol review of PR #4187 (pre-existing MED). Challenged once by Astra (gpt-6.3-astra, high), 32 findings; settled below.

## Outcome and authority

- **Business result:** whether a quote send ("Email to grower" / "Mark as presented") may freeze its version is decided by the caller's role and active state **as they are once the send holds the quote's lock**, not as they were before a lock wait. Rule (current eligibility, unchanged): an active `admin` may send any quote; an active `sales_rep` only a quote they created (`quotes.created_by`). So a caller deactivated, or moved to a role other than admin/sales rep, during the wait is refused (`INSUFFICIENT_ROLE`); an admin moved to sales rep during the wait is refused on someone else's quote (`NOT_QUOTE_OWNER`) and allowed on their own.
- **Already protected today (not new):** a quote reassigned to another creator during the wait (the wrapper re-reads `created_by` under the lock, `20260826220000:205-210`). `p_performed_by` must be NULL or equal `auth.uid()` (unchanged).
- **Smallest change:** one new migration re-emitting only the wrapper `public.create_quote_version(uuid, uuid, text, text, bigint)` (newest body `20260826220000_quote_version_restore_trust_boundary.sql:157`). Right after its `SELECT … FROM quotes … FOR UPDATE`, it locks the caller's profile row `FOR SHARE`, re-reads `role` with `is_active = true AND role IN ('admin','sales_rep')`, raises `INSUFFICIENT_ROLE` if none, and the existing owner check uses that fresh role. Every other line byte-for-byte. Precedent: `_cmp_choice` (`20270429140000:2557-2567`).
- **Guarantee, precisely:** eligibility is checked after the quote lock and held from the profile lock to commit (an admin's profile change started after that point waits; one committed before it is seen). It does not claim the caller was eligible for the whole wait (current eligibility, Astra #2/#3; same as every other CRX authority check).
- **Not touched:** `_create_quote_version_owner_impl` (Taha's unreleased `20270427160300`, `…160600`, `20270428100000`); grants, owner, mode, search_path, defaults; the screen; email sending (the email is sent by the screen after this commits, as today; Astra #15-17 are existing behavior, out of scope).
- **Files:** `supabase/migrations/<new stamp>_quote_send_role_after_lock.sql`, `scripts/smoke/quote-send-role-after-lock-reverse.sql`, a real-schema prover under `scripts/smoke/`, `docs/reference/migrations.d/` record, `docs/changelog.d/` entry, this contract.

## State and failure

- **Drift guard:** preflight pins the live wrapper's body md5, owner, SECURITY DEFINER, search_path and EXECUTE grants (pattern `20270428100000:53-73`) and refuses on any difference; postflight pins the new body and unchanged settings. One transaction, `lock_timeout` 5s.
- **Deadlock:** lock order is quotes row then profile row. `admin_update_profile` (`20270416235000`) locks only the target profile (`FOR NO KEY UPDATE`, which conflicts with `FOR SHARE`, so it waits) and no quote. The field-job authority path also takes quotes then profiles (`20270428150000:63,72`). Proven by the concurrency cases below, not only by search.
- **Idempotent replay:** the re-check sits before the cached-replay branch, so an ineligible caller's retry is refused (no new version, original kept); an eligible exact retry returns `duplicate`; a retry after another edit moved the row version still gets `IDEMPOTENCY_PAYLOAD_CONFLICT` (unchanged).
- **Existing rows:** none change; no schema change. Historical receipts and `restore_trusted_at` handling are byte-for-byte unchanged.
- **Rollout:** same signature; the deployed app already shows a failure for `INSUFFICIENT_ROLE` / `NOT_QUOTE_OWNER`. A send already running at apply time finishes on the old body (the CREATE OR REPLACE waits for no running call; the next call uses the new body).
- **Recovery:** the reverse script re-emits the `20260826220000` body (pinned), which reopens this race; use it only if the new body breaks sends. Committed sends are not touched by either direction.

## Delivery

Database-only PR to `staging`. No screen PR depends on it.

## Proof cases (disposable real-schema Postgres via `scripts/smoke/undo-paths/harness.mjs`; never production)

Concurrency cases use three sessions: A holds the quote row lock, B calls `create_quote_version` and is observed waiting (`pg_stat_activity` wait on B), C changes B's profile via `admin_update_profile` and its committed values are read back, then A commits.

| # | Case | Expected |
|---|---|---|
| P1 | Active rep, own draft, current row version | Created, quote `sent` |
| P2 | Active rep, someone else's quote | `NOT_QUOTE_OWNER` |
| P3 | Active admin, someone else's quote | Created |
| P4 | Waiting rep deactivated | `INSUFFICIENT_ROLE`; no version row, quote status, row_version, trust marker or receipt changed |
| P5 | Waiting rep moved to office | `INSUFFICIENT_ROLE`; nothing changed |
| P6 | Waiting admin moved to sales rep, someone else's quote | `NOT_QUOTE_OWNER`; nothing changed |
| P7 | Waiting admin moved to sales rep, own quote | Created |
| P8 | Profile change attempted after the send holds the profile lock | Change waits until the send commits; then applies |
| P9 | Eligible exact retry of P1's key | `duplicate`, no new version |
| P10 | Retry of a committed send by a caller since deactivated | `INSUFFICIENT_ROLE`, original version kept |
| P11 | Old body (before this migration) | Proven 2026-12-20: P4's arrangement was already refused (the private send step re-checks active role after the wait), but P6's (admin demoted to rep, someone else's quote) was created, and P8's (deactivation committed while the send was open, send then committed) both happened. The new body refuses P6 and makes P8 wait. |
| P12 | Grants/owner/mode/search_path/defaults before vs after | Identical (anon none; authenticated and service_role EXECUTE) |
| P13 | Reverse script, then forward again | Reverse restores the old body md5; forward re-applies cleanly |

## Open business decisions

None for this change. Separately (not this change), for Mason: should taking the Quotes page from a rep also block quote saves and sends in the database? Today it only hides the screen.
