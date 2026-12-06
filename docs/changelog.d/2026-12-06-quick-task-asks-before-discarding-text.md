## 2026-12-06 - Quick Task: asks before closing a form with typed text

- Part of #2715 (Team Board audit follow-up: Quick Task asks before dropping typed text, like the Team Board form).

### What changed
- The Quick Task and Schedule callback form (opened from orders, deliveries, customers, jobs, purchase orders and the dashboard) used to close on Escape, an outside click, the X or Cancel and throw away whatever was typed.
- If anything changed since it opened, closing now asks "Discard this task?" (or "Discard this callback?") with Keep editing and Discard, the same as the Team Board form. A form left as it opened still closes straight away.

### Proof
- Two new tests in `src/components/team/QuickTaskModal.test.tsx`; the typed-text test fails on the old code.
- Team, dashboard and the order, delivery, customer, job and purchase order page tests pass (504); type check and lint are clean.

### Not verified
- Not checked in the browser.
