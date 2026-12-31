# Contract: the tablet knows whether a corrected tank's leftover is up to date

**Today.** `field_loads.leftover_recorded_revision_id` holds the mix the leftover was recorded for. A job cannot close while it differs from `current_revision_id`. `get_field_load` does not send it, so after a correction the tablet guesses: a corrected tank with a leftover may need it again. The tablet remembers a leftover it saved itself only until it is reloaded. After that it asks again for one already recorded, and the database refuses the second answer.

## Behavior

1. Each saved tank the tablet reads also says `leftover_is_current`: true when a leftover is recorded and was recorded for the mix the tank holds now, the same test closing a job uses. False otherwise, also when none is recorded.
2. The tablet asks "Record leftover again" only when a leftover is recorded, the tank was corrected, the answer is not `true`, and a job on the tank is still open.
3. It asks when **any** job on the tank is open. Today it asks only when all are, so an open job that shares a tank with an ended one could be kept from closing with nothing on the tablet saying why.
4. The Loads list says a leftover is out of date only for a tank where that is so.
5. A tank answered without the new value (the database not updated yet, or a stored reply from before) is treated as today: the tablet asks, unless that leftover is the last one it saved since it was opened, and says only that the leftover may be out of date. The Loads list then says nothing. What the tank says wins over what the tablet remembers.
6. A carried leftover that a later tank has already taken can be recorded again as it is: the same gallons, still carried. Found by the plan review and reproduced: correct a tank, then mix the next one, which takes the carried leftover. The first tank then refused every answer, so its job could never close. Any other amount or disposition is still refused.

## Not changed

Who may read a tank, record a leftover or correct a tank. How much a later tank took. That only the rig's latest tank can be newly marked carried. What closes a job. Stock, usage, billing and every saved row. The leftover follows a correction in the same cases as today. The phone's rule changes in the same PR: `2026-12-29-phone-old-finish-CONTRACT.md`.

## Database

`20270504230000_tank_leftover_is_current.sql` re-emits two functions: the private read `_field_load_public_json(uuid)`, from `20270504210000`, with the one key added, and `record_field_load_leftover`, from `20270413210000`, with one condition changed (6). Bodies pinned before and after; owner, settings and grants unchanged. No table, row, stock, money or permission change. Database first, then the screen. The other way round nothing is saved wrongly (5), but the tablet's advice to enter a taken leftover "the same as shown" is refused until the database is updated.

`confirm_field_load` builds its reply before it stamps a leftover entered with a new tank, so that one reply says false for a tank that is up to date. The tablet does not ask then, because a tank never corrected is never asked about (2).

Undo: `scripts/smoke/field-tank-leftover-current-reverse.sql`. The screen may stay; it asks as today.

## Proof

- Real-schema database cases: none recorded; recorded with the tank; corrected after; recorded again; corrected on a closed job; one job completed and one open; one ended and one open; corrected after the leftover was carried on, and before it (6, with amounts and stock compared). In each, the value agrees with whether closing is refused for the leftover.
- Screen tests: reload after recording again does not ask; corrected after recording asks; a tank with one ended and one open job asks; no value asks as today; the tank's answer wins over the tablet's memory; the Loads list.
- The practice app: correct, record, reload.

## Left out

- The applicator phone: `docs/plans/2026-12-29-phone-old-finish-CONTRACT.md`, in the same PR, reads `leftover_is_current` there.
- A repeated first save of a tank shows the tank as first saved, even if it was corrected in between. Correcting it or recording its leftover reads it again first.

## Moved onto Dev, 2026-12-31: findings and answers

Two Opus database reviews on `12734cbfbe`: 0 BLOCKER, 0 HIGH, 2 MED, 11 LOW (six of them about the phone: its own contract).

- **Fixed:** `rpc-functions.md` describes both functions; this contract no longer says the phone keeps its rule, nor that the order does not matter; the
  migration refuses by name outside one transaction.
- **The number must be the highest when it lands** (MED): checked right before the merge.
- **The phone's pass save still refuses a taken carry recorded again** (LOW): on purpose, see `2026-12-29-phone-old-finish-CONTRACT.md`, item 6.
- **Access is not checked again after waiting for a busy tank** (LOW, older): on Mason's private findings list.
- **The undo's last check compares less than the migration's** (LOW): the proof's case U2 compares owner and grants.

Luna on `38ebe3f30c`: 0 BLOCKER, 0 HIGH, 2 MED, 1 LOW (one MED is about the phone). Access is not checked again after waiting for a busy tank (MED, older): as above, on Mason's private findings list. The browser walk leaves its invented job in the local test database (LOW): as the other walks do; each run uses new names.

Sol, advisory, on `9a5cda9b22`: 0 BLOCKER, 0 HIGH, 12 MED, 6 LOW. Those about the phone are in its own contract.

- **Fixed:** this contract said the phone keeps its own rule (18).
- **A leftover with more than 15 digits could not be typed back exactly** (11): gallons are typed, with a few decimals at most.
- **"Corrected" is also said after an addition** (14): nothing can be added to a mixed tank since 2026-12-06 (`FIELD_LOAD_ADD_BLOCKED`).
- **The undo could cross a later migration applied in the same second** (12), **and its last check compares less than the migration's** (15): undos are run
  by hand, one at a time; the proof's case U2 compares owner and grants.
- **The browser walk leaves its invented job in the local test database** (17): as above.
