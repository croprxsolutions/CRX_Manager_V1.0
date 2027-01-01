## 2026-12-29 - The notice after spraying tells the right farms, each with its own day (database part)

New migration `20270506210000_notice_farms_and_days.sql` (not applied anywhere). The screens that show the list are in `2026-12-29-spraying-notice-from-invoice.md` and go in with it, in the same step: it is never applied without them, on the live system or in the practice app.

- **Tank-stock jobs:** the notice goes to the farms set to pay for each pass, as billing reads it. Before, it could go to a farm that is not billed and miss one that is. Each farm also has its own last spray day.
- **Ordinary jobs:** nothing changes, except that a sprayed field with no split goes to its owner, as Split Billing bills it, and a sprayed field that was later taken off the job still counts.
- Voiding, sending back or billing again does not change who is told. Nobody is told while a correction is open.
- A retry of a notice keeps the days it was recorded with, and shows each farm only the fields recorded for it then that it still pays for. It never adds a field.
- A new read, `preview_job_post_notice`, gives that list before sending: farm names, days, and who has no email on file.

Contract: `docs/plans/2026-12-29-notice-farms-and-days-CONTRACT.md`. Proof: `scripts/smoke/prove-notice-farms-and-days-real-schema.mjs`, on a disposable database. Not verified: the screens, staging or production.
