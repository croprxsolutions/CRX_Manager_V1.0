# Settings → Users stale save, phone clear, retry key (#2975, #2980) behavior contract

Read on `origin/staging` at `e31525329`. Sources: `src/pages/SettingsPage.tsx` (edit modal, `executeEditUser`, `adminUpdateIdem`), `supabase/migrations/20261114200000_bind_records_replay_receipts_batch4d.sql:302` (current `admin_update_profile` wrapper), `supabase/migrations/20270405130000_m8_office_role.sql:4797` (current `_admin_update_profile_replay_impl_20261015`), `supabase/migrations/20260727174805_deactivation_revokes_auth_access.sql` (turning `is_active` on lifts the sign-in block), `src/hooks/useIdempotencyKey.ts` (`getKeyFor`/`resetKeyFor`). Reuses the unmerged draft on `claude/bh2-logins` (migration `20270415100000`), narrowed to these two issues; its sign-in and company-settings parts are out of scope.

## Outcome and authority

- An admin's save from an edit form opened before another change to that user is refused; nothing is written; the form stays open with a plain message and the list refreshes. A deactivated user cannot be switched back on by a stale form.
- The form sends only fields the admin changed, so an unchanged field (active flag, role, pages) is never re-sent.
- Clearing a phone stores no phone (NULL). A blank or whitespace-only phone also stores NULL.
- A retry after a lost reply reuses the same key only for the same user and the same change; an edit to another user gets its own key and is never blocked.
- Who may act is unchanged: an active admin (`require_admin()` plus the impl's active-admin check). `SECURITY DEFINER` stays with `search_path = public, pg_temp`; EXECUTE stays `authenticated, service_role`, not `anon`.
- The screen sends `target_user_id` (a locator) and `p_expected_updated_at` (the `profiles.updated_at` it loaded). The server reads the row's current `updated_at` under a row lock and compares; it derives the actor from `auth.uid()`.

Files: one new migration (`admin_update_profile` gains optional `p_expected_updated_at timestamptz DEFAULT NULL`; impl stores blank phone as NULL; a `BEFORE UPDATE` trigger on `profiles` always advances `updated_at`), its reverse script and real-schema prover under `scripts/smoke/`, `src/pages/SettingsPage.tsx`, `src/types/supabase.ts`, tests, migration record and changelog.

Why a trigger: some profile writes (deactivation paths, other RPCs, direct admin updates) may not set `updated_at`; the version check is only sound if every write advances it. The trigger forces `greatest(clock_timestamp(), OLD.updated_at + 1µs)` so two writes in one transaction still differ.

## State and failure

- Rules that always hold: a save with a stale timestamp writes nothing; a save never changes a field the admin did not change.
- Existing rows: every profile has `updated_at` (NOT NULL default). No backfill.
- Rollout: old cached app copies omit the timestamp and send every field, so they keep today's behavior until they refresh (accepted as M1 on 2026-12-02; #2997 tracks making it required). Old callers keep their old retry fingerprint (the timestamp joins the fingerprint only when sent). User creation (`SettingsPage.tsx:775`, role after create) sends no timestamp and keeps working.
- Timing:
  - Double click: Save disables while saving; the server returns the same receipt for the same key and same request.
  - Retry after a timed-out save that did commit: same key + same request → exact replay returns the first result before the stale check, so the retry shows success, not a false conflict.
  - Two admins on one user: the second save sees a newer `updated_at` and gets `PROFILE_CHANGED_SINCE_LOADED`; the row lock serializes the check and the write.
  - Lost reply then edit of another user: different scope → different key → not refused.
  - Same key reused with a different request: refused by `check_idempotency_intent` (existing behavior).
- Undo/history: none new. Activity log line unchanged.

## Delivery

One PR. `admin_update_profile` is already live and only gains an optional trailing parameter, so the deployed app keeps working against the new database, and `rpcFixtureLiveDiff` passes (name already live). Database first on release, then app.

## Proof cases (local migrated database + local app, invented accounts)

1. When admin B saves a phone change from a form opened before admin A deactivated user U, then the save is refused, U stays inactive and the form shows the conflict. (real DB RPC as authenticated + browser)
2. When an admin clears U's phone and saves, then U's phone is NULL after reload. (browser + DB read)
3. When a save commits but the reply is lost and the admin retries the same change, then the retry returns success and writes once (one receipt, `updated_at` advanced once). (RPC with same key twice)
4. When a save to U's reply is lost and the admin then edits user V, then V's save succeeds. (browser with a forced lost reply, or RPC with distinct scoped keys)
5. When a non-admin or inactive admin calls the RPC, then it is refused. When `anon` calls it, then EXECUTE is denied.
6. When an old caller omits the timestamp, then the save works as today and an exact retry replays.
7. When the form sends only the changed phone, then role, active flag and pages are untouched even if they changed in between — covered by case 1 refusal; also prove a same-transaction double write advances `updated_at`.
8. When a user is created, then the post-create role save (no timestamp) still works.

## Challenge outcomes (Astra `gpt-6.2-astra` high, 2026-12-04, 27 findings)

Contract corrections (the build must follow these):
- **Scope of the guarantee (F1, F2, F26).** Protection covers saves that carry `p_expected_updated_at`, which the current Settings edit form always sends. Unversioned calls (old cached app copies; the post-create activation of a brand-new account at `SettingsPage.tsx:775`) keep today's behavior. This is the accepted M1 window tracked by #2997, which ends it with a required timestamp; the create path's race (another admin blocking an account in the seconds after it is created) is noted there too. Rolling back the code cannot undo an access change made in that window; an admin reviews the user list. Direct `profiles` updates allowed to admins by RLS (`profiles_update`) are not a Settings path; the trigger still advances their version so a versioned save sees them.
- **Authority before replay (F4).** The wrapper confirms the caller is an active admin (`public.is_admin()`, which checks `is_active`) before returning any stored receipt, so a caller who lost admin access cannot redeem an earlier receipt. Another admin confirms the outcome by reopening the user.
- **Version value (F7).** The form keeps the `updated_at` string exactly as PostgREST returned it (no `Date` conversion), freezes it when the modal opens, and Save stays disabled if the profile has no `updated_at`.
- **Only changed fields (F8, F9, F10).** Phone is trimmed on screen; a cleared phone is sent as `''` (never dropped by a truthiness test); `false` and `[]` are sent when they are the change. A role change always sends the resulting page list too (empty for admin), matching today's save of a role change. The server stores `NULLIF(btrim(new_phone), '')`.
- **Actor-neutral conflict (F13, F19).** Any profile write invalidates an open form. Message: "This user was changed after you opened the form. Close it and open the user again to see the latest details." Save stays disabled until the admin closes and reopens, which reloads values and version together; access changes are confirmed again on the new save.
- **Retry key (F17, F18).** Key scope = JSON of the exact request sent (target, opening version, changed fields); the hook is already per-actor. Keys live in page memory: a retry after a lost reply works while the page stays open; after a refresh, the admin reopens the user and sees the saved state. A confirmed success retires only that request's key.
- **Replay message (F23).** A replayed success shows the same success and refreshes the list, so the admin sees current values.

Refuted with evidence:
- **F15 overlapping identical requests.** `check_idempotency_intent` takes `pg_advisory_xact_lock` on the key (`20260811130000_bind_commission_payout_idempotency_to_intent.sql`), so the second waits for the first to commit, then finds its receipt and replays; it never reaches the version check.
- **F20 late response for U closing V's modal.** The modal cannot close or switch user while saving (fieldset disabled, close ignored while `savingUser`).

Out of scope, pre-existing (not changed by this PR): last-admin guard across rows (F5), the deactivation confirmation wording about sign-out timing (F6), legacy `''` phones (F11, no data change).

Added proof cases (run locally, recorded in the PR):
9. Browser network capture of an uncontested phone-only save shows only `target_user_id`, `p_expected_updated_at`, `new_phone`, `p_idempotency_key` (F8); and of a cleared phone shows `new_phone: ""`.
10. Prover: version precision is microseconds and a phone-only save leaves auth ban state and role/pages unchanged (F12, F14); `updated_at` read after the first commit equals the value after an exact replay (F22).
11. Prover: an inactive admin's fresh call and replayed call are both refused (F4).
12. Prover: old 7-argument request shape through the local API after the migration still saves (F24); reverse script then re-apply succeeds (F25).
13. Browser: a save whose reply is dropped (fetch intercepted after the server commits), then an edit to another user succeeds, then retrying the first returns success with one write (F21).

## Targeted re-check (Astra, 2026-12-04, 13 findings) — settled, no further challenge

- Retry promise narrowed (R1, R4, R6): an exact retry is promised from the same open form after a lost reply or error, while the stored receipt lasts. Once the admin closes the form, reopening the user is a check of the current state, not proof of which save landed.
- Authority (R2, R3): the active-admin check runs before the receipt helper is called, so a refused caller never sees receipt details. Authority is judged at the start of the call, as for every other admin RPC; a revocation that commits while a call waits does not undo that call.
- Conflict recovery (R5): if the admin reopens before the list refresh lands and gets a second conflict, nothing is written; reopening after the refresh works.
- Phone (R8, R9): the server strips spaces, tabs and line breaks; an omitted phone keeps the stored value; only an explicit `''` (or whitespace) clears it. Proof adds an active-flag-only save that keeps the phone.
- Role and pages are one edit (R10); the existing confirmation already lists page changes.
- Precision (R11): proof case 9 also compares the sent `p_expected_updated_at` with the exact string the list returned.
- Actor and order (R7): the hook is keyed by the signed-in admin's id; the request is always built in the same field order, so a retry produces the same key. Refuted (R13): old callers' fingerprint is unchanged because the timestamp joins it only when sent. R12 overlap: the advisory lock in `check_idempotency_intent` is the serialization; no extra proof.

## Open business decisions

None blocking. M1 (older cached apps and the post-create activation keep unversioned saves until #2997 makes the timestamp required) was recorded on 2026-12-02; restated to Mason via the desk inbox on 2026-12-04 with a recommendation to keep it.
