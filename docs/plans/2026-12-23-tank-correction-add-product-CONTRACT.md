# A tank correction can add a product that was left out (#4649)

## Outcome

On the mixer tablet, correcting a tank can put on a product that was in the tank when it was mixed but was not listed. Stock is taken for it once, and the leftover carried to the next tank includes it. A tank corrected to water only can be fixed the same way.

## What the database does

`correct_field_load` (`20270502010000`), `_field_load_create_revision` (`20270417120000`) and `_field_load_write_stock_delta` (`20270413210000`) are unchanged:

- A correction sends the tank's full contents. Nothing requires a product to have been on the tank before.
- Stock moves by the difference from the previous revision, per product and warehouse, so a new product is one draw. The Customer's own product draws none.
- The retry key is bound to the exact request, and a correction of an out-of-date revision is refused.
- A new tank asks no restricted-use question, so a correction asks none. Those answers belong to the sprayer's pass record.

`20270503110000` changes how a correction's rows are filed (`_field_load_store_inputs`) and shows each saved row's id (`_field_load_public_json`, `input_id`):

- **A row that continues a saved row** sends that row's id as `saved_input_id`. It keeps its job, planned line, substitute, supplier and rate, whatever else is sent, and may stay in its warehouse even if that has closed. Amount, unit and warehouse are what the mixer says. The id must be a row of the revision being corrected, with the same product, and may be used once; otherwise the whole correction is refused (`FIELD_LOAD_CORRECTION_ROW_INVALID`).
- **A row put on now** sends `saved_input_id` null. It is filed by its own planned line, or as CRX stock if it names none. It is never matched to a row of the same product. Its warehouse must be open. Only null means this: an empty or malformed id is refused.
- **Two rows may read the same** (Mason: warn, never block). Each counts once, in stock, in the carried mix and in the filed record.
- A request with the id on some rows and not on others is refused. One with none, from a tablet opened before the change, is filed as before. A new tank is filed as before.

`FIELD_LOAD_ADD_BLOCKED` (Mason, 2026-12-06: no product added to a mixed tank; mix a new one) applies to `add_to_field_load`, and stays. The correction form says which case it is for: a product missed when the tank was mixed, not one being poured in now.

## Rules on the screen

1. **A product the tank has already is asked about first** (Mason, 2026-12-25): "Already on this tank: 7 gal. Add more, or fix that row?" It counts every row with the same product id, whatever its job, supplier or warehouse, and names one amount for each. "Add more" adds the row; "Go to that row" adds nothing and moves to the row. It never blocks. One check (`add` in `MixerCorrectionForm.tsx`) is used by a planned line's button, a pick in the unplanned list, another product picked on a saved row, and a row put back. A row set to 0 does not count: it was never in the tank. Two products that only share a name are two products.
2. **A saved row keeps its line, supplier and warehouse** while it holds the product it was saved with. Another product picked on a planned row is a substitute for that line, as before; on any other row it is CRX stock.
3. **An added row never takes its job or supplier from a product's name.** It comes from two places only:
   - **A button for each planned line that no row stands for**, as itself or through a substitute. The row carries that line, its product and its source. Its product cannot be changed; remove the row instead. A product the tank has already says so on its button and comes last. (Each save of the job gives its lines new ids, so after one the tank's own products are offered again.)
   - **"Add a product that was not planned"**: always CRX stock. Its list leaves out a product with a planned line that no row uses, because that line knows whose the product is.
   An added row needs more than 0. A saved row may still go to 0.
4. **A plan that cannot be read adds nothing.** Amounts can still be corrected, also while the plan is being read on a closed job. A closed job's plan is read from its lines directly, which the office may do; a login that may not gets no lines back, and that counts as unreadable. So does a supplier that cannot be named. "Try again" is off while a save or a cancel runs.
5. **A row removed on the form can be put back** with one tap, exactly as it was: the saved row in a correction, the proposed row (with the last tank's warehouse) on a new tank. Buttons that would read the same also show amount, warehouse and rate, and are numbered if that is not enough.
6. **A product the list no longer has says so** ("not in the product list"), because an active one may have the same name. Only a row that has or had it may pick it.
7. **Nothing typed is lost** when a save is refused or gets no reply. The retry sends the same key, and rows go in a fixed order, so a row removed and put back is the same request.
8. **Refused, or no answer.** Only an answer with a database code counts as refused; then nothing was saved, and Cancel closes at once. No reply, or a gateway's error page, means the save may still land: a later refusal says only that this try was refused, and Cancel reads the tank again and always shows what it read. If the correction is not there, it says it may still go through, and keeps the key for that tank revision, so a late save and a new one cannot both count. If the tank cannot be read, the form stays open with what was typed.
9. **A repeated save is answered with the tank as it was then.** If the tank cannot be read afterwards, the tablet returns to the job list, not to that old answer.
10. **The next tank** lists a product once when the last tank held it on two rows that read the same.

## Accepted gap: the office changes the plan while the form is open

The plan is read when the correction opens, not again at Save. The new-tank form has the same small gap, between its check at Confirm and the save.

- A line the office saved again has a new id, so an added row naming the old one is refused. Nothing is saved, and the tablet says the plan changed.
- A product added as "not planned" that the office has just planned is saved as unplanned CRX stock. What the office sees afterwards, on the job's planned-against-actual panel once the tank is sprayed (`_field_job_usage_lines`, `20270502010000`):
  - planned as the customer's own: the CRX stock is its own line, flagged "Not on the plan", and the job cannot be billed until the office chooses an amount;
  - planned as CRX stock: it counts toward that planned amount and is flagged only when the two differ by more than 5%. The tank also carries "Mix differs from the job recipe" (`_field_load_create_revision`, `20270417120000`), but that flag is not specific to this.

## Left out

- A new tank does not ask when a product is listed twice. Its list is unchanged; `docs/manual/known-issues.d/2026-12-23-tank-correction-second-source.md`.
- Adding CRX stock of a product whose planned line no row uses: the unplanned list leaves it out, and the button adds the planned line.

## Order and undo

The migration first, then the screen. Undo the screen first, then `scripts/smoke/field-tank-correction-rows-reverse.sql`. No data depends on the migration. A tank that then holds two rows that read the same cannot be corrected in one step by the earlier code; the undo names those tanks and says how to fix them.

## Proof

- `scripts/smoke/prove-field-tank-correction-rows-real-schema.mjs`: each case on the real schema before and after the migration, refusals, an older tablet, carryover, the filed record, and the undo.
- Component tests for each rule on the screen.
- `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts` and `mixer-tablet.spec.ts` in a browser on the local database.

## Settled for Luna

- **Plan not read again at Save (Sol r1 MED 7, Sol r2 MED 6 to 10): accepted.** Reading it again made new faults and still left a gap. See "Accepted gap".
