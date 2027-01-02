# A field's owner locks when the job starts

Status: built and proven on a throwaway database, on top of `20270507020000`. Nothing is applied to staging or production. Farm names are invented. "Tank job": `jobs.stock_path = 'batch'`. "Ordinary job": stock is taken at completion. "One farm": a field with a single saved row at 100%.

## The rule (Mason, 2026-12-29 and 2026-12-30)

A job sticks with the field's owner when it was started. When a job starts it always bills that day's owner, even over a farm picked by hand. To have another farm pay, set that up in Field Setup.

- **At the start**, every field of the job that is not split between farms on the job gets Field Setup's split of that day, or, where Field Setup has none, the owner of that day at 100%.
- **A split between farms saved on the job** (70/30) stays as it is.
- **Once a job is started, a field's locked owner never moves and is never dropped**, whatever leaves or joins the job. Where no split decides, the bill, both spraying notices, the proof and the job page use the locked owner.
- **A field that joins a started job** is locked when it joins for the first time. Taken off and put back, it keeps its first owner.
- **Before the start**, one farm saved on the job decides nothing: the job page and the notice before spraying go by Field Setup's split of now, or the owner of now. A cancelled job is not a started one.

| Jones's field, sold to West, no split in Field Setup | Before this change | With it |
|---|---|---|
| Ordinary job saved on the page, sold before the start | Jones | West |
| Ordinary job made from a quote, sold after the start | Create Invoice refuses, the notices tell West | Jones |
| Tank job, sold after the start | West billed and told after, Jones told before | Jones |
| East picked by hand for the whole field, then started | East | the owner |

## Database: `20270508180000_field_owner_locks_at_start.sql`

1. **`job_field_owners(job_id, field_id, owner_id, locked_at)`**, private, holds only locks: rows are added at a start, or when a field joins a started job, and never changed.
2. **`_job_one_farm_fields(job)`**, private: the fields of a job with one farm saved.
3. **The start** is `jobs.status` leaving `scheduled` for the work. Four functions write it (the Start button, a tank's load, a crew pass, Job done), so it is one trigger on `jobs`. It reads each field's owner and Field Setup's split of today (what `field_billing_defaults`, which the job page fills in, should hold; that copy is refreshed a few minutes after midnight) once, in one statement, then:
   - locks every field's owner, also of a field the crew added with the first pass;
   - replaces one farm by Field Setup's split, or by the owner, where that is not who is saved. A program linked to a farm that no longer pays the field goes with it, with a line in the link's own history;
   - on an ordinary job writes the same on a planned field with nothing saved, because Create Invoice needs a saved split.
4. **Joining:** a trigger on `job_fields` and on crew-added rows of `job_applied_record_fields` locks a field that joins a started job.
5. **Eight readers** take the locked owner where they took the owner of now, or as the last fallback of the proof the job's customer: `resolve_line_split_vector` (Split Billing), `_field_job_setup_payers`, `_job_post_notice_farms`, `_job_pre_notice_farms`, `preview_job_pre_notice`, `_field_work_extra_eligible`, `_field_work_extra_payer`, `get_job_proof_data`. On a planned job the notice before spraying passes over one farm, so it names whom the start will take.
6. **`get_job_page_payers(job)`**, read only, for the job page: the locked owner of each field of a started job. On a tank job also every farm that pays for what was sprayed, for the office's worker protection notice.
7. **Jobs that are there when it is applied:** started and completed jobs with no live invoice get a lock for each field, also one sprayed and since taken off the plan, with the owner of that day; planned and invoiced jobs get nothing. No job, split or bill changes. Two answers can: the proof of a started job with no split saved and no bill (from the job's customer to the owner, who is billed), and the notice before spraying of a planned job with one farm saved that is not Field Setup's or the owner (it names whom the start will take, and a tank job no longer lists the saved farm as not told).

## Job page

- **Planned job:** a field with one farm saved is read like a field with nothing saved: it shows Field Setup's split, or the owner. The next save stores that. If it cannot be read, "Try again" appears and saving waits, as today.
- **A farm picked by hand for the whole field on a planned job** gets one line under the box: "When the job starts, this field bills Field Setup's split, or its owner if there is none. To have another farm pay for all of it, set that up in Field Setup." Nothing is blocked.
- **Started job:** a field with nothing saved shows Field Setup's split, or the locked owner.
- **Completed tank job with nothing saved:** the line says what the bill goes by, instead of "Check Field Setup".
- Linking or unlinking a program no longer changes which farm the page shows.

**The job page and the migration go in one step.** Undo: the page first, then `scripts/smoke/field-owner-locks-at-start-reverse.sql`. Splits written at a start stay.

## Already safe

- A job page left open over a start, or over any other change of the job, cannot save its old farms: the save refuses with "This job changed after you opened it".

## Accepted

- A split between two farms on a planned job stays, also one the page copied from Field Setup and that Field Setup has changed since. The page says so ("Field Setup now says") and offers the new one.
- A split between farms saved on a tank job is not what a tank job bills: that is Field Setup's split on the day sprayed, unless the office picks the job's own. As before.
- A notice sent before the field was sold went to the earlier owner. The window before the next one names the owner of now; nothing warns about the first. As before.
- A split in Field Setup with other shares for the application than for the products: an ordinary job bills both by the product shares. As before.
- `save_job` can be called with a new job that is already started. No screen does that; its fields are locked, and its splits are the ones sent.
- Crew see the job's customer for a field with nothing saved, and the crew's right to add a field does not count the owner of a planned field with nothing saved. As before.
- On a planned job with a program linked to a farm that no longer pays the field, a save is refused with the words there are today (ask for the plan link to be removed). The start itself works, and takes the link off.
- After the start the office can still change who pays on the job page, as today.
- A field added from the page to a started job, and sold between the page reading its owner and the save: the lock has the new owner, the saved split the one the page showed.
- A Field Setup split that begins after the start does not reach an ordinary job: it was settled at the start.
- A tank job is billed by Field Setup's split on the day sprayed. Where that split changed after the start, the proof can go by the split saved at the start, as it did before.
- The crew starts a planned job by spraying an added field, and the sale of a planned field before the start took away the farm that made it allowed: the crew's next pass there is refused, the office can enter it.
- A start at the same moment as an acres or boundary save of one of its fields can deadlock. The database refuses one of the two whole, and trying again works. Other saves of a job carry the same risk already.
- Before the start, the Jobs list, worksheets, Split Billing and what the crew may add still read the saved row.
- Program Tracker counts the acres of a field with nothing saved for its owner of now, also after the start. As before.
- **The start is when the app is told.** Work written on paper and entered after the field was sold starts under the new owner. As before. (To put to Mason.)
- A Field Setup split that adds up to 99.99 (three times 33.33) is written on the job as a whole 100%: the main payer takes the rest.
- Each farm pays its own price (`20270508160000`): the price goes with the farm that pays. So after a sale the owner at the start pays by its own quote for the field, or its own price level, not by the buyer's.
- Each farm pays its own spray rate (`20270508170000`), in the same way: the owner at the start pays its own rate, not the buyer's.
- What a start replaced (a farm picked by hand) is not kept anywhere.
- A farm that Field Setup lets pay only for the application is not on a job's saved split, so its program cannot be linked there and the proof of a job with a saved split leaves it out. As for every saved split.
- Between midnight and the nightly refresh the page and the notice before spraying can still show yesterday's split; the start takes today's. The page of a completed tank job with nothing saved shows Field Setup's split of now. As before.
- Complete Job on a job nobody started: a split another person saves in the moment between its Start and its completion is billed as they saved it, without a new look. When the answer to that Start is lost, that moment lasts until Complete Job is pressed again. The bill goes to whoever is set up as payer when the job is done, so their split is the right one; any other change still asks for a new look.
- A field added to a job under way while someone sells it in the same minutes: the bill goes by the split the page saved.
- On a draft field invoice, picking the locations or typing the acres again takes the payers from Field Setup of today. As before.
- The start's change of who pays is not written to the activity feed.
- Deleting a field, or a farm that nothing else names, takes its locks along; the job then reads the owner of now.
- Jobs under way at the apply are locked to the owner of that day, for nobody recorded the owner at their start. Invoiced jobs get no lock: sent back later, they go by the owner of then.
- Undone and applied again, the locks are made anew with the owners of that day.
- The browser walk leaves the billing start date on the throwaway test copy, as other walks do.

## Proof

On a throwaway database with the real schema (`scripts/smoke/prove-field-owner-lock-real-schema.mjs`): every way to make and start a job, sold before and after the start, before and after the apply: who is told before and after, whose bill and how much, whose proof. Every reader's answer for every job, right before and right after the apply. One farm picked by hand, with and without a split in Field Setup, of today, of tomorrow and added after the start; a real split between farms; a page left open over a sale or a new split; linked programs that stay and that go; each farm's own price, by level and by Firm quote, and its own spray rate, after a sale (M1 to M7); fields added later, taken off and put back, or added by the crew under its own login; cancel, a second press of Start, a sale, an acres save and a boundary save at the same moment as a start; deletes, who may read what, and the undo. Protections taken out one at a time must make a case fail. The browser walk is `scripts/local-app/e2e/field-owner-lock.spec.ts`.

## Reviews for the move onto `Dev`, 2027-01-01

Both read `5f82114a03`. Claude Opus (security and correctness): 0 BLOCKER, 0 HIGH, 1 MED, 5 LOW. gpt-6-luna: 0 BLOCKER, 0 HIGH, 0 MED, 1 LOW.

- **MED, fixed:** the line "When the job starts…" showed for a farm picked from the list, but not for one left as the only payer after another was taken off and its percent typed. Now it does, on ordinary and tank jobs.
- **Fixed:** Try again after a failed payer read keeps the saved owner without a message; the worker protection notice waits until every payer is read; a tank job closed with nothing sprayed is not said to bill by the day it was sprayed; the page tests refuse another job's id.
- **Kept, now written under "Accepted":** a split a colleague saves while this page waits for a lost answer to its Start.
- **Kept:** a completed tank job with no split shows no payer row. It says whose bill it is in words, because the bill goes by the day sprayed.

**Sol, round 1, read at `115db4a3ba`: clean. 0 BLOCKER, 0 HIGH, 2 MED, 2 LOW.**

- **MED, fixed:** when Complete Job started a job and then stopped, the page kept the payer from before the start. After the form is left the page reads the job again; when weather was typed, which that would drop, it says to reload.
- **MED, fixed:** an email that went out keeps its exact text for the log, also when a later press of the same try finds it was already sent.
- **LOW, fixed:** the window no longer says "told again" for a farm that the open try already told.
- **LOW, accepted:** the proof's quote cases insert the job as the quote conversion writes it; the conversion itself did not change here.

**Sol, round 2, read at `d8ed970502`: 0 BLOCKER, 2 HIGH, 2 MED, 1 LOW.** Both HIGH are about another rep's job. Mason, 2026-12-25: any rep may change any job, "but warn them" (`docs/manual/decision-log.d/2026-12-25-other-rep-spray-job-warning.md`). So neither becomes a block; the warning was missing something.

- **HIGH, fixed:** the first tank load of another rep's job starts it, and the start settles who pays. The question on the Mixer Tablet now says so.
- **HIGH, fixed:** the two notice buttons on the job page now ask "This is Rep A's job. Go ahead anyway?" first, as every other change there does.
- **MED, fixed:** the read of the locked owners has a time limit, so a request that hangs ends in "Try again" and not in a page that keeps loading.
- **MED, not taken (first fixed, then put back in round 3):** a person who leaves the page during a notice before spraying does not stop the emails that are left. They said yes to that list, and the server's list is read again before every email. Stopping half way was worse: a new page starts a new try, which emails the farms already told a second time.
- **LOW, fixed:** a job deleted between two emails ends the try instead of asking to send again.

**Sol, round 3, read at `4338f678b9`: clean. 0 BLOCKER, 0 HIGH, 8 MED, 1 LOW, 2 older.**

- **MED, fixed:** leaving the Complete form after its start reads the job again behind the loading screen, so nothing typed meanwhile is lost.
- **MED, fixed:** the same when the answer to that start was lost: the page no longer goes on showing a planned job.
- **MED, fixed:** the time limit now covers Field Setup's read too, on a planned job as well.
- **MED, fixed:** leaving during a partly sent notice before spraying no longer ends the try (see round 2).
- **MED, put off:** a tank pass removed and its field taken off the job before the apply, then the field put back after a sale: it locks the buyer. Three rare steps around one apply.
- **MED, put off:** one farm saved at 99.996% that is also who pays keeps that share, as today. The job page saves whole hundredths.
- **MED, put off:** a tank pass recorded before a split change, with the first load confirmed after it: the proof of the farm that is billed can leave the field out. The bill is right.
- **MED, put off:** a planned tank job whose payer changes between today and its day: the preview does not mention today's farm. The notice goes to the right farm.
- **LOW, known:** the pinned entry for `get_job_proof_data` in the live database checks is refreshed after the live apply, as the migration's record says.
- The two older ones, and the four put off, are on Mason's private findings list.

**Sol, round 4, read at `ad0a875a17`: clean. 0 BLOCKER, 0 HIGH, 5 MED, 2 LOW, 1 older.** Then moved onto `Dev` at `0053522e6e`.

- **MED, fixed:** WPS Notice is off while the job is being started, completed, saved or cancelled, so it cannot print the payers of before.
- **MED, fixed:** a start that gives no usable answer counts as "may have been started" from the moment it is sent; only a refusal takes that back.
- **MED, fixed:** the page remembers that it must read the job again until it has done so, also when the Complete form is opened and left twice.
- **LOW, fixed:** on a planned job the note says "If nothing changes before the job starts, it bills ..." and no longer that saving decides it.
- **MED, put off:** in the few minutes after midnight before Field Setup's copy is refreshed, a save can store yesterday's split on the day a new one begins, and the start keeps a split between farms. On Mason's private findings list.
- **MED, older, already on that list:** the general text in the log after a lost email answer.
- **LOW, known:** the pinned entry for `get_job_proof_data`, see round 3.
- Older, on that list: the start behind Complete Job has no time limit.

**Sol, round 5, read at `cb317cfc15`: 0 BLOCKER, 1 HIGH, 5 MED, 1 LOW, 2 older.**

- **HIGH, settled by Mason (2027-01-01, "Keep it, run Sol"; `docs/manual/decision-log.d/2027-01-01-started-job-drops-program-of-application-only-payer.md`):** a tank job with one farm saved and a program linked to it; Field Setup then has another farm pay for the products and the saved farm for the application only. The start unlinks the program, so Program Tracker stops counting those acres. The app has no other way today: a link can only name a farm on the job's saved split, which is the split of the products (`job_payer_program_links_saved_split_fk`), so a start that kept the link would be refused. The bill is right. Built as it was; the line in the link's history now says that another farm pays for the products.
- **MED, fixed:** after a start from the Complete form the page always reads the job again, also with weather typed, which stays. The message that asked for a reload is gone.
- **MED, fixed:** Start Job waits while the WPS Notice is being made.
- **MED, put off:** a program picked but not yet saved under "Payer programs" is dropped when the job starts: the payers can be others then.
- **MED, put off:** a tank job invoiced before the apply, then sold, then sent back to be billed again has no lock; its note speaks of the owner at the start.
- **MED, older, on Mason's list:** an ordinary job already started with no split anywhere cannot make its invoice.
- **LOW and the 2 older:** as in rounds 3 and 4.

**Sol, round 6 (approved by Mason), read at `ce76159e26`: 0 BLOCKER, 1 HIGH, 9 MED, 2 LOW, 4 older.**

- **HIGH, fixed:** on a planned job the crew's page still took one farm saved for a whole field as who pays, so the WPS notice a crew member printed had a copy for a farm that the start passes over. The crew's page now goes by Field Setup, like the office's. Where Field Setup has no split the saved farm is still shown, but it gets no copy; the field's owner does.
- **MED, fixed (second time raised):** the apply now locks the field of every pass, also one the office removed, so a field taken off and put back after a sale keeps its farm. Proof case O4.
- **MED, fixed:** details typed in the Complete form stay when the start behind it saved empty ones.
- **MED, fixed:** Complete Job waits while a WPS notice is being made. Left as it is: after a Start Job that gets no answer the page can show, and print for, the payers it read before. They differ only when Field Setup changed since the page was opened.
- **LOW, fixed:** the Mixer Tablet's question speaks only of a field where one farm was picked for all of it.
- **MED, not from this change (second time raised):** the few minutes after midnight, see round 4. The same save stores the same split and bills by it without this file.
- **MED, put off:** an office page left open over the apply, on a job already started with no split saved, can save the owner it showed when the field was sold in between. The app and this file go live together, and a page opened after that is right.
- **MED, put off:** a Field Setup split that adds up to 99.99% is taken as it stands, as every other reader does; an ordinary job then bills 0.01% less.
- **MED, put off:** an unsaved program pick at Start, and the note of a tank job invoiced before the apply, see round 5. Neither changes a saved record or a bill.
- **MED, no change needed:** the undo script refuses while later migrations are in, on purpose. This file gets the newest number when it lands.
- **LOW and the 4 older:** the pinned entry for `get_job_proof_data`, see round 3; the older ones are on Mason's private findings list.

**A second reader (Opus), at `14abf28940`: 1 HIGH, 4 MED, 4 LOW.**

- **HIGH, fixed:** the first fix of the crew's page did nothing. The crew's rows carry no percent, and the rule looked for 100; the test gave its rows a percent the real ones do not have. One row alone for a field now counts as all of it, the test's rows look like the real ones, and the browser walk prints the notice as a crew member.
- **A result of that fix:** a crew member is not shown the name of every farm in Field Setup. Where such a farm pays for a field with one farm saved, the notice is not printed and the page says to ask the office, as it already does for any farm it cannot name.
- **MED, fixed:** weather that was looked up, kept over such a start, is still emptied when the day sprayed is changed.
- **MED, put off, as today:** the WPS notice of a started job goes to the field's owner of now and to who pays; the field sheet, the loader worksheet and the chemical report of a planned job can still name the farm saved; the page goes back to the list when a reload after the Complete form fails.
- **LOW:** two are gone with the fixes, and two are as today: a tank job with no split anywhere is under the job's customer in the season acres report, and an office report can prefer the job's split.

**Sol, round 7 (approved by Mason), read at `6ccf5812d3`: 0 BLOCKER, 1 HIGH, 5 MED, 1 LOW, 3 older.**

- **HIGH, fixed by a rule of Mason (2027-01-01, "Yes office prints"; replaced later that day, see the review at `c379971c42`):** a tank job with no split anywhere, started and then sold: the crew's page printed the WPS notice for the new owner only, and the farm that pays had no copy. The crew's page cannot read the locked owner, so on a started job it no longer guesses: it prints nothing and says to ask the office. The office's page reads the locked owner, so its copies go to both farms.
- **MED, fixed (second time raised):** a Field Setup split of 99.99% becomes a whole 100% on the job at the start, the main payer taking the rest. Proof case S13.
- **MED, no change needed (second time raised):** the undo script refuses while later migrations are in. This file gets the newest number before it lands, and its proof runs the undo.
- **MED, no change needed:** Split Billing's resolver can name the locked owner to a sales rep who has the Jobs page turned off. Every active rep may bill and see any customer (Mason, 2026-10-13), and the function is for active reps and admins only, as before.
- **MED, put off:** a crew's WPS notice for a farm that pays only for the application. Field Setup does not let anybody save two different splits.
- **MED, put off:** an unsaved program pick at Start, see round 5. Nothing saved changes.
- **LOW and the 3 older:** see round 3 and round 6. Who may send a notice on another rep's job is Mason's rule: warn, never block.

**Security review (Claude Opus), read at `a8b927fb1c`, on `Dev` with each farm's own price and spray rate: 0 BLOCKER, 0 HIGH, 0 MED, 6 LOW.**

- **LOW, fixed:** the new private table could keep the read right that new tables give a reporting login by default. Every row was closed to it already. The migration now takes that right back and refuses to finish if any login but the owner has one. Proof case A2.
- **LOW, as settled:** an owner set wrong at the moment of the start stays locked; the office then puts a split on the job or in Field Setup. A farm that a start replaced is not kept. The crew can see who a started job bills.
- **LOW, put off:** the earlier owner's proof shows the field's boundary and harvest date of now; a field on a pass that was removed before the start gets a lock, which matters only when it is put back after a sale.

**Sol, round 8 (approved by Mason), read at `cd2d610a6c`, on `Dev` with each farm's own price and spray rate: 0 BLOCKER, 1 HIGH, 5 MED, 3 LOW, 4 older.**

- **HIGH, fixed:** the office's worker protection notice of a tank job that was sprayed, sold and closed had no copy for the farm that pays. The page went by today's Field Setup. Now the office's page asks the database which farms pay for what was sprayed (`sprayed` in `get_job_page_payers`) and adds them; without an answer it prints nothing and says so. Proof case Y1, the page tests, and the walk, which now reads the farm from the printed file.
- **MED, fixed:** a field whose main payer has only 0.01% of a split of 100.01% stopped the start. The largest payer gives up the 0.01% then. Proof case Y2.
- **MED, fixed (second time raised):** the office's notice is not printed when the page and the database disagree on whether the job has started, as after a Start Job with no answer.
- **MED, gone:** the crew's notice of a job cancelled before its start. The crew no longer prints it, see below.
- **MED, put off:** the payer programs panel is drawn anew at the start; a link still being saved at that moment can show its old value until the page is read again. What is saved is right.
- **MED, put off:** a tank loaded on one day and sprayed on a later one, with the Field Setup split changed in between: the bill goes by the day sprayed, the chemical report by the split saved at the start.
- **LOW, fixed:** the walk checks which farm the printed notice is for; the functions are described in the migration's own record.
- **LOW, known:** the pinned entry for `get_job_proof_data`, see round 3.
- The 4 older ones and the two put off are on Mason's private findings list.

**Claude Opus, correctness, read at `c379971c42`: 0 BLOCKER, 1 HIGH, 4 MED, 6 LOW, 4 older.**

- **HIGH, removed by a rule of Mason (2027-01-01; `docs/manual/decision-log.d/2027-01-01-only-the-office-prints-the-wps-notice.md`):** the crew's notice of a started tank job went by today's Field Setup or the saved split, so it could miss the farm that pays. Three reviews in a row found a case like it. The crew's page no longer has the WPS Notice button; only the office can print it, and the crew's own rules for it are gone.
- **MED, fixed:** a planned job with one farm saved on a field that Field Setup splits three times 33.33% could not be saved, and after its start the page said that Field Setup differs. The page now shows and saves the whole 100% that the start writes.
- **MED, fixed:** the page no longer reads the job again over a connection that just failed, which could send the person back to the list.
- **MED, put off:** a field the crew added and sprayed, which is not on the plan, has no line on the office's notice. As before. The notice after spraying does reach its farm.
- **LOW, fixed:** the office's notice also names the locked owner when the page had filled in an earlier one; two pairs of proof cases had the same name.
- **LOW, as before:** a planned job that somebody else cancels can still be printed from a page opened earlier; Save and Cancel stay on while the notice is made.
- **Older, on Mason's list:** before the spraying the office's notice of a tank job goes by the split saved on the job, not Field Setup's; farms that do not pay can get a copy; a page opened before a colleague's change prints the payers it read; a tank job invoiced before the apply and sold later names the owner of now.
