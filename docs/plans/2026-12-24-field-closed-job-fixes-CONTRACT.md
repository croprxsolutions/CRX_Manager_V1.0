# Behavior contract: fixing a tank or a pass on a closed or invoiced job (#3941)

Written against `c164e40d0c` (field 2.5 screens, PR #4650), moved onto `Dev` at `d1cf9fdce9` on 2026-12-31 with nothing changed but its migration number and three merge conflicts. Rules stay those of `2026-12-21-field-25-lite-CONTRACT.md`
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
2. **Database, the pass edit.** An edit that sends the word `keep` for the crew or the restricted-use answers leaves the saved
   ones as they are: names, crew names, the question's wording, an answer to a question since retired. The job page always
   sends it. A caller that sends lists, or neither, gets what it got before; the crew phone only adds passes and sends lists.
   Also: a correction id, when sent, must be the open correction (a blank one is refused); the office cannot save a future
   time; a changed start or finish clears an office Keep, as a changed date does; each edit leaves a receipt, as a new pass did; and an
   office edit may keep an applicator whose role has changed since (2.5, item c).
3. **Job page.** On an invoiced job with a correction open, an admin gets "Correct this tank", as on a closed job.
4. **Job page.** While a correction is open, each pass that counts has **Edit pass**, and the list has **Add a missed pass**.

## Each action

| Action | Who (unchanged; the database checks again) | Closed | Invoiced | No correction open |
|---|---|---|---|---|
| Correct a tank | Admin once work is linked | Stock moves by the difference; the recorded leftover follows | Same; admin only | Refused, naming the job to correct |
| Edit a pass: acres per tank, gallons per acre, start, finish, weather at both ends, acres left | Those who may edit that pass today, except a former applicator who works in the office now and did not enter it (see "Sol, advisory"); admin once invoiced | Saved; the record is filed again at Finish | Same; the invoice does not change | No button; refused |
| Add a missed pass: a field and a tank already on the job, applicator, acres, gallons per acre, times, crew, weather at both ends, acres left, restricted-use answers, note | Any office user; admin once invoiced | New record at Finish | Same | No button; refused |

- **Money.** No invoice changes. On an invoiced job the captured prices stay and a different amount shows as "Usage
  changed". Before an invoice, prices follow the first spray day (2.5), so the form says so when the spray day changes.
- **Stock.** A pass moves none. A tank correction moves the difference once, through the live writer.
- **Edit keeps** field, applicator, rig, crew, restricted-use answers, resume note, tachometer, notes and the mix sprayed
  exactly as saved. Weather left alone is not touched; changed weather is stored as typed by hand.
- **Who edited.** `field_work_pass_receipts` now holds one row for each save of a pass: who, when, and the version it made.
  This settles item (b) of 2.5's list for the stock switch. No screen shows it yet.
- **Times** are Central time on any computer. A time the clocks skipped, a finish before the start and a future time are
  not accepted. The form goes by the computer's own clock; the database allows the office 15 minutes, on purpose, so a clock
  that runs a little fast stops nobody. A time the clocks repeated (1 to 2 AM on one night in fall) means the first one, and
  the form says so.
- **Notes, not blocks:** a start before the tank was entered; more acres than the plan has left, beyond a tenth (with any acres
  closed as not sprayed); weather read for a time that was changed; on a missed pass, blank restricted-use answers or a field
  with no state on file (an edit keeps the saved answers and cannot type any); a possible repeat; a pass or
  correction that changed after the form was opened.
- **Acres left.** After an edit of a field's last pass, the acres it left may have to be closed again. As built, any edit of that
  pass asks for it, even of the wind only. A later piece of the field work narrows that to a change of its acres sprayed or left, another pass
  becoming the last, or a closure of other acres than the pass reported. The form says "you may need to" before saving, which
  is true with both. The note is a best effort: it looks at the pass in the form only, so moving a pass can make an earlier one
  the last without a note. Finish checks, and its refusal says what to close.
- **Changed role.** An office edit may keep the applicator the pass already names, whatever role that person has since. A new
  pass, or a pass given to someone else, still needs someone with the applicator role.
- **People.** A missed pass can name former applicators (who still hold the role) and former ground crew, marked and listed
  last. Two of one name show a license number or crew, else a number. The form waits for this list; if it cannot load, the
  form says so, offers nobody and has Try again.
- **Restricted-use answers** of a missed pass belong to the question, not its wording: a question reworded while the form is
  open is filed as worded at the save, as from the crew's phone.
- **Untouched numbers** go back as read, digit for digit up to 15 digits. Weather nobody touched is not checked again.
- **Tanks.** A tank that holds only water, has no gallons, or has more than 100 earlier tanks behind it, is not offered for a missed pass:
  Finish would refuse it.
- **Same-named fields.** A pass on a field the page cannot tell from another of its name has no Edit until a Refresh can.
- **Zero acres** is not accepted: Remove takes a pass out, with its reason and its own rule.
- **Double tap.** The buttons lock while saving; a second request carries the same retry key and returns the first result.
- **Lost reply.** Until an answer comes or something is changed, pressing Save again sends the very same request, even when the
  job or its tanks can no longer be read.
- **Lost reply, edit.** The form stays with what was typed. The same edit sent again returns the first result if it was
  saved, or saves it if not. The form always sends the version it was opened on, so it can never replace a newer one.
- **Lost reply, add.** One retry key serves the pass being added until an add succeeds; another save, closing the form or
  leaving the job does not drop it, nor does reloading the page in the same tab for 10 minutes. The same pass sent again returns the
  first one, whatever order its crew and answers were entered in. A changed pass sent after the first one did save is refused
  with a message to check the list, never added beside it unseen; saving again adds it only once the list was read again.
- **Two users.** The second save of one pass is refused; the form keeps what was typed and says the pass changed. A
  correction to the tank itself meanwhile refuses the save. A correction to an earlier tank, whose mix was carried into it, does
  not: the form names tanks, not mixes, and Finish files the mix as corrected. Planned and actual product shows it, and Finish
  asks again when those amounts move while its confirmation is open. A correction finished meanwhile refuses it (`FIELD_WORK_JOB_CLOSED`), also when
  another one was opened since (`FIELD_PASS_CHANGED`).
- **Same field and day.** An added pass is marked a possible duplicate, and Finish waits for Keep or Remove, as today.
- **Lost reply, label note or no-charge confirmation.** The same, 10 minutes after a reload included, so the same words are not
  saved twice.
- **Finish.** While a correction is open the page lists what Finish is sure to refuse, and the button waits: a planned field with no
  sprayed acres that is not closed in full, acres its last pass reported left, and an undecided possible duplicate. Not when
  no sprayed acres are left on the job: it then ends as unsprayed. Every other refusal shows after pressing Finish, in the
  database's own words, unchanged.
- **Lots to enter again.** The list is read in full or says it could not be checked.
- The tank mismatch list is read again after each save, so a
  mismatch an edit causes can be fixed or accepted there; Accept waits for that read.

## Order and undo

The migration goes first, then the job page. Until it is applied, an admin's tank link opens to today's message, and the old
save refuses every edit from the page (it does not know `keep`) and changes nothing: the page says the database needs its
update first. A missed pass does save there, but the old save does not check which correction it was opened in. Undo in the
other order: the job page first, then `scripts/smoke/field-closed-job-fixes-reverse.sql`. It refuses while a later migration is
applied or a body is not the one this migration wrote, puts both earlier bodies back and takes the migration out of the ledger, all
or nothing. No data depends on them. An edit whose reply was lost just before an undo is refused when it is sent
again, although it did save; the list shows it.

## Not included

Correcting a tank from the crew phone. Adding a product to a tank correction (its own branch). Changing the tank, field,
applicator, crew or restricted-use answers of a saved pass (remove it and add the right one). A field that is not on the job yet
(a screen rule). A list of answers sent with an edit still cannot name a retired question; the page sends `keep`, which leaves it
(2.5, item d). A closure that survives an edit which leaves the acres alone (a later piece). A database refusal of a pass with
zero acres: the form refuses it, and Finish refuses one that would retire a filed record.

## Proof

`scripts/smoke/prove-field-closed-job-fixes-real-schema.mjs` (roles before and after, stock, carryover, invoice, records,
retries, an acres-only edit after the crew or a question changed on the old and the new function, the phone's own save on both,
the undo with its refusals, and the migration applied again) and `scripts/local-app/e2e/field-closed-job-fixes.spec.ts` (both screens, results read from the database).

## Moved onto Dev, 2026-12-31: findings and answers

Two Opus database reviews and one Luna round on `19bd811b4f`: 0 BLOCKER, 0 HIGH. No migration in `Dev` replaces either function after
the bodies pinned here.

- **An older undo in the wrong order** (MED). Undoing field 2.5 first would drop a function the pass save now calls, and every pass save would
  fail. Fixed: `field-25-lite-reverse.sql` refuses while this pass save is installed; case U0 proves it.
- **The proof ran on an older set of migrations** (LOW). Run again on `Dev`.
- **The rolled-back smoke could find nothing to test** (LOW). The proof now runs it where an invoiced job has a tank (case S).
- **Run outside one transaction; service_role not named for the pass save** (LOW). Both checked now.
- **A missed pass shows no restricted-use questions** (Luna, MED). Not so: since `20270418030000` `get_field_job_work` gives each field its state and
  its questions, and the form reads those.
- **A job with more than 1,000 tanks shows only the first 1,000** (Luna, MED). Not silent: `readTanks` stops at 1,000 tanks, so none is offered.
- **Left as they are** (LOW): an added pass or edit sent without `correction_id` is not checked against the open correction (the page always
  sends it); `keep` also works for the crew's own pass; a changed time clears an office Keep without its own history line, as a changed
  date does; a pass the crew saved with a future time needs its time corrected first; a kept answer for a product a tank correction took
  out needs the pass removed and added again; the form tells that a tank changed only through the refused save.

### Sol, advisory, on `8078f4b26c`: 0 BLOCKER, 0 HIGH, 12 MED, 3 LOW, 2 older

Fixed, each with a test that fails without it:

- **A former applicator who works in the office now** could edit their old pass on another rep's job by a direct request. Editing now takes an admin,
  the job's creator or whoever entered the pass, as Remove does and as the page shows. The crew's own applicator is not affected. A pass the person
  entered themselves (from the phone, before their role changed) stays theirs to edit, as it is theirs to remove. Cases R10, R11, E16 and E17.
- **A tank corrected while the form is open:** the form now says so, and shows it before the next save.
- **A retired restricted-use question:** its answer is no longer sent once the question is gone from the form.
- **A late reply** no longer takes away the retry key of a newer missed pass.
- **A tank no pass used that cannot be read** no longer takes the passes' own tanks with it; the missed-pass form says some tanks are missing.
- **A half-typed number** (`1e`) stays in its box and is refused. Before, the browser handed the form a blank.
- **A finish day without a finish time** no longer counts as a change.
- **Words:** Finish names passes whose tank was corrected; a repeat "may" be asked about; the smoke must have checked everything to pass case S.

Left as they are:

- **The refusal's words** still say the pass's "named applicator can edit it". One person reads that wrongly: a former applicator now in the office.
- **Finish can still refuse an acres closure older than a pass edit.** The page lists what Finish is sure to refuse; this one shows in the database's
  words. A later piece narrows the rule itself (see "Acres left").
- **A browser that stores nothing** keeps the retry key only while the page is open.
- **A changed missed pass sent after the first did save** is refused once with a message to check the list; saving again adds it, on purpose
  ("Lost reply, add").
- **More than 1,000 crew members or applicators** would cut the list of people short.
- **A tablet correction whose reply is a gateway's own text** shows that text. The tank correction piece that follows gives it the safe-retry words.

### Last round, on `3267f080c0`: Luna 2 MED, one Opus database review 5 LOW

- **Fixed or written down** (Opus): the narrower right is named in the table above, the migration's record and `rpc-functions.md`; a pass the person
  entered stays theirs; cases R11 and E17 added; the refusal's words stay (above). The one-transaction check stops a runner that stops at its first
  error, as the Dev database job does; one that carries on after errors is not a way to run migrations here.
- **"10:30" without AM or PM is refused** (Luna). On purpose: from 1:00 to 12:59 it could be either half of the day, and the form asks which.
- **More than 1,000 crew members or applicators** (Luna, again): left, as above.
