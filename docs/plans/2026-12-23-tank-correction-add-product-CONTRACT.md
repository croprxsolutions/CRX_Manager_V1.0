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

1. **Saved rows behave as they did before this change:** the same product change, substitute, unit and warehouse. Picking a product on a saved row never moves it to another planned line.
2. **An added row never takes its job or supplier from a product's name.** The database gives a row that names no job line the supplier, job and rate of an earlier row of that product, so the form never adds such a row for a product the tank has. Added rows come from two places only (`MixerCorrectionForm.tsx`):
   - **A button for each planned line with no row on the tank.** The row carries that line, its product and its source. Its product cannot be changed; remove the row instead. The unit and warehouse start as planned and can be changed. The button is not offered when that job already has the product on the saved tank, because the database would file the new row under the old one. The same product planned for another job is offered, and keeps its own supplier, job and rate.
   - **"Add a product that was not planned".** Its list leaves out every product that is on the saved tank, on the form, or in any plan of the tank's jobs, and the row says where to find those. It is always unplanned CRX stock.
   An added row needs more than 0. A saved row may still go to 0.
3. **A plan that cannot be read adds nothing.** If any job's plan cannot be read, there are no buttons and no list. Amounts can still be corrected. A closed job's plan is read from its lines directly, which the office may do; a login that may not gets no lines back, and that counts as unreadable.
4. **A saved row removed on the form can be put back** with one tap, exactly as it was. Buttons that would read the same also show amount, warehouse and rate, and are numbered if that is not enough.
5. **A new tank** has the same button for a planned line that no row stands for, so a planned product that was removed goes back as its own line. Its "Add a product" list is unchanged.
6. **Nothing typed is lost** when a save is refused or gets no reply. The retry sends the same key, and the message says the save may have gone through and is safe to repeat.
7. **Refused, or no answer.** Only an answer with a database code counts as refused; then nothing was saved, and Cancel closes at once. No reply, or a gateway's error page, means the save may still land. Cancel then reads the tank again and always shows what it read. If the correction is not there, it says the correction may still go through, and keeps the key for that tank revision, so a late save and a new one cannot both count. If the tank cannot be read, the form stays open with what was typed.
8. **A repeated save is answered with the tank as it was then.** If the tank cannot be read afterwards, the tablet returns to the job list, not to that old answer.

## Accepted gap: the office changes the plan while the form is open

The plan is read when the correction opens, not again at Save. The new-tank form has the same small gap, between its check at Confirm and the save.

- A line the office saved again has a new id, so an added row naming the old one is refused. Nothing is saved, and the tablet says the plan changed.
- A product added as "not planned" that the office has just planned is saved as unplanned CRX stock. What the office sees afterwards, on the job's planned-against-actual panel once the tank is sprayed (`_field_job_usage_lines`, `20270502010000`):
  - planned as the customer's own: the CRX stock is its own line, flagged "Not on the plan", and the job cannot be billed until the office chooses an amount;
  - planned as CRX stock: it counts toward that planned amount and is flagged only when the two differ by more than 5%. The tank also carries "Mix differs from the job recipe" (`_field_load_create_revision`, `20270417120000`), but that flag is not specific to this.

## Left out

Listed in `docs/manual/known-issues.d/2026-12-23-tank-correction-second-source.md`: a second warehouse, source or same-job line of a product already on the tank; a row whose warehouse has closed; and older cases where a saved row or a new tank's list can still file a product wrongly.

## Proof

Component tests for each rule. Browser runs on the local database, reading every row's supplier, job, rate, source and warehouse, the stock rows, the retry, and the next tank's carried-in mix: `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts` and `mixer-tablet.spec.ts`.

## Settled for Luna

- **Second planned line of the same job not offered (Luna r1 MED 2): refuted.** Naming the second line does not save it as that line. After reading it, `_field_load_store_inputs` looks for the same product on the same job in the saved tank and overwrites the line, source and rate with that row's (`20270413210000`, the block that sets `v_line_id := v_previous_input.originating_job_chemical_id`). Both lines are offered when the saved tank has neither. The second test in `mixer-tank-correction-add.spec.ts` shows both.
- **Plan not read again at Save (Sol r1 MED 7, Sol r2 MED 6 to 10): accepted.** Reading it again made new faults and still left a gap. See "Accepted gap".
