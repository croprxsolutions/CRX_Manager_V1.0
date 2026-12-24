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
2. **A correction only adds a product the tank does not have** (`mixerTankLines.ts`). The database reads a row's supplier, job and rate from the job line it names. A row that names none is matched to an earlier row of that product and takes that row's supplier, job and rate. So the form never sends an unnamed row of a product the tank has:
   - A planned line that was left off is added by its button, or by picking the product when just one missed line fits and no other row has the product. Otherwise it must be tapped, by job.
   - It is not offered when the saved tank already has that product for that job, because the database would file it under the row already there. The same product planned for another job is offered: the database keeps that line's own supplier, job and rate.
   - A product nobody planned can be added only when no row, saved or added, has it. Otherwise: "this product is already on the tank. Change its amount instead." The same check applies when a saved row that names no line is changed to another product.
   - A saved planned row changed to another product is a substitute for its own first line, as on a new tank. It names that line, so the database never matches it to another row, and the product may already be on the tank (`mixer-tablet.spec.ts`, step 8).
   - A tank that already has several rows of one product keeps them, and their amounts can be corrected.
   The new-tank form uses the same picking rule, so a planned product removed and put back keeps its job line and source. A new tank has nothing saved to be matched to, so the same product from two warehouses is still allowed there.
3. **What a person set stays.** Picking a product never replaces an amount, or a unit or warehouse the person set on this form. Untouched ones follow the plan. A saved amount keeps its saved unit. Undoing a substitute still restores the planned line's warehouse (mr-e), unless the person picked one.
4. **The plan must be readable and current** before a row that was added or changed can be saved. It is read again at Save. If the office changed it meanwhile, nothing is saved, the rows are matched to the new plan, and the form asks to save again. An amount on a saved row needs no plan. On a closed job the office's correction reads the job's lines directly, which its login already may.
5. **A saved row may stay in a warehouse that has closed since.** Its box says "(closed)", and its amount can be corrected.
6. **Nothing typed is lost** when a save is refused or gets no reply. The retry sends the same key, and the message says the save may have gone through and is safe to repeat.
7. **Refused, or no answer.** Only an answer with a database code counts as refused; then nothing was saved, and Cancel closes at once. No reply, or a gateway's error page, means the save may still land. Cancel then reads the tank again. If it has changed, the tank as it is now is shown. If not, the form closes, says the correction may still go through, and keeps the key for that tank revision, so a late save and a new one cannot both count. If the tank cannot be read, the form stays open with what was typed.
8. **A repeated save is answered with the tank as it was then.** If the tank cannot be read afterwards, the tablet returns to the job list, not to that old answer.

## Left out

- A correction cannot add a second warehouse, a second source, or a second planned line for the same job, of a product the tank already has. This is rare, and nothing wrong is saved: the form says to change the amount instead. It needs a database change (`docs/manual/known-issues.d/2026-12-23-tank-correction-second-source.md`).
- That record also names a case the database still guesses at, which adding a product does not reach.

## Proof

Component tests for add, remove, duplicate, no unit, refused save, lost reply and retry. A browser run on the local database for the tank, stock rows, retry and the next tank's carried-in mix: `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts`.

## Settled for Luna

- **Second planned line of the same job not offered (Luna r1 MED 2): refuted.** Naming the second line does not save it as that line. After reading it, `_field_load_store_inputs` looks for the same product on the same job in the saved tank and overwrites the line, source and rate with that row's (`20270413210000`, the block that sets `v_line_id := v_previous_input.originating_job_chemical_id`). Both lines are offered when the saved tank has neither. The second test in `mixer-tank-correction-add.spec.ts` shows both.
