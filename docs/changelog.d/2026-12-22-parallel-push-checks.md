## 2026-12-22 - Push checks run side by side

`.husky/pre-push` now runs its five slow checks together instead of one after another: the Phase 3C private-artifact scan, the whole-app list tests, the type check and code health overlap, and the build starts when the scan passes. No check was removed or narrowed, and any failure still blocks the push. One push now reports every slow-check failure instead of only the first.

Why: on 2026-12-22 four pushes took 5 to 6 minutes each. The same five checks timed once each way on one PC took 365 seconds in sequence and 130 seconds together. The gain is smaller when the PC is busy.

`scripts/prepush-needs-build.test.mjs` drives the real hook with stubbed checks: they must overlap, the build must wait for the scan, and each check alone must block the push.
