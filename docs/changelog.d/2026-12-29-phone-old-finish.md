## 2026-12-29 - Applicator phone: a corrected tank's finish can be recorded again

Screen only. It needs `20270504230000_tank_leftover_is_current.sql` in the database first; before that the phone works as it does today.

- When a tank was corrected after its finish was recorded, the phone says so, shows the old finish, and lets the applicator record it again with a work entry. Before, only the mixer or the office could, and the job could not close until they did.
- The old gallons still count toward what the tank held until a new finish is given.
- When the finish is up to date, the phone no longer says to ask the office about it.
- When the rig has mixed another tank since, or the next tank already took what was left, the phone says nothing was saved, how to save the work, and who can record the finish.

Contract: `docs/plans/2026-12-29-phone-old-finish-CONTRACT.md`. Browser test: `applicator-phone-old-finish.spec.ts`.
