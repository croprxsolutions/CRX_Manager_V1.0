## 2026-12-29 - The "job invoiced" history line and the Watchdog limits are tighter

New migration `20270507090000_billing_guards.sql` (not applied anywhere live; goes after `20270507080000`).

- **History line.** The line in the activity feed that says a job was billed is now written only by the billing functions.
- **Watchdog limits.** Only an admin's run of the check uses the limits sent with it. A sales rep's run uses the standard limits (10% acres, 3 times the suggested rate), without an error. The screens already send these, so nothing looks different.
