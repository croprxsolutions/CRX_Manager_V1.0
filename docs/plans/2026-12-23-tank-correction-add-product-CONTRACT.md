# A tank correction can add a product that was left out (#4649)

## Outcome

On the mixer tablet, correcting a tank can put on a product that was in the tank when it was mixed but was not listed. Stock is taken for it once, and the leftover carried to the next tank includes it. A tank corrected to water only can be fixed the same way.

## What the database does

`correct_field_load` (`20270502010000`), `_field_load_create_revision` (`20270417120000`) and `_field_load_write_stock_delta` (`20270413210000`) are unchanged:

- A correction sends the tank's full contents. Nothing requires a product to have been on the tank before.
- Stock moves by the difference from the previous revision, per product and warehouse, so a new product is one draw. The Customer's own product draws none.
- The retry key is bound to the exact request, and a correction of an out-of-date revision is refused.
- A new tank asks no restricted-use question, so a correction asks none. Those answers belong to the sprayer's pass record.

`20270504210000` changes how a correction's rows are filed (`_field_load_store_inputs`) and shows each saved row's id (`_field_load_public_json`, `input_id`):

- **A row that continues a saved row** sends that row's id as `saved_input_id`. It keeps its job, planned line, substitute, supplier and rate; what else is sent for those is not read, so it cannot refuse the row either. It may stay in its warehouse even if that has closed. Amount, unit and warehouse are what the mixer says. The id must be a row of the revision being corrected, with the same product, and may be used once; otherwise the whole correction is refused (`FIELD_LOAD_CORRECTION_ROW_INVALID`). It may go to 0.
- **Identity is the id, never the name.** A row that stays in its warehouse keeps the warehouse name saved with it, as it keeps its supplier's: stock is counted by that name, so a rename alone would move it. This holds for a tablet opened before the change too. A row put on now, or moved to another warehouse, takes the name of today.
- **A row put on now** sends `saved_input_id` null. It is filed by its own planned line, or as CRX stock if it names none. It is never matched to a row of the same product. Its warehouse must be open and its amount above 0. A saved row that now holds another product is a row put on now. Only null means this: an empty or malformed id is refused.
- **Repeated rows, one rule:** a new tank, and a correction that sends no `saved_input_id`, may list a product twice only from a different planned line or warehouse. A correction whose rows carry `saved_input_id` may hold rows that read the same (Mason: warn, never block). Each counts once, in stock, in the carried mix and in the filed record.
- **Every row carries the key, or none does.** With the key, the value is the saved row's id or null. A request with the key on some rows only is refused.
- **No key means a tablet opened before the change.** A row is still matched by its product, but saved only when it names the planned line its saved row has (or neither has one) and no other row was matched to the same saved row. Otherwise nothing is saved (`FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS`), and the words tell the mixer to reload the app and open the tank again. Fixing an amount on an ordinary tank still works. A new tank is filed as before.

`FIELD_LOAD_ADD_BLOCKED` (Mason, 2026-12-06: no product added to a mixed tank; mix a new one) applies to `add_to_field_load`, and stays. The correction form says which case it is for: a product missed when the tank was mixed, not one being poured in now.

## Rules on the screen

1. **A product the tank has already is asked about first** (Mason, 2026-12-25): "Already on this tank: 7 gal. Add more, or fix that row?" It counts every row with the same product id, whatever its job, supplier or warehouse, and names one amount for each. "Add more" adds the row; "Go to that row" adds nothing and moves to the row. It never blocks. One check (`add` in `MixerCorrectionForm.tsx`) is used by a planned line's button, a pick in the unplanned list, another product picked on a saved row, and a row put back. A row set to 0 does not count: it was never in the tank. Two products that only share a name are two products.
2. **A saved row keeps its line, supplier and warehouse** while it holds the product it was saved with, and picking that product again makes it that saved row again. With another product it is a new row in every way: more than 0, and only open warehouses. The planned line's own product brings that line back, with its supplier and warehouse. Any other product on a planned row is a substitute for that line. On a row without a line, or whose line the office has replaced since, it is CRX stock. No row can change to a planned product whose own line no row uses: that line's button adds it.
3. **An added row never takes its job or supplier from a product's name.** It comes from two places only:
   - **A button for each planned line that no row stands for**, as itself or through a substitute. The row carries that line, its product and its source. Its product cannot be changed; remove the row instead. A product the tank has already says so on its button and comes last. (When the office saves the job, a line that keeps its product and supplier keeps its id. A line that changed either, or was put in again, has a new id, so the tank's own product is then offered again.) When only a substitute was taken off, its planned line is offered too.
   - **"Add a product that was not planned"**: always CRX stock. Its list leaves out a product with a planned line that no row uses, because that line knows whose the product is.
   An added row needs more than 0. A saved row may still go to 0.
4. **Until every job's plan is read, no product is added and no row takes another product.** Amounts, units and warehouses can still be corrected, also when the plan cannot be read. A closed job's plan is read from its lines directly, which the office may do. A login that may not gets no lines back, and that counts as unreadable; a job it can read that has no lines is a plan with nothing on it, and an unplanned product can be added. A supplier that cannot be named makes the plan unreadable. "Try again" is off while a save or a cancel runs.
5. **A row removed on the form can be put back** with one tap: the saved row in a correction as it was saved, a row added in the correction as it was last typed, also when only its amount, unit or warehouse was entered (a planned line with nothing changed has its own button again), the proposed row (with the last tank's warehouse) on a new tank. Buttons that would read the same also show amount, warehouse and rate, and are numbered if that is not enough. Two rows of one product for one job show the rate each was planned at, on the rows and in the question of rule 1, the row being added included. A substitute names the planned product it stands for.
6. **A product the list no longer has says so** ("not in the product list"), because an active one may have the same name. Only a row that has or had it may pick it. **What a box shows is what is sent:** a row's list always contains the product the row holds, and no row is saved while its product or warehouse box shows nothing.
7. **Nothing typed is lost** when a save is refused or gets no reply. After a plain refusal (rule 8) or no reply the form stays as it was typed. The retry sends the same key, and rows go in a fixed order, so a row removed and put back is the same request.
8. **Refused, no answer, or in doubt.** Only an answer with a database code is a refusal, whatever its words.
   - **A first try that is refused** for what is in it (an amount, a closed warehouse) saved nothing. The form stays open and says so, and Cancel closes at once.
   - **In doubt:** the database says the tank has changed, or refuses a try after an earlier one got no reply, or the mixer cancels after no reply. The tablet does not work out what became of an earlier try and never says. It closes the form, reads the tank again, shows it as it is now, and shows "What you typed" beside it in words: "This tank may have changed. Check it against what you typed, and correct it again if something is missing."
   - **What was typed stays** beside the tank through Cancel, Back and opening the tank again, until a correction of that tank is saved or the mixer taps Dismiss. It lives in the open page. A form that is cancelled untouched adds nothing.
   - **A tank in doubt is read again before it can be corrected.** One the database called out of date is not opened for a correction until a newer one has been read. A tank that reads the same keeps its retry key, so a late save and a new one cannot both count.
   - An answer that arrives after the mixer has left the tank does not bring it back on screen, and a late answer never replaces a newer one of the same tank.
   - The new tank and the leftover do not work this way: a new tank is looked up by its own id, so it is either there or not, and a leftover refused after no reply sends the mixer to the office.
9. **A repeated save is answered with the tank as it was then.** If the tank cannot be read afterwards, the tablet returns to the job list, not to that old answer.
10. **The next tank** lists a product once when the last tank held it on two rows with the same line, supplier and warehouse, whatever name each was saved with. If those two were in different units, its unit starts blank, like its amount.
11. **"Go to that row" never leaves a row to be saved that the mixer was changing, and the question says beforehand what becomes of it.** An added row comes off and waits under "Removed just now" as it was before the pick (with the picked product if it had none). A saved row that still holds its saved product stays, with its amount named. A saved row that had been given another product, or none, goes back to how it was saved. An empty added row is dropped. Closing the question changes nothing.
12. **A correction opens only on rows whose ids are known.** A tank shown without them (an answer from before the update) is read again first. If it changed, it is shown before it is corrected; if the ids are still missing, the tablet says to reload.

## Accepted gap: the office changes the plan while the form is open

The plan is read when the correction opens, not again at Save. The new-tank form has the same small gap, between its check at Confirm and the save.

- A line that was removed, or given another product or supplier, has a new id or none, so an added row naming the old one is refused. Nothing is saved, and the tablet says the plan changed.
- A line that keeps its product and supplier keeps its id. An added row naming it is saved with the line's rate as it is then, and from the warehouse shown on the tablet.
- A product added as "not planned" that the office has just planned is saved as unplanned CRX stock. What the office sees afterwards, on the job's planned-against-actual panel once the tank is sprayed (`_field_job_usage_lines`, `20270502010000`):
  - planned as the customer's own: the CRX stock is its own line, flagged "Not on the plan", and the job cannot be billed until the office chooses an amount;
  - planned as CRX stock: it counts toward that planned amount and is flagged only when the two differ by more than 5%. The tank also carries "Mix differs from the job recipe" (`_field_load_create_revision`, `20270417120000`), but that flag is not specific to this.

## Left out

- A new tank asks the same question since 2026-12-26 (`add` in `MixerLoadForm.tsx`). Its product list is unchanged, and the database still refuses two rows it cannot tell apart on a new tank. Both are on Mason's private findings list.
- Adding CRX stock of a product whose planned line no row uses: the unplanned list leaves it out, and the button adds the planned line.

## Order and undo

The migration first, then the screen. To undo, with `scripts/smoke/field-tank-correction-rows-reverse.sql`:

1. Run the file with its last line COMMIT changed to ROLLBACK. It names the tanks below and changes nothing.
2. On the tablet, make one row of each pair it says may be.
3. Put the earlier screen back, and have every open mixer page reloaded or closed. A page still open keeps the newer screen, and a product it adds could be filed as the grower's own.
4. Run the file as it is.

No data depends on the migration. The earlier code refuses a correction that sends two rows of one product it cannot tell apart. The undo names those pairs by the earlier code's own tests, each row with its amount, unit, warehouse, job, supplier and rate, in two lists: rows in one unit that differ in nothing stock or billing counts may be made one row before the screen goes back; rows from another warehouse, planned line or supplier, at another rate, in two units, or in a unit stock cannot count must never be.

## Proof

- `scripts/smoke/smoke-tank-correction-rows.sql` compares every saved row with what is shown, row by row, every field a correction or a person relies on.
- `scripts/smoke/prove-field-tank-correction-rows-real-schema.mjs`: each case on the real schema before and after the migration, refusals, an older tablet, carryover, the filed record, and the undo.
- Component tests for each rule on the screen.
- `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts` and `mixer-tablet.spec.ts` in a browser on the local database.

## Settled for Luna

- **Plan not read again at Save (Sol r1 MED 7, Sol r2 MED 6 to 10): accepted.** Reading it again made new faults and still left a gap. See "Accepted gap".

## Moved onto Dev, 2026-12-31: findings and answers

Two Opus database reviews on `3b5f71389a`: 0 BLOCKER, 0 HIGH. No migration in `Dev` replaces either function, and every reader of a tank's rows adds
them up, so two rows that read the same count once each.

- **After an undo, a mixer page still open could file CRX product as the grower's** (MED). The undo now says to have every open mixer page reloaded or
  closed first. Going forward this cannot happen: the newer screen opens no correction without the row ids.
- **Undoing field 2.5 first would break pass saves** (MED). Fixed with the finished-job fixes (`20270504200000`).
- **Each row's stock amount is worked out again with today's product settings on every correction** (LOW, older). On Mason's private findings list,
  to settle before field stock is switched on. So "keeps every saved row" means its line, supplier, warehouse and rate.
- **Notes on a tank never clear** (LOW, older). On the same list.
- **Accepted** (LOW): a correction may draw more from a closed warehouse the row is already in; CRX stock added beside the grower's own shows on the
  job page as "Not on the plan", not on the tank; a warehouse closed in the same moment is still accepted; an unrelated later migration stops
  the undo until it is undone too. If adding to a mixed tank is ever allowed again, `add_to_field_load` must raise one row, not both of two that read the same.

### Luna, on `5216fa5757`: 0 BLOCKER, 0 HIGH, 1 MED, 3 LOW

- **An older tablet cannot save a row whose warehouse has closed since** (MED). On purpose, case B7o: without the row's id the database cannot be sure
  which row it is, so nothing is saved half-matched. After a reload the row is named and may stay. It can only happen to a page opened before the update.
- **A renamed warehouse shows its new name in the box while the row keeps the old one** (LOW). On purpose: it is one warehouse, and the saved row
  keeps the name it was filed under, so stock does not move.
- **On a new tank, a row the mixer added and removed is not kept** (LOW, twice). Nothing is saved yet there, and its button adds it again. The changelog
  said more than that; corrected.

### Sol, advisory, on `ad4d0baf17`: 0 BLOCKER, 1 HIGH, 10 MED, 1 LOW

- **Any sales rep may correct another rep's tank** (HIGH, also named as older): decided by Mason on 2026-12-25, "Any rep, but warn them". The rule is
  the database's and this change does not touch it. The warning comes with the next part of this work. Field loading is still switched off.
- **Fixed, each with a test:** a confirmation refused after a lost reply says the earlier try is not known, also when the tank is not there yet (4);
  a leftover refused because the tank was corrected shows that tank (5); a closed job's lines answered with no list count as unreadable (10); a
  correction does not open by itself when only the gallons left changed (11).
- **"Go to that row" on a new tank drops a row that has an amount and no product** (8): the question says so before the tap; the changelog now does too.
- **Undoing the database part while a tablet has a correction open** (2): the undo's header says to close or reload every mixer page first.
- **A tablet opened before the update can swap a product for one at zero** (3): as before this change; zero takes no stock. Gone after a reload.
- **The undo's list names three equal rows as one pair** (12): the list is read again until it is empty before the undo is run.
- **Accepted, rare:** controls unlock early when two reads overlap (6): what an older read brings is still not shown and saves keep their key. What was
  typed is lost when a link to another tank is followed (7): already on Mason's private findings list. Two rows of one product at two rates
  read alike beside what was typed (9): the correction form itself shows each rate.
- **Older, on Mason's private findings list:** stock worked out again for every row, and notes on a tank that never clear.
