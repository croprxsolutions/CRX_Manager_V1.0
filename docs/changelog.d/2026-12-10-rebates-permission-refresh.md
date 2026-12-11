## 2026-12-10 - Rebates closes when Page Access is revoked mid-session (KI 2026-12-03 closed)

The logged follow-up asked that an already-open Rebates page clear its data when Page Access revokes it. Current code already does this: the sign-in refresh on tab focus re-reads the profile, `ProtectedRoute` then redirects away from `/rebates`, and the page (which keeps all rebate data in its own state) unmounts. The database already enforces Rebates access on every request. No app behavior changed; this adds a regression test in `src/__tests__/rebatesPageAccessRefresh.test.tsx` and removes the known-issues entry.

Proof: the new test fails if the route's access check is disabled (checked by temporarily doing so) and passes with the real code. The claim-retry item is parked separately and untouched.
