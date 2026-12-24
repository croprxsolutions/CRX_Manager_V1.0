# Behavior contract: fixing a tank or a pass on a closed or invoiced job (#3941)

Code read at `c164e40d0c` (field 2.5 screens, PR #4650). Rules stay those of `2026-12-21-field-25-lite-CONTRACT.md`
("2.5"), section 2.4: this adds the two missing screens, one read and a more careful pass edit, no new rule about who may
correct.

## Facts

- `correct_field_load` already lets an admin correct a tank on an invoiced job while a correction is open. The tablet
  cannot open that tank: `get_field_load` refuses every invoiced job (`FIELD_LOAD_ALREADY_INVOICED`), admins included.
- `save_field_work_pass` already lets the office change or add a pass while a correction is open, and Finish files the
  record again. No office screen calls it.
- A pass edit replaces the whole pass, and rebuilds the crew names and the restricted-use questions from today's lists. An
  edit of the acres alone could so change who and what a filed spray record names.

## What changes

1. **Database, one read.** `get_field_load` returns a tank on an invoiced job to an active admin. Everyone else gets the
   same refusal as today, and nothing else in the function changes. It writes nothing.
2. **Database, the pass edit.** When an edit does not send the crew, the restricted-use answers, the acres left or the resume
   note, `save_field_work_pass` keeps the saved ones as they are: names, crew names, the question's wording, an answer to a
   question since retired. An edit that moves the pass to another field starts answers, acres left and resume note clean, as
   today. A caller that sends them gets what it got before; the crew phone only adds passes and always sends them.
   Also: a correction id, when sent, must be the open correction; the office cannot save a time in the future; each edit
   leaves a receipt, as a new pass already did.
3. **Job page.** On an invoiced job with a correction open, an admin gets "Correct this tank", as on a closed job.
4. **Job page.** While a correction is open, each pass that counts has **Edit pass**, and the list has **Add a missed pass**.

## Each action

| Action | Who (unchanged; the database checks again) | Closed | Invoiced | No correction open |
|---|---|---|---|---|
| Correct a tank | Admin once work is linked | Stock moves by the difference; the recorded leftover follows | Same; admin only | Refused, naming the job to correct |
| Edit a pass: acres per tank, gallons per acre, start, finish, weather at both ends, acres left | Those who may edit that pass today; admin once invoiced | Saved; the record is filed again at Finish | Same; the invoice does not change | No button; refused |
| Add a missed pass: a field and a tank already on the job, applicator, acres, gallons per acre, times, crew, weather at both ends, acres left, restricted-use answers, note | Any office user; admin once invoiced | New record at Finish | Same | No button; refused |

- **Money.** No invoice changes. On an invoiced job the captured prices stay and a different amount shows as "Usage
  changed". Before an invoice, prices follow the first spray day (2.5), so the form says so when the spray day changes.
- **Stock.** A pass moves none. A tank correction moves the difference once, through the live writer.
- **Edit keeps** field, applicator, rig, crew, restricted-use answers, resume note, tachometer, notes and the mix sprayed
  exactly as saved. Weather left alone is not touched; changed weather is stored as typed by hand.
- **Who edited.** `field_work_pass_receipts` now holds one row for each save of a pass: who, when, and the version it made.
  This settles item (b) of 2.5's list for the stock switch. No screen shows it yet.
- **Times** are Central time on any computer. A time the clocks skipped, a finish before the start and a future time are
  not accepted. A time the clocks repeated (1 to 2 AM on one night in fall) means the first one, and the form says so.
- **Notes, not blocks:** a start before the tank was entered; more acres than the plan has left (with any acres closed as not
  sprayed); weather read for a time that was changed; blank restricted-use answers; a field with no state on file; a possible
  repeat; a pass or correction that changed after the form was opened.
- **Acres left.** Finish asks for the acres left on a field's last pass to be closed after that pass was last saved. So any
  edit of that pass, even of the wind only, asks for the same acres to be closed again. The form says so before saving.
- **People.** A missed pass can name former applicators (who still hold the role) and former ground crew, marked and listed
  last. Two of one name show a license number or crew, else a number. The save waits for this list; if it cannot load, the
  form says so, offers the active applicators and lets the office go on without a ground crew.
- **Zero acres** is not accepted: Remove takes a pass out, with its reason and its own rule.
- **Double tap.** The buttons lock while saving; a second request carries the same retry key and returns the first result.
- **Lost reply, edit.** The form stays with what was typed. The same edit sent again returns the first result if it was
  saved, or saves it if not. The form always sends the version it was opened on, so it can never replace a newer one.
- **Lost reply, add.** One retry key serves the pass being added until an add succeeds; another save, closing the form or
  leaving the job does not drop it (reloading the browser does; the list then shows the pass). The same pass sent again returns the
  first one. A changed pass sent after the first one did save is refused with a message to check the list, never added
  beside it unseen; saving again after that adds it.
- **Two users.** The second save of one pass is refused; the form keeps what was typed and says the pass changed. A tank
  corrected meanwhile refuses the save. A correction finished meanwhile refuses it (`FIELD_WORK_JOB_CLOSED`), also when
  another one was opened since (`FIELD_PASS_CHANGED`).
- **Same field and day.** An added pass is marked a possible duplicate, and Finish waits for Keep or Remove, as today.
- **Finish refusals** are the database's own words, unchanged. The tank mismatch list is read again after each save, so a
  mismatch an edit causes can be fixed or accepted there; Accept waits for that read.

## Order and undo

The migration goes first, and must: the old save reads a missing crew or answer list as "none", so the new job page on the old
database would clear them. Undo in the other order: the job page first, then the `20270413210000` body of `get_field_load` and
the `20270418020000` body of `save_field_work_pass`. No data depends on them.

## Not included

Correcting a tank from the crew phone. Adding a product to a tank correction (its own branch). Changing the tank, field,
applicator, crew or restricted-use answers of a saved pass (remove it and add the right one). A field that is not on the job yet
(a screen rule). A pass whose applicator changed role is still refused by the database (2.5, item c); a retired question no longer stops an edit (item d). A closure that survives an edit which leaves the
acres alone (a change to the close check). A database refusal of a pass with zero acres: the form refuses it, and Finish refuses
one that would retire a filed record.

## Proof

`scripts/smoke/prove-field-closed-job-fixes-real-schema.mjs` (roles before and after, stock, carryover, invoice, records,
retries, an acres-only edit after the crew or a question changed on the old and the new function, the phone's own save on both)
and `scripts/local-app/e2e/field-closed-job-fixes.spec.ts` (both screens, results read from the database).
