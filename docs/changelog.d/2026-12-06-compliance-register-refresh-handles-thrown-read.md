## 2026-12-06 - Compliance: the RUP register's Refresh and Try again handle a thrown read

Part of #3022 (follow-up to the Compliance spinner fix).

What changed: the RUP Sales Register's Refresh and Try again buttons call the register read directly, outside the tab loader. If that read threw (for example a dropped connection), the spinner stayed up and the error went unhandled. The read now treats a throw like an error reply: the spinner stops, the "could not be loaded" panel and a toast show, and the error is sent to Sentry.

Proof: a new test, `src/pages/Compliance.registerRefreshThrows.test.tsx`, makes the register read throw on Refresh. It fails on the old code (unhandled rejection) and passes now. All 13 Compliance tests pass; type check and lint are clean.

Not verified: not tried on staging in a browser.
