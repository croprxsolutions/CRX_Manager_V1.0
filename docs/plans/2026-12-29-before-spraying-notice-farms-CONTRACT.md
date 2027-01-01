# The before-spraying notice: only the farms with work still expected

Status: fourth version, settled, after the reviews of the built database part. The database part is built and proven on a throwaway database (`scripts/smoke/prove-before-spraying-notice-farms-real-schema.mjs`), on top of "the after piece" (`2026-12-29-notice-farms-and-days-CONTRACT.md`); the screens are built (`JobDetail.tsx`, `src/lib/jobPreNotice.ts`, `src/lib/preNotification.ts`) and tested on the real page with faked answers; their browser walk (`scripts/local-app/e2e/prenotice-farms.spec.ts`) passes on the local test copy since 2027-01-01; gpt-6.3-astra read them at `82d12e7758` (0 BLOCKER, 0 HIGH, 7 MED, 3 LOW) and at `4bbf79665f` (0 BLOCKER, 0 HIGH, 5 MED, 2 LOW), and all seventeen are fixed; nothing is applied anywhere. Read at `fdf1654491`. Live data UNVERIFIED. Farm names are invented. "Tank-stock job": `jobs.stock_path = 'batch'`. "Ordinary job": stock is taken at completion.

## Today

The notice goes to the split saved on the job, else Field Setup now, else the job's customer, for every planned field (`20260701210000` 94-145). The window names nobody. The email gives the date on the sender's screen (`JobDetail.tsx` 1276-1450).

| Example | Told today | Under the rule |
|---|---|---|
| Tank-stock. Job saved while Field Setup said Smith; it now says Jones | Smith | Jones |
| Either kind. Smith's job, made from a quote, on Jones's field; no split anywhere | Smith | Jones |
| Tank-stock. Smith's field is finished, Jones's is not | Both | Jones |
| Tank-stock. The crew added West's field and reported 25 acres left | West is not | West too |

## The rule

**Tell the farms responsible for the work still expected on the job.** Decided per field, then grouped by farm.

- **Still expected, tank-stock:** the field-work screen's own count, in one query over planned fields and fields with a kept pass (`20270505070000` 602-631). Planned less sprayed less closed acres are above 0; or the latest kept pass reports acres left that the office has not closed since; or a planned field has no acres recorded, which is unknown, not finished. A field that looks finished also stays while two of its entries may be the same pass, by the screen's own test (645-653): keeping both settles it, removing one brings the acres back.
- **Still expected, ordinary:** every planned field. Entries typed before completion are optional and never say a field is finished.
- **Responsible, tank-stock:** everyone with a product or application share above 0 in the Field Setup split in force on the job's date, or today once that has passed; else the field's owner. The job's own split does not count: the office can pick it only after closing (`20270505030000` 553).
- **Responsible, ordinary:** the split saved on the job, else Field Setup now, else the owner. With no split, Split Billing charges the owner and Create Invoice refuses.

| Case | What happens |
|---|---|
| Every field finished | Refused: "No field on this job has acres left to spray." Never the job's customer instead |
| The crew reported acres left on spots with no field linked | No farm is told for them; the window says so. With nobody else to tell, that is the reason shown. The acres are added over all entries on such spots, so they do not say how many spots there are |
| No fields at all | The job's customer, as today; the window says so, beside any unlinked acres |
| Date passed, or marked done by the crew | Not blocked; the window says so |
| Closed, ended, cancelled, deleted, being corrected | Refused, as today |
| Date, field or split changed after a notice | Nobody is told again by itself; the window shows the new list and day |
| On the split but will owe $0; inactive | Told, as today |
| No email on file | Recorded, not emailed, and named |

**The day** is the job's saved date. It may be one nobody chose: a job made from a quote without a needed-by date gets the day it was made (`20270429070000` 83). So the window shows it.

## Database: `20270507020000_before_spraying_notice_farms.sql`

1. **`_job_pre_notice_farms(p_job_id uuid)`**, private, STABLE: decides, and refuses a missing or closed job with today's codes. Per farm: id, name, email, account number, whether it is the job's customer.
   It reads the fields still expected, the possible double entries and the unlinked spots from a second private function, `_job_pre_notice_fields(p_job_id uuid)`, so the list and the warnings cannot disagree.
2. **`preview_job_pre_notice(p_job_id uuid) RETURNS jsonb`**, STABLE, with sending's own sign-in, role and Job Schedule checks. The job's date, "marked done", "no fields", the names of fields with a possible double entry (with the field's farm in brackets where two fields on the job share a name), the acres left added over all entries on spots with no field linked, and per farm id, name, "has an email". For a tank-stock job also the farms on its own split for those fields that are not on the list. Account numbers only when two farms in either list share a name. No addresses, shares or amounts.
3. **`_record_job_pre_notifications_replay_impl_20261015`**, same signature, takes its farms from 1. Its answer gains one field, the job's date it used. A repeated try gets its first answer, date included, less farms that no longer qualify; when none is left it refuses with its own code, `NO_RECIPIENTS_LEFT`. The activity line names the job's customer only when told.

All `SECURITY DEFINER`, `search_path = public, pg_temp`, owner postgres; 1 and 3 for no login, 2 for `authenticated`. The preflight pins what is replaced and read. Undo: `scripts/smoke/before-spraying-notice-farms-reverse.sql`. Who may send, tables, stored rows, billing and `send-email` do not change.

## Screen

JobDetail's own before-send stays. It reads the preview at the button and again at Send. Before the first email it also compares the recorded answer with what was confirmed: farm ids, who has an email, the job's date. Any difference, or a missing date, sends nothing. The email gives that saved day, not the form's.

A difference, the empty-list refusal and `IDEMPOTENCY_INTENT_MISMATCH` are definite: the key is retired, the log is read again and a fresh window opens. Only an uncertain failure keeps the key, so pressing again finishes the same try.

The first line and "told again now" count only farms with an email.

- "This emails 2 farms with acres still to spray on job {number}: Jones Farm, West Farm. Job date: Dec 30, 2026."
- "Dec 20, 2026 has passed. Check the day before sending." / "The crew marked this job done."
- "This job has no fields, so the notice goes to its customer, Smith Farm."
- "North (Jones Farm) has two entries that may be the same pass, so its acres left are not certain. Check Field work review."
- "The crew reported 25 acres left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms."
- "Jones Farm is on this job's saved split but is not on this list. Check who should pay for the remaining fields before sending."
- "Told before, and told again now: Jones Farm. Told before, not on this list: Smith Farm."
- "No email on file, so only recorded: East Farm."
- "Nothing was sent yet: the farms or the job's date changed. Check the new list."

A farm name with a `$` in it can garble the text of this notice (`interpolatePreNotification` in `src/lib/preNotification.ts`). That was fixed first for the after notice (S9 in the button branch), and here with the screen part.

Where this section was silent, the screens do this:

- The log of earlier notices is read with the list, at the button and at Send. If it cannot be read, nothing is sent.
- An earlier line marked Failed with an address may have gone out, so the window names that farm: "An earlier try to Jones Farm is marked Failed, but its email may have gone out. Check with them first." Also beside an older successful notice, and for a farm no longer on the list. Not for a try this page stopped itself before any email, and not once an email to that farm went out later, by the time it was sent, also from the open try.
- An unfinished try of this page: "The last try from this page did not finish. This finishes it for Jones Farm; anyone that try already emailed is not emailed again. If you changed an email address, reload the page first."
- Right after the recording the list is read once more, because a repeated try is answered with its first list and date. Everything the window showed from it is compared, the warnings too. If that read fails after an email of the same try went out, it says "nothing more was sent".
- While a notice is checked and sent, the form and Save, Cancel Job, Start Job and Complete Job are held, as they are during the page's other saves; and while this page cancels, completes, starts or saves the job, the notice button and Send are off. Right before the recording and before the first email the page checks that the person is still on it, that the job it shows is still scheduled or in progress, and that there are no unsaved edits. Emails already under way are finished.
- When only a warning or the log changed (any notice line new or in another state), the window says "something changed while this window was open", and the key stays. After an email of the same try went out it says "Nothing more was sent". When the server refuses a try because the wording changed: "the notice changed since the last try. Check the list." When its record of the try is lost or unreadable: "the last try cannot be finished. Check the list." Both let the key go.
- The text saved before the email names no farm; it used to name the job's customer, who may not be told. It carries a short reference to the list and the wording, so the server refuses an old key for another one.
- With no email on any listed farm the first line is only the job's date. For a job with no fields it does not say "with acres still to spray".
- A farm told before that is on neither list but shares a name with one that is: "another Jones Farm". The log has no account numbers.
- An unsaved form is refused at the button too. A person who leaves the page while Send is under way gets the outcome with the job's number in it.

## Proof

Real schema in Docker, public functions, failing before and passing after; the fixture fixes the farms:

1. Every example and case; 100 planned, 100 sprayed, 5 reported left; 20 closed, then reopened; acres reported after a closure; a finished extra, an unfinished one, one planned later; acres 0 or missing; a field removed and added back. Two 50-acre entries on 100 planned: listed with the warning; one removed, still listed; both kept, not listed. An unlinked spot with and without another field, then linked to Jones.
2. Split versions with different payers yesterday, today and later, placed by the fixture; Central midnight, January 1, clock changes; a zero-zero row; an application-only share.
3. The expected passes then sprayed: the farms billing holds responsible for those passes, a $0 farm included. Ordinary with no split: both billing paths.
4. A try repeated, also across the migration and the undo, with a farm added, removed or replaced by another.
5. Admin; rep with Job Schedule, also with Fields & Maps off; rep with only Field Invoices; office; applicator; driver; inactive; signed out; direct calls to 1 and 3; the preview's exact keys.
6. The undo. Bills, stock and the after notice unchanged.

Screens: recipient, subject, body and log line together; the farm, the date or an email on file changed while the window is open and between the last look and the recording, also with the database part undone there: no email goes out; Smith's cut-off try, then Jones instead of Smith, finished on the same page; a farm told before that lost its email; two farms with one name, one on each list; new screens on the old database send nothing; widths 360, 820, 1440.

## Landing

After `20270506200000`, and after the after piece and its screens. **This migration and its own screens go in one step:** the migration, then the screens at once. It never goes live without them, and never into the practice app without them. An old screen keeps the key of a try that is refused for good and repeats it, does not say that a farm new on the list was left out of a repeated try, and writes its own date in the email. The migration runner applies it, so the undo finds its ledger row. Undo, also in one step: the screens first, then the undo file.

## Accepted

- The promise covers new windows. An older tab's try can miss a farm that qualifies only now. A changed address is left to the email service. After the recorded answer is compared, nothing is checked again.
- A try stopped then leaves its lines as "Failed" in the log.
- A split, owner or pick changed later can bill a farm that was not told.
- A planned field with no acres recorded stays on the list until the job is closed.
- An ordinary job with no saved split reads the same copy of Field Setup as ordinary billing; on a day the split changes it can lag some minutes after midnight.
- When a closure and a later review of the same pass meet, the count follows the field-work screen, with the same limit; the follow-up belongs to that screen.
- Linking an unlinked spot can first need its field on the job. The words are a warning only; follow-up.
- The undo brings back the old rule on purpose: a repeated try then gets its whole first answer.

## Follow-ups, not in this piece

- The email service checks the list again before each email, for both notices: Mason's separate yes.
- The after piece's check against two people sending at once.
- Linking an unlinked spot whose field is not on the job yet, in Field work review.
- The field-work screen's count when a closed field's pass is reviewed afterwards.
- Both notices: the screens send only from a successful answer, never from the details of a refusal.
- Saving a job can store another payer on it, which on an ordinary job also changes who this notice tells: its own piece, `docs/plans/2026-12-29-job-field-payer-CONTRACT.md` on `claude/field-job-payer`.

## Settled by Mason, 2026-12-29: "Yes, no on both"

1. **A farm only on the job's own split of a tank-stock job** (typed there, but not in Field Setup) is not told, and the window says so.
2. **A farm whose fields on the job are all finished** is not told.

## Challenge

**Round 1.** gpt-6.3-astra, 2026-12-29, read at `1ffb6ac8bf`: 22 findings (3 BLOCKER, 8 HIGH, 7 MED, 4 LOW), "build after fixes". It agreed with both recommended answers.

- **B1** 0 calculated acres left can hide work the crew reports: the field-work screen's own count.
- **B2** a crew-added field can need another visit: counted while acres are reported left.
- **B3** the email service does not check the list: follow-up; the promise is limited.
- **H1** a date-only save can store another payer: real; its own piece, see Follow-ups.
- **H2** a past or filled-in day: warned, not blocked; the owner prefers warnings.
- **H3** a job marked done: the window says so.
- **H4** an old try can miss a new farm: accepted for older tabs; a new window stops (round 2, H1).
- **H5** old screens write their own day: claim corrected.
- **H6** the shared sender could mix both notices: no longer used.
- **H7** recovery after a partly sent try: a changed try is retired and confirmed afresh (round 2, H2).
- **H8** a job with no fields: its customer, and the window says so; work on named fields comes first.
- **M1** $0 farms get no invoice: compared with who is responsible.
- **M2** two ordinary billing paths: both stated.
- **M3** zero shares: only a share above 0 counts.
- **M4** inactive farms: as today, never replaced.
- **M5** split dates: fixture taken.
- **M6** two people sending: as today; follow-up.
- **M7** the warning told staff to change billing: neutral wording.
- **L1** the email may not contain the date: no promise; calendar dates.
- **L2** the sent-before warning: told again and no longer listed are kept apart.
- **L3** same name on both lists: account number across both.
- **L4** when a try expires: no longer applies.

**Round 2.** gpt-6.3-astra, 2026-12-29, read at `861e6e67ed`: 6 findings (1 BLOCKER, 2 HIGH, 2 MED, 1 LOW), "the smaller design holds", "build after fixes". No further round is planned.

- **B1** a double entry makes a field look finished: it stays on the list, with a warning, not a refusal.
- **H1** the list or day changes between the last look and the recording: the recorded answer is compared before the first email.
- **H2** a retry that can never succeed: definite refusals retire the key.
- **M1** acres left on a spot with no field: named in the window, never counted as a farm or as finished.
- **M2** a changed address is not seen: the promise covers only whether there is an email.
- **L1** a farm without an email named as told again: only farms with an email are counted.

**Reviews of the built database part.** Permissions, migration drift and gpt-6.3-astra, 2026-12-29, read at `1ebb0e8f64`: 0 BLOCKER, 0 HIGH. The old-screen findings are settled by landing with the screens; four findings are accepted, see "Accepted"; the others are fixed in the migration, its undo, the proof, the smoke chain or the wording.

**Security and correctness review for the move onto `Dev`.** Claude Opus, 2027-01-01, read at `5f82114a03`: 0 BLOCKER, 0 HIGH, 0 MED and 4 LOW in this piece, all fixed: each step of a send has a time limit, so a request that hangs no longer holds the form; a job found changed by the page's own field work stops the rest; the real cause of a failed last check is reported; the page tests refuse another job's id.

**Luna (gpt-6-luna), 2027-01-01, read at `325c427c6a`:** 0 BLOCKER, 0 HIGH, 1 MED, 1 LOW. An email the service had already sent is now marked without a text, so the log never gives words the farm did not get. Changed wording cannot be sent under an old key: the saved text carries a mark of the wording, so the server refuses it. A farm renamed between two tries keeps its first name in that try, because one key stands for one text.

**Taken over from Sol's reviews of the notice after spraying, 2027-01-01:** the list is read again before each further email, and the rest waits when the farms or the date changed, or when the job can no longer be told (finished, cancelled or deleted); an email without a clear answer is tried again, not "recorded", and the message says so; the migration takes back a default grant on its three new functions.

**Sol, round 2, read at `239fae8600`: clean. 0 BLOCKER, 0 HIGH, 5 MED, 1 LOW.**

- **MED, fixed:** an email that went out is marked also when the list, the job or the settings cannot be read, and the invoice offers this when its notice list cannot be loaded.
- **MED, fixed:** "Send Proof" reads the notice list before the filed figures, so a correction in between is seen before the email.
- **MED, fixed:** a worker protection notice of several files marks the job printed only after the person says that all files arrived.
- **MED, refuted:** the tank job's own closing is not held while the notice is sent. The phone can close the job at any time too, so the send does not rest on the page being held: it looks at the job's status again before the recording and before each email, and stops.
- **LOW, refuted:** the window counts every farm on the list and then says that the last try is finished and that anyone it already emailed is not emailed again.

**Sol, round 3, read at `ec43e0a4d1`: clean. 0 BLOCKER, 0 HIGH, 4 MED, 3 LOW.** The pull request's bot review found the first one too.

- **MED, fixed:** an email that went out but could not be marked is marked at the next press of the button, also when the list or the date changed; the invoice no longer offers to record an email that is recorded; the notice list read after "Send Proof" has a time limit.
- **MED, accepted:** the question after several worker notice files can be answered after somebody deleted the job; its print mark is then saved, as for any print from a page that was already open. Nothing is billed or sent on it.
- **LOW, fixed:** two messages no longer say that nothing was sent after part of a try went out; this contract now says that the browser walk ran, and which change of status stops the rest. A scheduled job that starts does not: it takes this notice until it is finished.
