# Behavior contract: Reset Password needs a recovery link (#2977); no Login/Home loop on a bad profile (#2978)

Read at `origin/staging` 83a2e36d5 (2026-12-03). Frontend only: no migration, no RPC, no auth setting.

## Facts (with source)

- F1. `ResetPasswordPage.tsx:17-22` shows the form when `getSession()` returns any session; `:40` calls `supabase.auth.updateUser({ password })` for whoever that session belongs to.
- F2. `@supabase/auth-js` 2.119.2 (`GoTrueClient.js:403-430`): with `detectSessionInUrl` (set in `src/lib/db.ts:23`, default `flowType: 'implicit'`), a valid reset link saves the link's session and then, in a `setTimeout(0)`, emits `PASSWORD_RECOVERY` with that session. A failed or reused link returns an error and **keeps the existing stored session** ("Don't remove existing session on URL login failure"). So "any session" includes a stale one from another person on a shared computer.
- F3. `App.tsx:9` imports `ResetPasswordPage` statically, so a module it imports loads before React renders, before `_initialize` finishes (it needs a network call to read the user).
- F4. `AuthContext.tsx:84-91` sets `profile = null` after 3 failed reads but keeps `session`; `ProtectedRoute.tsx:28-36` sends no-profile and inactive users to `/login`; `LoginPage.tsx:17-19` sends any session to `/`. That is the loop.
- F5. Server side (migration `20260727174805_deactivation_revokes_auth_access.sql`, Mason 2026-07-27): deactivating a profile bans the auth user and deletes its sessions; an already-issued access token lives up to about one hour. RLS already narrows what an inactive profile reads. The screen fix does not change any server rule.

## Outcome and authority

1. **Reset Password (#2977).** One *recovery attempt* per page load, owned by a small module `src/lib/passwordRecovery.ts` that loads at app start (F3):
   - **Arrival.** At import, before the auth client finishes starting, it notes whether this page load's address carries a recovery callback (`type=recovery` in the hash; the app uses the default implicit flow, `db.ts`). No callback → the attempt is `none` at once: "Link Expired", no waiting. A callback → `waiting`.
   - **Start.** The first `PASSWORD_RECOVERY` event in a `waiting` load starts the attempt and stores that event's user id **and its access token**. Events broadcast from other tabs cannot start an attempt in a tab that did not arrive by a callback (auth-js posts every event to other tabs, `GoTrueClient.js:4418`).
   - **Ready signal.** `waiting` becomes `none` when the client's start-up (`getSession()`, which awaits `initializePromise`) resolves and one macrotask has passed without the event. auth-js schedules the event in a `setTimeout(0)` *before* `initializePromise` resolves (`GoTrueClient.js:421-429`), so FIFO timers deliver the event first. A rejected start-up → `none`. Proved in the browser with a real link.
   - **End (never re-armed in this page load).** `SIGNED_OUT`, any event for a different user, local `signOut()` (AuthContext calls `endRecoveryAttempt()`), a successful save, a 401/403 from the save, or an unknown save result.
   - **Bound write.** The save sends `PUT {VITE_SUPABASE_URL}/auth/v1/user` with the attempt's own access token (the same endpoint `updateUser` calls), not whatever session the shared client holds at that instant. So a session switch in another tab mid-submit cannot redirect the change to another account. The attempt lifetime is that token's own expiry (about an hour); token refreshes do not extend it.
   - **One submission.** An in-flight ref (not only the disabled button) lets one submission own the attempt. Results: success → terminal "Password Updated" (local state, not re-derived from the mark) and a redirect timer that is cleared on unmount; definite rejection (4xx other than 401/403, e.g. weak password) → error shown, may retry; 401/403 → attempt ended, "Link Expired"; network failure or 5xx → attempt ended, terminal message "We couldn't confirm whether your password changed. Try signing in with the new password; if that fails, request a new link." No automatic resend.
   - Server enforcement is unchanged: only a valid, unexpired link yields a recovery session. Locators: none; the user id and token come from the auth event, never from the URL.
2. **Profile failure / inactive (#2978).** `ProtectedRoute` never redirects to `/login` while a session exists. With a session it shows one full-page screen (new `src/components/auth/AccountUnavailable.tsx`) instead of the app when:
   - no profile, or the profile's id is not the session user's id (stale previous user): "We couldn't load your account. Try again, or sign out. If this keeps happening, contact your administrator." with **Try again** and **Sign out**;
   - profile inactive: "Your account is inactive. Contact your administrator." with **Try again** (for a reactivated user) and **Sign out**.
   - **Try again** calls a new `reloadProfile()` on `AuthContext` (full retries, not preserving the old profile) and shows a spinner on that button only; **Sign out** stays usable throughout. The global loader is not used, so the exit never disappears.
   - **Profile read ordering** in `AuthContext`: every read takes a sequence number; only the latest read may set the profile or end the loading state. A different user's session clears the old profile at once before its read starts.
   - **Sign out** reuses the existing `signOut()` with a device-only fallback (see "Sign out always clears this device" below), landing on Login with no session. LoginPage keeps sending a signed-in visitor to `/`; `/` shows the stable screen, so there is no bounce.
   - Role and per-page denials keep redirecting to `/` as today (active, matching profile; `RoleLanding` unchanged).
   - Screen-guarantee timing: the screen appears at the next profile read (start-up, sign-in, the existing tab-focus re-check, or Try again). A deactivated user's server access ends via the ban and session deletion (F5); a refused token refresh signs them out to Login, which is also a stable state.

## State and failure

- No stored data, money, stock or record lifecycle changes. No automatic record changes.
- Timing: covered in the attempt rules above (other-tab events, session switch mid-submit, double submit, lost response, reload → "Link Expired", leaving the page ends the attempt, so Back then Forward shows "Link Expired").
- Undo/history: a password change cannot be undone by reverting code; the account owner recovers with a new reset link, as today. Opening a valid link replaces the browser's stored session with the link owner's (Supabase behaviour, unchanged by this PR).
- Rollout: frontend only. Old open tabs keep the old page until they load the new build (the existing update prompt). Rollback = revert the PR, which restores today's behaviour.

## Delivery

One frontend PR into `staging`. No database dependency.

## Proof cases (local Docker stack, invented accounts)

1. When account A is signed in and `/reset-password` is opened with no link, or with an expired/used link, then "Link Expired" shows; A's password still works. (Browser.)
2. When A is signed in and a real recovery link for account B is opened, then the form shows; saving changes **B's** password (B signs in with the new one) and A's password still works. (Browser, link generated by the local auth admin API.)
3. When the stored session switches to another user, or signs out, while the form is open, then the form closes to "Link Expired"; a save already in flight still targets only the attempt's own account. (Unit test with the module; browser where practical.)
4. When a recovery event arrives in a tab that did not load a recovery link, then no form. (Unit test.)
5. Double submit sends one request; network failure shows the "couldn't confirm" terminal message and sends nothing more. (Unit test.)
6. When the profile read fails for a signed-in user, then the "couldn't load your account" screen shows with Try again and Sign out, and the address stays put (no Login/Home flip). Try again after the network returns opens the app. (Browser, blocking the profiles request; unit test.)
7. When the profile is inactive, then the inactive screen shows with no app content; Sign out lands on Login and stays. (Browser, local test user set inactive in the local database only; unit test.)
8. When an older profile read finishes after a newer one, then the newer result stands and the spinner is ended only by the newest read. (Unit test.)

## Challenge record (Astra gpt-6.2-astra high, 2026-12-03, 31 findings)

Adopted: 1 (token-bound write), 2 (callback-only tabs), 4/5 (single attempt, token lifetime), 6 (FIFO evidence + browser proof), 7, 10, 11, 12, 14, 15, 22, 24, 27 (rules above), 13 (two-account browser proof), 31 (screen in the outer guard).
Refuted with evidence: 20 (`profiles.is_active` and `denied_pages` are NOT NULL: `20260206172436_create_full_schema_v2.sql:53`, `20260301200000_user_page_permissions.sql:12`); 3 (returning in the same load reaches only the same person's own token-bound attempt). Adopted after compliance review: 23 (auth-js removes the stored session before the network call only for `scope: 'local'`; the default sign-out can keep it on an error, `GoTrueClient.js:3476-3512`, so Sign out falls back to a device-only sign-out).
Out of scope, unchanged server/SDK behaviour, no new risk: 9, 16, 18, 19, 25, 26, 28, 29 (noted above). 17 → proof case 7 observes what an inactive user's own read returns. 21 → wording names the administrator. 8 ("Back to Sign In" while someone else is signed in) → pre-existing, deferred as a follow-up issue.

## Open business decisions

1. What an inactive user sees during the up-to-one-hour window before their token expires. Options: (a) a full-page "Your account is inactive. Contact your administrator." with Sign out (recommended: clear, stable, shows nothing of the app); (b) sign them out automatically and show the message on Login (also fine, but a silent auto-sign-out is harder to understand and racier). Building (a); reversible. Sent to the Mason Desk inbox.

## Targeted re-check (Astra, 26 findings) and the settled corrections

Recovery attempt (supersede item 1 where they differ):
- **Link-bound start.** At import the module keeps (memory only) the `access_token` from the hash, and only when the path is `/reset-password` and the hash has `type=recovery`. A `PASSWORD_RECOVERY` event starts the attempt only if its session's `access_token` equals that hash token, so another tab's broadcast event can never start or retarget it (re-check 1, 3). A forged hash only yields the forger's own account, which they could change anyway (2).
- **Waiting is bounded:** no matching event within 15 s of import → `none` (5).
- **Leaving ends it.** When the Reset Password page has been unmounted for one macrotask (so React StrictMode's remount does not count), the attempt ends (7).
- **The in-flight lock lives in the module** with the attempt: a second save while one is pending is refused (8). The page ignores results after it unmounts and only schedules the success redirect while mounted (9).
- **Before sending,** the module checks the shared client's current session user is still the attempt's user; if not, the attempt ends ("Link Expired") (6).
- **A save that has not answered in 20 s is aborted → `unknown`** (12). Unknown-result wording: "We couldn't confirm whether your password changed. Sign out and sign in with your new password to check. If that fails, request a new link." (13).
- 10, 11, 14 → browser proof with a real link and fresh sign-ins of both accounts.

Profile reads and Sign out (supersede item 2 where they differ):
- **Newest successful result wins; a failed full read fails closed.** Each `fetchProfile` call takes one sequence number for all its retries. A successful read applies only if no newer read has applied and no newer full read has failed (Luna r1, Sol r1); a failed silent refresh changes nothing, so an older successful read still applies; a thrown query counts as a failed try; a failure clears the profile only for a non-preserving read that is still the newest started. A same-user tab-focus re-check is not started while a full read is in flight (17, 18, 19, 21).
- **Sign out and any identity change advance the sequence,** so every pending read is stale (20).
- **Only the newest full read ends the global loader;** each profile request has an 8 s timeout (three tries, about 27 s worst case), so the loader cannot hang forever (19, 22).
- **Try again keeps the current result on failure** (preserving read), so an inactive screen does not flip to "couldn't load" offline (23).
- **Sign out always clears this device:** keep today's account-wide sign-out, and if it reports an error, also do a device-only sign-out (`scope: 'local'`), which removes the stored session without the network (15). This keeps today's account-wide behaviour when online, so no new decision (16).
- 24–26 → browser proof: the inactive user's own read, Sign out during Try again then reload, reactivate then Try again.

## Settled for Luna

- Sign-out call that hangs leaves the stored session: pre-existing (staging awaited the same call), auth-js lock blocks a fallback; deferred as #3057.
- Leaving the page does not abort a sent password update: refuted, the person's own submitted change for their own link; an abort cannot stop the server.
- Local sign-out fallback itself failing: refuted, it fails only if browser storage throws; reported to Sentry.
- A ready attempt has no expiry timer: refuted, the server rejects an expired token and the page shows "Link Expired" (fail-closed).
- Waiting is capped at 15 s, so a very slow start shows "Link Expired" (Sol r1): accepted by design (Astra 5); fail-closed, the person requests a new link.
- Sign out on the check screen navigates to Login when it finishes, even if the person opened Request New Link meanwhile (Sol r1): refuted, Sign out is the action they chose and finishes in about a second; at most a typed email is lost.
- The password update has no app request ID (Sol r1): refuted, the direct token-bound call is required (no auth-js API takes an explicit token); failures are reported to Sentry.
