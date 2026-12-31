## 2026-12-28 — Mixer tablet: a corrected tank's leftover is asked for once

New migration `20270504230000_tank_leftover_is_current.sql` (not applied anywhere live). It goes first, then the screen. Field loading is still switched off.

- After a tank is corrected, the tablet asks for its leftover again until it is recorded, and then stops. Before, it asked again every time the tablet was reloaded.
- It also asks when one of the jobs on the tank has ended and another is still open. Before, it stayed quiet and the open job could not close.
- The Loads list marks only the tanks whose leftover is out of date. Before, it marked every corrected tank.
- A carried leftover that the next tank has already taken can be recorded again with the same gallons. Before, a tank corrected just before that refused every answer, and its job could not close. No amount or stock changes.

Contract: `docs/plans/2026-12-28-tank-leftover-current-CONTRACT.md`. Database proof: `prove-field-tank-leftover-current-real-schema.mjs`.
