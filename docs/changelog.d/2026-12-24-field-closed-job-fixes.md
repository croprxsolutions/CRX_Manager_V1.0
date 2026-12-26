## 2026-12-24 - Fix a tank or a pass on a closed or invoiced field job

New migration `20270503070000_admin_reads_invoiced_tank.sql` (not applied anywhere live): an admin can open a tank on an
invoiced field job, so it can be corrected on the tablet like a tank on a closed job. Everyone else is refused as before.
The same migration lets an edit of a pass keep the crew and the restricted-use answers exactly as saved, and a changed start or
finish now clears an office Keep, as a changed date did. The migration goes first, then the page: until then the old save
refuses the page's edits and changes nothing.

Job page, while a correction is open:

- **Correct this tank** now also shows to an admin on an invoiced job.
- **Edit pass** changes a pass's acres per tank, gallons per acre, start, finish, weather and acres left. Everything else on
  the pass stays exactly as saved, crew names and restricted-use questions included. Shown to the people who may already remove that pass.
- **Add a missed pass** adds a pass the crew never logged, on a field and tank of the job. Former
  applicators and ground crew can be named, marked as no longer active.
- **Finish correction** waits, and says why, when a planned field has neither sprayed acres nor all its acres closed, when
  acres reported left are open, or when a possible duplicate is undecided.
- The list of spray records that need their lots entered again is complete on a large job, or says it could not be checked.
- A label note, a no-charge confirmation or an added pass whose answer was lost is not saved twice after a page reload.
- The tank mismatch list is read again after a pass is saved, and can be tried again when it could not load.
- Each edit of a pass now leaves a receipt: who, when, and which version.
- The office can edit a pass whose applicator has another role now, keeping that applicator.

Mixer tablet: when a correction gets no answer, the message says it may have been saved and that tapping again is safe.

Finish files the changed spray records again. No invoice changes, and a pass moves no stock. A pass sent twice, or sent again
after a lost reply, is saved once. Contract: `docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md` (#3941).
