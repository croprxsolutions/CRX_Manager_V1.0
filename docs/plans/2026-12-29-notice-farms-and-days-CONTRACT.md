# The after-spraying notice: the right farms, each with its own day

Status: sixth version, after two cold challenges and the reviews of the built database part. The database part is built and proven on a throwaway database (`scripts/smoke/prove-notice-farms-and-days-real-schema.mjs`); the screens are built with it. Both moved onto `Dev` on 2027-01-01 and were walked there on the local test copy; the pull request has the proof. Nothing is applied to staging or live. Read at `61ab9d6bdf`. Mason, 2026-12-29: "Yes, fix the farms and dates next". Live data UNVERIFIED. Farm names are invented.

"Tank-stock job": stock is taken when the tank is mixed (`jobs.stock_path = 'batch'`). "Ordinary job": stock is taken at completion.

## The rule

**A farm is told when it was set to pay for acres really sprayed. Each farm sees the last day of its own passes.** On a tank-stock job that is the split in force on the day each pass was sprayed, as its billing reads it. On an ordinary job it is the split its billing reads now, for the fields on its spray record. Invoices themselves play no part: voiding, sending back or billing again does not change who was sprayed.

## Today

The notice takes the job's saved split, else Field Setup's split of **today**, else the job's customer (`20270504130000` 176-228), and gives every farm the whole job's last day (`JobDetail.tsx` 1497-1558).

| Example | Told today | Under the rule |
|---|---|---|
| Tank-stock. Job saved under Smith, Field Setup says Jones, the office did not pick the job's split. Billing charges Jones | Smith | Jones |
| Tank-stock. The crew adds a field shared by Smith and Jones; Jones is on no planned field | Smith | Both |
| Tank-stock. Smith sprayed Monday, Jones Wednesday | Both "Wednesday" | Monday; Wednesday |
| Ordinary, no split saved on the job (made from a quote). The office corrects Field Setup from Smith to Jones and bills Jones | Jones | Same |
| Ordinary with a split saved on the job | Right | Same |
| Ordinary job of Smith. A sprayed field belongs to Jones and has no split, on the job or in Field Setup. Split Billing bills Jones | Smith | Jones |
| Ordinary. A sprayed field was later taken off the job | Nobody for that field | Its payer |

An ordinary job has one completion record, so one day for everyone.

## Who and when, exactly

- **Tank-stock:** `_field_job_pass_payers(job)`, billing's own answer for each kept pass above 0 acres: the job's split if the office picked it, else the split in force that day, else the farm an extra field was added under, else the field's owner. Grouped by farm, latest day. Removed passes and the day the job was closed do not count.
- **Ordinary:** each field above 0 acres on the filed spray record, also one that later left the job: the split saved on the job, else Field Setup now, else the field's owner, else the job's customer. The first three steps are Split Billing's (`20261013220000` 1988-2014); the last is a safety net. Create Invoice refuses a field with no split. The day is the record's.
- **As today:** a tank-stock job with no kept pass (nobody); an ordinary job without fields and without a record that names any (its customer); an ordinary job with fields but no record, or any job ended unsprayed (nobody); an old job on one shared invoice (the splits, not the invoice). An old record of an ordinary job that names no fields: everyone on the job, each field in the order above. No day on record: the start day, else the job's date; the answer says which.
- **Never while a correction is open:** the mark on the filed records, and also `_field_job_open_correction`, for a job a correction emptied.

**Where a tank-stock answer can differ from a bill already made.** Accepted:

| When | How likely |
|---|---|
| A field without a split changes owner after spraying | The likeliest: few fields had a split in November. Before billing no stored fact names the owner on the spray day. A made bill does keep who it assigned, but the rule does not read bills |
| A correction moves a pass to a day with another split | Rare. The bill shows "Usage changed" only when its amounts, acres or first day changed too |
| The split is changed again on the day of spraying | Rare. The last one saved that day counts |
| The office changes its pick | Not while the job is invoiced (`20270505030000` 550) |

## Database: `20270507010000_notice_farms_and_days.sql`

1. **`_job_post_notice_farms(p_job_id uuid)`**, private, STABLE: the one place that decides. It refuses a missing, unfinished or being-corrected job with today's codes. One row per farm: id, name, email, account number, whether it is the job's customer, day, where the day came from (`spray_record`, `job_start` or `job_date`) and field ids. A field is in a farm's list only when that farm pays on **every** kept pass of the field. The list is NULL when the record does not say which fields were sprayed.
2. **`preview_job_post_notice(p_job_id uuid) RETURNS jsonb`**, STABLE, read only, with sending's own sign-in, role and page checks. Per farm: id, name, day, where the day came from, "has an email", its field ids as in 1 (the screens compare them before each email), and an account number only when two farms on the list share a name. No addresses, amounts or invoices. Nobody to tell is an empty list.
3. **`_record_job_post_notifications_replay_impl_20261015`**, same signature: takes its farms from 1 and adds `spray_day` and `field_ids` to each farm in the answer. A saved first answer comes back as it was stored, less a farm that no longer qualifies, as today, with one change: where a farm in it has `field_ids`, only the stored fields it still pays for are kept, so a field that went to another farm meanwhile is not shown. A field that came to the farm meanwhile is not added: it may have been sprayed on another day than the stored one. Not known then or now: null. The days stay as stored.

All `SECURITY DEFINER`, `search_path = public, pg_temp`, owner postgres. 1 and 3: no login may call them; 2: `authenticated`. The preflight pins the replaced body, its wrapper and every function that decides the answer. Undo: `scripts/smoke/notice-farms-and-days-reverse.sql`. Tables, stored rows, bills, stock, commissions, spray records, who may send, and `send-email` do not change.

## One try

1. **Press:** the preview and the log are read; the window opens.
2. **Send:** both are read again. Any difference (a farm, a day, an email added or removed, a new row in the log): nothing is sent and the window shows the new list. Log rows are ordered by time, then id.
3. **Record:** the text saved with the rows names no farm: "Spraying notice for job 4821. Each farm's own text is saved when its email goes out. Ref 7f3a91c2". The ref is a short hash of the sorted customer ids, days, "has an email" and the template text. If the recorded farms and days are not the confirmed ones, nothing is emailed.
4. **Before each email,** the preview and the log are read once more. A changed list or day, an open correction, or a log row that is not from this page and is new, or turned from Failed to Sent, since the person confirmed stops the rest. So a slow first request that is recorded after somebody else has sent emails nobody.

**Trying again.** The same list gives the same text, so the same key finishes the same try. A changed list or template gives another ref, which the server refuses with `IDEMPOTENCY_INTENT_MISMATCH`. The old try stays as made; a fresh window with a new key shows the new list and who was already told. If the list the server saved is not the confirmed one, that try is let go too, because its saved answer never changes. A try older than 20 hours is let go as well: the server forgets a key after 24. When only marking is left (the email is out), neither the list nor the key is needed. A try that is let go while an email of it is still to be marked hands that farm to the new try, which marks it. It gets a new email only when its own day or the wording is no longer what that email said, with the usual "Already told" warning. A try with nothing left to mark is let go when the list is empty.

**"Already sent".** When the email service answers that this email had already gone out, the line is marked sent **without** new text. It keeps the neutral text; the exact email is in the email log.

**Accepted:** two people pressing Send at the same moment: each sees the other's rows and may stop, and in a second or two both can still send one. A change just after the last read is not seen. A farm recorded but not tried stays "Failed" in the log.

## Words

- "This emails 2 farms sprayed on job {number}, the whole job: Jones Farm (sprayed Dec 28), Smith Farm (sprayed Dec 26)."
- "No email on file, so only recorded: East Farm (sprayed Dec 26)."
- On an invoice: "The farm billed on this invoice, Jones Farm, is not on this list. Check who should be told before you send."
- "No spray day is on record for East Farm; Dec 26 is used." Only when the day did not come from the spray record. Days are shown as calendar dates, never through a timestamp.
- Same name twice: "Smith Farm (account 1042)".
- "Nothing was sent yet: the farms or their spray days changed. Check the new list."
- "We couldn't check who would be told, so nothing was sent. Try again."
- Afterwards, by name: "The email service would not send to West Farm. Call them." Answer lost: "We could not confirm the email to West Farm. It may have gone out." Stopped: "Not tried: East Farm, because the list changed."

Nobody to tell: a message, no window, as today. No text mentions another farm's invoice. The Settings wording, its date format, the sent-before warnings and the button names stay.

## "Send Proof"

It shares the record function but picks each farm's fields by the old order, and adds up a field's acres over all passes. Smallest safe way: show only the fields in that farm's `field_ids`, with its `spray_day`. None left: no email, and the result names the farm. Blank `field_ids`: the proof stays as today. A separate path with today's behavior would need a second copy of the record function and would still show a farm fields it was not set to pay for. An answer without `field_ids` or a day (an older database) sends nothing. The proof may miss a field; it never shows another farm's. No code found opens this page for a job's invoice.

The list is read before anything is saved; without it nothing is saved or sent. The try is let go, the preview closes and the log is read again when the answer lacks `field_ids` or a day, when a farm or day is not in today's list, or when the farms, days or fields differ from the first try's. Just before every email the list is read again, and a change or an open correction stops the rest. When nobody on the first list is told any more, the preview closes too. An email that had already gone out keeps the neutral text on its line. **Not seen:** fields that change while the farms and their days stay the same: one added between two tries, one moved after a lost first answer, one moved during a send (one follow-up).

## Proof

Real-schema run in Docker as real logins, failing before and passing after:

1. Every example and "as today" line above; expected farms and days come from the fixture, never from the helper. Ordinary: Field Setup changed before and after billing, first saved after spraying; no split with another owner, also through Split Billing; a sprayed field that left the job. Tank-stock: one field, Monday under Smith, Wednesday under Jones, also its `field_ids`; latest pass removed; pass moved to another field; later pass under a new split; closed on a later day; Central midnight; clock change.
2. Void one invoice, void all, send back, bill again: the list never changes.
3. Tank-stock farms are the payers the bill names, for jobs billing can work out. No split; owner changed, before and after billing; split first saved after spraying; a $0 farm; a corrected later pass that changes the payer.
4. Correction open, also on a job a correction emptied.
5. The real public functions: same try repeated; changed text refused; an old screen's try repeated after the migration and after the undo, with a farm added, removed or replaced; expired key; two people, two keys; two farms with one name, one replaced by the other.
6. Admin; rep with only Field Invoices, only Job Schedule, neither; office; applicator; driver; inactive; signed out. The preview's exact keys.
7. The undo, with new lines in the log. Bills, stock, commissions and spray records unchanged.

Screens: for each email the **recipient, subject, body and log line** checked together, with a saved Settings wording: two farms, two days; answer lost after the email went out; the list changed at each of the four steps; the template changed after a partial send; somebody else's lines saved between the first recording and its answer (put in by the test: no ten-second wait, and no two people sending at once); January 1 and both clock changes in the window; new screens on the old database send nothing. The email function's own answers: its Deno tests with a fake provider. Browser walk as a rep with Job Schedule off, widths 360, 820, 1440.

## Landing

1. The field billing files, `20270504130000`, `20270506200000` and the `send-email` version already planned with them.
2. **This migration and the new screens, in one step.** The migration never goes live without them, and never into the practice app without them: the old screens would give a farm that is on the list only now the whole job's last day. The migration runs first, the screens straight after it. The migration runner applies it, so the undo finds its ledger row. The invoice button comes along, because both pages share the sender.
3. Reload every job page and invoice that was open before: an old page names one day to every farm.
4. Undo: the screens first, then the undo file, also in one step.

An unfinished try from before the change, finished in an old tab, may leave out a farm that qualifies only now: press Send from a reloaded page.

Best live before the first tank-stock job is completed.

## Risks, accepted

- An ordinary job without a saved split, where Field Setup is changed after billing and the notice is sent only later: the notice goes to the new payer, as today.
- The tank-stock cases in the table above, and those under "One try".
- A field with no split changes owner after spraying: the notice goes to the new owner. Billing answers the same, and the window names every farm before sending.
- Two farms with one name, one replaced by the other: only farms on today's list show an account number, so a warning about the earlier one does not say which.
- An old tab open across the change can finish its old try without a farm that qualifies only now ("Landing").
- A farm that owes $0 is refused by the email service when the job has other invoices; the result names it.

## Follow-ups, not in this piece

- The email service refuses a farm without a live invoice when the job has other invoices, and everyone after a bill is sent back; such a farm is phoned for now. It also does not check the farm list itself. Both need a change to it and Mason's separate yes.
- The before-spraying notice has the same wrong-farm fault on tank-stock jobs and needs its own rule: the day is not known yet.
- The application report, loader worksheet and proof data still use the old order.

## Question for Mason

Fix the before-spraying notice next? **Recommended: yes.** Asked 2026-12-29; this piece does not wait for the answer.

## Challenge

**Round 1.** gpt-6.3-astra, 2026-12-29, read at `7c0433ffc2`: 26 findings (5 BLOCKER, 10 HIGH, 7 MED, 4 LOW), "build after fixes". Settled as follows; round 2 below changed some of it.

- **B1** corrected pass given another farm's day: gone, the saved bill is not read.
- **B2** email service refuses $0 and sent-back farms: follow-up; the farm is named.
- **B3** email service does not check the list: follow-up; the screen reads it before each email.
- **B4** a retry could store a day that was not emailed: "already sent" stores no new text.
- **B5** "Send Proof" could show another farm's field: `field_ids`.
- **H1** invoices do not say which fields: gone, not read.
- **H2** old shared invoices: as today, by the splits.
- **H3** a voided invoice dropped a farm: gone.
- **H4** added or moved pass on a billed field: tank-stock only, the split of its own day.
- **H5** correction on an emptied job: checked directly.
- **H6** a saved answer cannot be extended: dropped; a try stays as made.
- **H7** a rep sees another rep's farms: accepted, reps already read customers and this log; no invoice facts are returned.
- **H8** `can_email`: dropped.
- **H9** two people beyond the same second: narrowed by reading the log again before each email; the rest accepted.
- **H10** old screens on the new database: right farms, single day; both pages' screens land together.
- **M1** split member with 0% of every line: told, it was set to pay for the field.
- **M2** billing preview as the standard: only where billing can answer.
- **M3** pauses, closing day, midnight: defined, tested.
- **M4** changed list: the whole list is compared at each step.
- **M5** address added during a try: "has an email" is in the ref, so the list counts as changed. Address changed: the service refuses the old one and the farm is named.
- **M6** blocked and untried farms: named in the result; the log says "Failed", accepted.
- **M7** wrong error code: the shared sender already has the right one. Expired key: fixed.
- **L1** landlord example: removed, Field Setup refuses such a split today.
- **L2** crew example: corrected to a shared field.
- **L3** Send cannot be switched off in the window: no longer needed.
- **L4** same names: account number. The window does not promise what the email says.

**Round 2.** gpt-6.3-astra, 2026-12-29, read at `fdf1654491`: 11 findings (1 BLOCKER, 4 HIGH, 4 MED, 2 LOW), "build after fixes".

- **B1** ordinary field with no split told the job's customer: now the field's owner, as Split Billing.
- **H1** a sprayed field that left the job: the filed record's fields are walked; no refusal.
- **H2** the text did not identify the farms: it carries a ref of ids, days, email flags and template.
- **H3** a slow first request after somebody else's send: stopped by the log read after recording; no server change.
- **H4** an old tab finishing an old try can miss a new farm: accepted, now said under "Landing".
- **M1** a field with two payers over time in "Send Proof": only fields the farm pays on every pass.
- **M2** a bill stores who it assigned: wording corrected; an owner changed after billing stays accepted.
- **M3** "Usage changed" is not certain: wording corrected.
- **M4** the saved text named several farms: it names none.
- **L1** claimed repair of the error code: dropped.
- **L2** where the day came from: returned; days shown as calendar dates.

**Reviews of the built database part.** Permissions, migration drift and gpt-6.3-astra, 2026-12-29, read at `8cc4dc8610`: 0 BLOCKER, 2 HIGH, 6 MED, 15 LOW.

- **HIGH** a new owner of a field with no split gets the notice for earlier spraying: accepted, see "Risks".
- **HIGH** the old screens give a farm that is new on the list the wrong day: the migration and the screens go in one step, see "Landing".
- **MED** a retry gave back stored fields that had gone to another farm: only stored fields the farm still pays for. The first fix gave today's fields, which could add one under a stored day it was not sprayed on; corrected after the next review.
- **MED** old try across the change, and the $0 farm: accepted, see "Risks".
- The other findings are fixed in the migration, its undo, the proof, the smoke chain or the wording.

**Sol (gpt-6-sol, high), round 1, 2027-01-01, read at `6bd8a2cd62`: 0 BLOCKER, 1 HIGH, 7 MED, 1 LOW.**

- **HIGH, fixed:** the worker protection notice of a job with several farms was one sheet that named every farm and its fields. Each farm now has a copy of its own, with only the fields it owns or pays for.
- **MED, fixed:** the migration takes back a default grant on its two new functions, and the proof applies it with such a default set; an email address added between two tries starts a new try; an email without a clear answer is tried again at the next press, and the message says so; "Send Proof" takes each farm's fields from the notice list, not from the older read by customer; a send started on one invoice shows no window on another invoice of the same job; the notice waits while the invoice itself is being emailed; the worker notice uses the payer's name that came with the job.
- **LOW, refuted:** the service-acre switch in `field-billing-preview-proof-cases.mjs` has its caller in the pull request that makes a tank job's invoices. That shared file is taken over whole, so the two do not conflict.
- **Older than this work, on the private findings list:** four points about reads without a time limit, long lists, and the email service.

**Sol, round 2, read at `40ce638e0b`: 0 BLOCKER, 1 HIGH, 7 MED, 1 LOW. All fixed.**

- **HIGH** the crew page shows the job's customer as payer when it finds no split, and the worker protection notice took that for a fact. Only payers that were read count now; without any, the field goes to its owner. The notice is not printed while a field's payers are not loaded.
- **MED** one file held every farm's copy: each farm has its own file.
- **MED** fields that change hands between the same farms on the same day: the list also gives each farm's fields, and every look compares them.
- **MED** "Send Proof" used the farm's last day also when that day's field was not shown: it uses the last day of the fields shown.
- **MED** a sprayed field that was taken off the job was missing from the proof without a word: that farm gets no proof, and the screen says to call.
- **MED** an address corrected after an unrecorded email: the new address gets its own email.
- **MED** an email that had not left when the page gave up could still leave later: it does not any more.
- **MED** recording an email that went out no longer waits for the log or the wording in Settings.
- **LOW** the window promised a second email to farms that are not on the list any more: it names them apart.

**Sol, round 3, read at `c5281f8c61`: clean. 0 BLOCKER, 0 HIGH, 7 MED, 1 LOW.** That piece went to `Dev` as reviewed; these are settled in the next one (notice before spraying).

- **MED, fixed:** an email that went out is marked also when its job or invoice cannot be read; "Send Proof" reads the notice list again after a lost answer; a worker protection notice is not printed for a farm whose name the page does not show; the message about several files asks to check that all arrived; a private value with an address-like piece in it leaves error reports whole.
- **MED, refuted:** the window closes when the list cannot be read before a later email. The message names who was not tried and says to press Send again, the button stays, and the same try is finished. Opening the window again needs the read that just failed.
- **MED, settled at the merge:** the migration number is older than the newest in `Dev`; it gets its final number right before the merge.
- **LOW, fixed:** this contract now says that the preview gives field ids.
