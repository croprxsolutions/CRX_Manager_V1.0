# A tank correction can add a product that was left out (#4649)

## Outcome

On the mixer tablet, correcting a tank can put on a product that was in the tank when it was mixed but was not listed. Stock is taken for it once, and the leftover carried to the next tank includes it. A tank corrected to water only can be fixed the same way.

## What the database already does (no migration)

Read in the newest bodies: `correct_field_load` (`20270502010000`), `_field_load_create_revision` (`20270417120000`), `_field_load_store_inputs` and `_field_load_write_stock_delta` (`20270413210000`).

- A correction sends the tank's full contents. Nothing requires a product to have been on the tank before.
- Every row goes through the same writer as a new tank: a tank-total unit, an active warehouse, a job line that belongs to a job on this tank, the source read from that line, the stock-unit conversion and its flag, and no product listed twice from one line and warehouse.
- Stock moves by the difference from the previous revision, per product and warehouse, so a new product is one draw. The Customer's own product draws none.
- The retry key is bound to the exact request, and a correction of an out-of-date revision is refused.
- A new tank asks no restricted-use question, so a correction asks none. Those answers belong to the sprayer's pass record.

`FIELD_LOAD_ADD_BLOCKED` (Mason, 2026-12-06: no product added to a mixed tank; mix a new one) applies to `add_to_field_load`, and stays. The correction form says which case it is for: a product missed when the tank was mixed, not one being poured in now.

## Rules on the screen

1. **The same row as a new tank** (`MixerInputRows`) with the same checks (`draftProblems`). An added product needs more than 0, as on a new tank. A saved row may still go to 0.
2. **Every row is saved as what the screen shows, or the form stops it and says why.** This one rule covers all rows on the form, saved, changed or added (`mixerTankLines.ts`). The database reads a row's source from the job line it names, and treats a row that names none as CRX stock. So:
   - A product with one planned line that no row has yet becomes that line, whether it is tapped, picked on a new row, or picked on a saved row. A product planned for two jobs must be tapped by job.
   - Otherwise a saved planned row changed to another product is a substitute for its own first line, as on a new tank, and any other product is unplanned CRX stock.
   - A correction is also matched to the saved tank. A row that finds an earlier row of the same product takes that row's source. The form works out the same match and stops a row that would take another source, a row the database cannot place (a third warehouse), and a set of rows the next correction could not tell apart (the same warehouse twice).
   The new-tank form uses the same rule, so a planned product removed and put back keeps its job line and source. A new tank is matched to nothing saved, so only the plan matters there. If the plan could not be read, its lines are the ones the form opened with.
3. **What a person set stays.** Picking a product never replaces a warehouse, unit or amount already entered. Only untouched boxes follow the plan. Putting a substituted row back to its planned product still restores that line's warehouse, the older rule mr-e.
4. **The plan must be readable** before a product outside it can be saved, because the form cannot tell otherwise. "Try again" rereads it. On a closed job the office's correction reads the job's lines directly, which its login already may.
5. **CRX stock beside the customer's own jug already on the saved tank** stays stopped until Mason decides.
6. **Nothing typed is lost** when a save is refused or gets no reply. The retry sends the same key, and the message says the save may have gone through and is safe to repeat.
7. **Cancelling after a save with no clear answer** reads the tank again. If the earlier correction saved, the tank as it is now is shown and the next correction starts from it. If not, the form closes, says so, and keeps the key for that tank revision, so a late save and a new one cannot both count. If the tank cannot be read, the form stays open with what was typed.

## Left out

- Adding a second source, or a second planned line, of a product the saved tank already lists (rule 5) needs a database change.

## Proof

Component tests for add, remove, duplicate, no unit, refused save, lost reply and retry. A browser run on the local database for the tank, stock rows, retry and the next tank's carried-in mix: `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts`.

## Settled for Luna

- **Second planned line not offered (Luna r1 MED 2): refuted.** Naming the second line does not save it as that line. After reading it, `_field_load_store_inputs` looks for the same product on the same job in the saved tank and overwrites the line, source and rate with that row's (`20270413210000`, the block that sets `v_line_id := v_previous_input.originating_job_chemical_id`). Offering it would file a customer's jug as CRX stock, or the reverse. Both lines are offered when the saved tank has neither. The second test in `mixer-tank-correction-add.spec.ts` shows the overwrite.
- **CRX stock beside a customer line added in the same correction (Luna r1 MED 3): fixed only where it breaks.** The database keeps the two apart by rate, now and in the next correction. They become ambiguous only when the planned line has no rate, and the form stops that. The same test shows both cases.
