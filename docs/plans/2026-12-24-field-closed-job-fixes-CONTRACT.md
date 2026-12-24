# Behavior contract: fixing a tank or a pass on a closed or invoiced job (#3941)

Code read at `c164e40d0c` (field 2.5 screens, PR #4650). Rules stay those of `2026-12-21-field-25-lite-CONTRACT.md`
("2.5"), section 2.4: this adds the two missing screens and one read, no new rule about who may correct.

## Facts

- `correct_field_load` already lets an admin correct a tank on an invoiced job while a correction is open. The tablet
  cannot open that tank: `get_field_load` refuses every invoiced job (`FIELD_LOAD_ALREADY_INVOICED`), admins included.
- `save_field_work_pass` already lets the office change or add a pass while a correction is open, and Finish files the
  record again. No office screen calls it.
- A pass edit replaces the whole pass, so the screen must send back everything it does not change.

## What changes

1. **Database, one read.** `get_field_load` returns a tank on an invoiced job to an active admin. Everyone else gets the
   same refusal as today, and nothing else in the function changes. It writes nothing.
2. **Job page.** On an invoiced job with a correction open, an admin gets "Correct this tank", as on a closed job.
3. **Job page.** While a correction is open, each pass that counts has **Edit pass**, and the list has **Add a missed pass**.

## Each action

| Action | Who (unchanged; the database checks again) | Closed | Invoiced | No correction open |
|---|---|---|---|---|
| Correct a tank | Admin once work is linked | Stock moves by the difference; the recorded leftover follows | Same; admin only | Refused, naming the job to correct |
| Edit a pass: acres per tank, gallons per acre, start, finish, weather, acres left | Those who may edit that pass today; admin once invoiced | Saved; the record is filed again at Finish | Same; the invoice does not change | No button; refused |
| Add a missed pass: a field and a tank already on the job, applicator, acres, gallons per acre, times, crew, weather, restricted-use answers, note | Any office user; admin once invoiced | New record at Finish | Same | No button; refused |

- **Money.** No invoice changes. On an invoiced job the captured prices stay and a different amount shows as "Usage
  changed". Before an invoice, prices follow the first spray day (2.5), so the form says so when the spray day changes.
- **Stock.** A pass moves none. A tank correction moves the difference once, through the live writer.
- **Edit keeps** field, applicator, rig, crew, restricted-use answers, end weather, tachometer, notes and the mix sprayed
  exactly as saved. Weather left alone is not touched; changed weather is stored as typed by hand.
- **Times** are Central time on any computer. A time the clocks skipped, a finish before the start and a future time are
  not accepted. A start before the tank was entered, and more acres than the plan has left (with any acres closed as
  not sprayed), are notes, not blocks.
- **Zero acres** is not accepted: Remove takes a pass out, with its reason and its own rule.
- **Double tap.** The buttons lock while saving; a second request carries the same retry key and returns the first result.
- **Lost reply, edit.** The job is read again. If the edit was saved, the pass has a new version, the form closes and the
  new numbers show. If not, the form stays with what was typed. The old version can never be saved over a new one.
- **Lost reply, add.** One retry key serves the pass being added until a save succeeds. The same pass sent again returns the
  first one. A changed pass sent after the first one did save is refused with a message to check the list, never added
  beside it unseen; saving again after that adds it.
- **Two users.** The second save of one pass is refused and the pass is read again. A tank corrected meanwhile refuses the
  save. A correction finished meanwhile refuses it (`FIELD_WORK_JOB_CLOSED`).
- **Same field and day.** An added pass is marked a possible duplicate, and Finish waits for Keep or Remove, as today.
- **Finish refusals** are the database's own words, unchanged. The tank mismatch list is read again after each save, so a
  mismatch an edit causes can be fixed or accepted there.

## Order and undo

The migration goes first. Before it is applied an admin's link opens to today's message and nothing is saved. Undo: put the
`20270413210000` body of `get_field_load` back; no data depends on it.

## Not included

Correcting a tank from the crew phone. Adding a product to a tank correction (its own branch). Changing the tank, field,
applicator or crew of a saved pass (remove it and add the right one). A field that is not on the job yet. A pass whose
restricted-use question was retired, or whose applicator changed role, is still refused by the database (2.5, items c and d).

## Proof

`scripts/smoke/prove-field-closed-job-fixes-real-schema.mjs` (roles before and after, stock, carryover, invoice, records,
retries) and `scripts/local-app/e2e/field-closed-job-fixes.spec.ts` (both screens, results read from the database).
