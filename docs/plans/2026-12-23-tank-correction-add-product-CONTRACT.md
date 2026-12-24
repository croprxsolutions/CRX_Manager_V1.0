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
2. **A planned product keeps its job line.** The database reads the source from the line a row names, and treats a row that names none as CRX stock. A customer's own product added without its line would take CRX stock. So the form lists what the jobs planned and the tank does not have, one tap each, and picking such a product from the full list links the line too. A product planned for two jobs on the tank must be tapped by job.
3. **Any other product** is unplanned CRX stock, as on a new tank.
4. **The plan must be readable** before a product outside it can be saved, because the form cannot tell otherwise. "Try again" rereads it. On a closed job the office's correction reads the job's lines directly, which its login already may.
5. **A product already on the saved tank.** The database gives an extra unlinked row the source of the row already there. The form therefore refuses a second row from the same warehouse (put the total on one row) and any extra row where one of them is the customer's own (stock would be wrong). An extra row from another warehouse is fine when both are CRX stock.
6. **Nothing typed is lost** when a save is refused or gets no reply. The retry sends the same key, and the message says the save may have gone through and is safe to repeat.

## Left out

- Mixing two sources of one product in a correction (rule 5) needs a database change.
- The new-tank form does not link a removed planned product when it is added back from the full list. Unchanged here.

## Proof

Component tests for add, remove, duplicate, no unit, refused save, lost reply and retry. A browser run on the local database for the tank, stock rows, retry and the next tank's carried-in mix: `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts`.
