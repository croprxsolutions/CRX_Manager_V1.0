## 2026-12-22 — Open tabs quietly re-check their own access every three minutes

A tab left open and in front used to keep the profile it loaded until the browser re-confirmed the sign-in (usually when the tab regained focus). Now, while someone is signed in, the app re-reads only their own profile row every three minutes, but only when the tab is visible and the device reports it is online. If an admin turned a page off or deactivated the person, the page closes within about three minutes with no click, through the same redirect that already existed.

- Reuses the existing silent profile read: no loading screen, no retries (the next tick is the retry), no error report, and a failed read keeps the screen as it is. Field phones on weak signal are never signed out or blanked by a failed re-check.
- The timer skips its turn while another profile read is running. A focus re-check or "Try again" can still start during a timed read, as before; the newest reply wins.
- Stops on sign-out, a different user and unmount. Hidden tabs and offline phones skip the tick and catch up on focus as before.
- An unchanged result keeps the very same profile object, so open forms are not re-rendered or reset.
- Load: one small single-row read per open, visible tab, about 20 an hour. This changes only how soon the screen follows an access change. It adds no database enforcement.
- Closes the known issue "Refresh access for an already-open Rebates page"; its entry is removed. Deliberate choice kept: a failed re-check does not sign anyone out. Known limit: if a rebate claim save lost its reply and access is then turned off, the form closes and re-entering the claim later can create a second one (`2026-12-03-rebates-claim-retry`).
- No migration. Proof: new unit tests in `src/contexts/AuthContext.test.tsx` (fail without the change) and a local two-session browser run, `scripts/local-app/e2e/access-profile-recheck.spec.ts`, using a faked browser clock on the invented user's tab only.
