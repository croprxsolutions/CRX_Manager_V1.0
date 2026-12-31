# A tank that ran dry when the gallons per acre do not add up: warn (Field 2.5)

Read at `c164e40d0c`. Decided by Mason, 2026-12-26: "Warn, still let them close."

## Outcome

A 400 gallon tank with 8 gallons of a product runs dry on 40 acres. The pass says 6.5 gallons per acre, which uses 260 gallons. The spray record counts 5.2 gallons (0.13 per acre). If the whole tank went on those acres it was 8 gallons (0.20). With a label maximum of 0.15 the app gave no label warning.

The app cannot know where the other 140 gallons went, so it changes nothing. On the job's Applied tab it now says, for each pass and product, what the record says, what the rate was if the whole tank went on, and when only that higher rate is over the label maximum.

## The rule

- **Which tanks:** the ones the job already flags "neither sprayed nor recorded as left over" (`TANK_UNACCOUNTED`): more than 5% of the gallons held, leftover recorded, every pass on it with gallons per acre. The list is taken from `_field_job_flags`, not worked out again.
- **Higher rate** = the rate from this tank × (gallons held − leftover) ÷ (gallons all passes of all jobs sprayed from it). Gallons held include mix carried in. 0.13 × 400 ÷ 260 = 0.20.
- **Tank by tank.** A pass may use two tanks of which one is flagged. Only that tank's part is raised. The record has one rate for the pass, so then the tank gives both: the record's, and what it counts from this tank. The Label rates list names the rate as the tank's, never as the record's.
- **Another job on the tank still open:** its passes can still change the sum, so the Label rates line says so.
- **Timing of the maximum.** It is the one `_field_job_label_check` keeps or reads, so "would be over" shares that check's known limit when the catalog changes later (already noted under label rates, for before field stock is switched on).
- **Before the job is closed, and while a correction is open,** the filed record does not hold these numbers, so the screen says "as entered now, the pass comes to", not "the spray record says".
- **Label:** the maximum the label check uses (`_field_job_label_check`: the one kept on the job, else the product's). "Would be over" shows only when the pass is not over as recorded on any of its tanks. When both rates are over, the label list already says so. No maximum, or units that cannot be compared: the rates show without a label sentence.
- **Exactly the maximum is not over** (rates are rounded to 10 decimals first, as in the label check, so the two agree), and a gap of exactly 5% is not flagged, as today.
- **A product whose dose the record cannot work out** has no line. Closing already names that problem.
- A removed pass counts nowhere.

## What does not change

Closing, Finish correction, the filed record, the bill and its decisions, stock, holds, label notes and every other field `get_field_job_usage` returns. Nothing is stored. A note cannot be added for the higher rate, because the record does not claim it.

To settle a warning the office corrects the pass (saved again at 10 gallons per acre the record says 8, and the 0.20 goes through the ordinary label check), or records the leftover, or closes as it is.

## Database: `20270504220000_field_tank_rates.sql`

- `_field_job_tank_rates(job)`: new, private, read only. It calls `_field_job_flags`, `_field_work_pass_products` and `_field_job_label_check` and replaces none of them, so it follows whichever body is installed.
- `get_field_job_usage(job)`: one more list, `tank_rates`. Same office-only check, owner and grants.

Who may read it is unchanged: active admins and sales reps with Jobs access.

## Order, old pages, undo

Either order works. A page loaded before the update ignores the new list. The new screen with an older database shows only the tank's own message. Undo: `scripts/smoke/field-tank-rates-reverse.sql`, newest first. No data depends on it.

## Proof

`scripts/smoke/prove-field-tank-rates-real-schema.mjs`: 19 kinds of job before and after the migration (the example with a maximum of 0.15 and 0.10; a gap of exactly 5% and just over; leftover in a tote and carried; mix carried in; two jobs on one tank; one pass on two tanks, three ways; no gallons per acre; no leftover recorded; no maximum; units that cannot be compared or differ; the customer's own product; a removed pass; two rates on one tank; two products). It compares every stored row, the filed records, bills, draws and holds, corrects the example to 10 gallons per acre, checks who may read, and runs the undo. `TANK_RATES_FROM` repeats it on top of another checkout's earlier migrations. Unit tests cover the words and both screens.

## Left out

- The applicator's phone does not say this before the pass is saved. It already asks when gallons are missing.
- Stopping the close, or an "accept the gap" step.

## Moved onto Dev, 2026-12-31: findings and answers

Two Opus database reviews on `2e6e3662ab`: 0 BLOCKER, 0 HIGH, 4 MED, 13 LOW. They also read "This is Rep A's job", which is in the same PR and has no migration.

- **Fixed:** the line that a rate may be over the label says so when another job on the tank is still open; rates read "as entered now" until the job is
  closed; Close and Finish count each opening as a new try, so an earlier unasked try never silences the question (after
  "Go ahead" nothing on that job asks again while the page is open); a leftover is asked about per saved mix; a question nobody can answer any more
  counts as "Go back"; the migration refuses by name outside one transaction; the older undo of field 2.5 waits for this one's; the smoke reads the
  mix as sprayed.
- **The maximum can be older or newer than the spraying** (MED, older): see "Timing of the maximum" above.
- **A very large job** (LOW): 100 passes on 100 flagged tanks read in 0.26 seconds on the test database.
- **Left:** Assign to several jobs at once does not say whose they are (changelog). The undo also waits for unrelated later migrations, as its header says.

Luna on `19716ab6b4`: clean. Sol, advisory, on `f45b026450`: 0 BLOCKER, 0 HIGH, 6 MED, 7 LOW.

- **Fixed, each with a test:** a tank that was refused and is then mixed for other jobs asks again (2); adding, changing or removing an Applied Info
  entry asks too (4); the label line also says "can still change" when the shared tank is the lower of a pass's two (8).
- **A pass filed before the field 2.5 update could hold two rates for one product** (1): such a pass needs field stock on under the older code, and it was
  never on for real work.
- **An owner changed while the page is open** (3): it is a courtesy note, not a permission; the next opening reads it again.
- **Save Changes may ask on a second tap after a slow read** (5): "Go ahead" sends the same request, so nothing is lost or doubled.
- **The undo could cross a later migration applied in the same second** (6): undos are run by hand, one at a time, as for every other one.
- **Two tanks whose rates agree to four decimals show one rate** (7): the numbers shown are equal.
- **An old job with a mismatched booking** (9): already on Mason's private findings list. **Two reps with the same name** (10): the name shown is right.
- **Test strength** (11, 12, 13): the smoke checks one row and its rule; the case-by-case proof checks every number. Which pass a rate belongs to is
  walked in the browser with one pass. The walk's leftover test logins no longer affect the usage walk.
- **Older:** the Delete Jobs dialog can be closed while it runs, and an edited Applied Info entry has no replay key: Mason's private findings list. A new
  tank edited after a lost reply keeps its key on purpose, so it can never count twice.

Luna, whole branch, on `64dec8399d`: 0 BLOCKER, 0 HIGH, 0 MED, 2 LOW. The words above about Close and Finish were unclear: corrected. The walk's leftover
test data: as above. Gemini on the pull request: Shift+Tab from the question's text went to the wrong button, fixed with a test; its other two points
(dividing by zero, repeated ids) cannot happen, answered there.
