# Owner lock: five gaps closed before field billing goes on

Status: local. Nothing is applied to staging or production. It adds to `2026-12-29-field-owner-locks-at-start-CONTRACT.md` and changes none of its rules, except where "Changed" says so. Farm names are invented. "Tank job": `jobs.stock_path = 'batch'`. "Ordinary job": stock is taken at completion. "Filled in": the job page put the payer there by itself (Field Setup's split, or the field's owner) and nobody changed it.

## What went wrong (each one reproduced on a throwaway database first)

| | Case | Before | With this |
|---|---|---|---|
| G1 | Field Setup's split changes from 70/30 to 50/50 today. Just after midnight the page still shows 70/30, and the job is saved and started | Billed 70/30 | 50/50 |
| G2 | Tank job billed to Jones before the owner lock went in; the field is sold to West; the bill is sent back and made again | West | Jones |
| G3 | The page of a started job is open while the update goes in; the field is sold meanwhile; the page is saved | The old owner is stored, without a word, next to a lock that names the other farm | The save is refused: reload first |
| G4 | One farm saved at 99.996% on a job with a second farm's field | 40 cents of $40,000 move to the other farm | Nothing moves |
| G5 | Ordinary job started before the owner lock, no split on the job or in Field Setup, completed | Create Invoice refuses, and the job page can't be changed any more | The office picks the farm that pays on the job page, then makes the invoice |

## Rules

1. **What the page only filled in, the save looks up again.** The page says for each payer row whether it filled it in (`filled_in`). On a planned or started job the save stores Field Setup's split of today for such a field, or the owner: on a started job the locked one. What a person picked or typed is stored as sent, as before.
   The whole field counts as touched once one of its customers, percents or main-payer ticks is changed, a payer is added with a percent, or one is taken off. "Use the field's split" is filled in: it asks for Field Setup.
2. **A page from before this change does not say that.** On a started job, for a field with nothing saved, it can store one farm only if that farm alone pays now; any other single farm is refused with "This job changed after you opened it", which that page already knows: it locks itself and offers a reload. Everything else it sends is stored as before.
3. **An ordinary job's split is a whole 100%.** One that is at most 0.01% off is made whole when it is saved and when the job starts: the main payer takes the rest, or the largest when the main one has no more than 0.01%. That is the rule the start already had for Field Setup's splits. A split that is further off stays as it is, and is refused as today. A split saved by hand on a tank job is not touched: its bill goes by each farm's part of the split's total, so no cents move, and the office's choice to bill that split counts only while its percents are the ones chosen.
4. **A tank job billed before the owner lock** gets its lock from the record kept with its bills (`field_job_billings.basis`, which never changes): for each field, the owner that the first bill with one names. That is the earliest record there is. It counts also where that bill went by the job's own split: the record names the owner beside it. A field whose bills all went by Field Setup names no owner and gets no lock; nothing is made up for it. A lock written before that bill stays. One written after it, mostly on the day the owner lock went in, now names the farm of that bill.
5. **An ordinary job that is completed with no payer for a field anywhere:** the app does not know who pays and does not guess. It says so on the job page, and the office picks one active farm, which is stored at 100%. While the job is completed and not invoiced the pick can be changed there, also after its invoice was sent back to the job, and also when Field Setup got a split since. That holds only as long as the farm saved is the one picked. Who picked, which farm and when goes to the activity feed, in a line that only this function can write. On a job that is opened again, a save or the start takes an older pick away: who pays is then settled there. A changed pick that is not saved yet holds Transfer to Invoice on the page.

## Changed

- The locks: an owner and its time are still written once. The one exception is rule 4, once, at the apply. Rule 5's picks are in a private table of their own, `job_payer_picks`: a pick says who pays, not who owned the field.
- `20270508180000` changed no split when it was applied. This one makes splits that are at most 0.01% off whole, on ordinary jobs without a live invoice that are not cancelled or deleted.
- The activity feed's insert rule reserves one more kind of line, the payer picked.

## Who may do it, and every other way in

- Rule 5 is a new function, `pick_completed_job_payer(job, field, farm, key)`: an active admin, or a sales rep with the Jobs page. Any rep may change any job, with the page's question first, as everywhere on that page (Mason, 2026-12-25). Crew, the office role and nobody signed in may not. It takes the job's lock first, then checks the role, the page and the job again.
- It refuses a job that is not completed, a tank job, an invoiced or deleted job, a field that is not on the job, a field that Field Setup has a split for today, a field with a split somebody saved otherwise, a farm that is not active, and another farm while a program of the farm that pays now is linked to the field (that link comes off first). It holds the field like Create Invoice does, so a split being saved in Field Setup is waited for and seen. The farm is the only thing the page decides.
- `job_field_shares` is written by `save_job`, by the start and now by this function. No API role has a grant to write the table. `save_job` already takes a completed ordinary job from the office; no screen offers that, and this does not change it.
- Two people at once: Create Invoice and the pick both take the job's lock, so the pick is either in the invoice or refused. Two picks: the later one stays, and both are in the feed. A repeated press with the same key gives the first answer and writes nothing.

## Rollout and undo

Page and database go in together. In the minutes between, either one without the other behaves as before this change: the cases of the table can still happen, nothing new can. Undo: the page, then `scripts/smoke/owner-lock-gaps-reverse.sql`. It puts the functions and the feed's rule back and drops `job_payer_picks`. What was stored stays: splits made whole, locks taken from a bill (the apply prints the owner each one had), farms that were picked and their lines in the activity feed.

## Left as they are

- A split between two farms saved on a planned job stays when Field Setup changes later; the page says so and offers the new one.
- Between midnight and the nightly refresh the page can show yesterday's split; the save now stores today's, and the page shows that after it.
- Jobs under way when the owner lock went in are locked to the owner of that day, for nobody recorded the one at their start. On a started ordinary job with nothing saved the page now says: if another farm owned the field then, pick that farm.
- In those minutes "Field Setup now says 70/30" can show next to the 50/50 just saved. Pressing its button and saving stores 50/50 again.
- A page opened before the release and saved after it on the first minutes of a new split's first day can still store yesterday's split between two farms: it can't be told from one typed by hand.
- A started job with nothing saved takes Field Setup's split of the day it is saved, and a completed one the split of the day it is invoiced, as before.
- An invoiced job with a split of 99.996% is not touched. Sent back and billed again it bills what it billed the first time.
- `save_job` still takes a completed ordinary job with another split from the office. No screen sends that.
- A program linked to a farm that Field Setup's new split leaves out: a save in those same minutes is refused whole until the link is taken off, as for any farm taken off a job.
- A field whose only payer is taken off is saved with none, as before. On a planned or started job that has always meant the default: Field Setup's split, or the owner. There is no "nobody pays".
- Retyping the same percent counts as touched. Choosing the farm that is shown already does not.
- The pick is also asked for a field with no acres sprayed, which the invoice leaves out.
- Not part of this, still on Mason's private list: the proof of a tank job with a pass from before a split change; the notice window of a tank job whose payer changes before its day; the chemical report of a tank job sprayed after a split change, which goes by the split saved at the start.

## Proof cases

On a throwaway database with the real schema, `scripts/smoke/prove-owner-lock-gaps-real-schema.mjs`. Each of G1 to G5 is run once without this migration, where it must fail as in the table, and once with it. Expected farms and cents come from the rules above.

- **G1** also for a page opened the day before, for a field whose split ends in one farm, for a job started from the page, and for a tank job. A split typed by hand that happens to be yesterday's stays.
- **G2** also when the first bill was sent back before this migration, or before the owner lock itself, and when it went by the job's own split; a field that the bill took from Field Setup gets no lock; the earlier bill is unchanged; both notices and the proof name Jones.
- **G3** also: the same page saves when the farm did not change; a page of today that picks another farm by hand is stored.
- **G4** also for two farms at 70 and 29.996, for a job that was there already, and for one farm at 99.996% at the start. A split that is 5% off stays. A tank job whose own split was chosen for its bill gives the same bill before and after.
- **G5:** two fields, one picked at a time; each pick one line in the feed, a repeat and a refusal none; the picked farm pays its own price; refused before, billed after to the farm picked; picked again before the invoice; refused once invoiced, for a tank job, a started job, a field not on the job, a field with a saved split and one with a split in Field Setup; refused for an inactive farm and while a program is linked; an older pick ends at a start; nobody can write its feed line directly; refused for crew, a rep without the Jobs page and nobody signed in; the same key twice writes once; a pick beside Create Invoice, in both orders.
- **Every answer before and after the apply** is the same for all other jobs. The apply refuses a changed function it builds on, and applies once. The undo puts everything back, and it applies again.
- The owner lock, farm price and spray rate proofs pass.
- On the page: what is sent for a payer that was filled in, picked, typed, or left after another was taken off; the line on a started job; the pick, a changed one that is not saved, its refusal, and no answer.

## Review of the built change

Three reviewers, 2027-01-01 (database rules, schema drift, page): one HIGH and eleven MED, some of them the same. All fixed above: the tank job's own split (rule 3), a lock written after the first bill (rule 4), the reserved feed line, the inactive farm, and on the page the unsaved pick, the two lines that contradicted each other, a lost answer, and a page that was left meanwhile. Of the LOW ones the cheap ones are fixed and the others are under "Left as they are".

## Challenge

gpt-6.3-astra at high, 2027-01-01, on the first version: 49 findings (19 about evidence that the proof has to give, 5 suggestions).

- **Changed for it:** the picks have a table of their own, and a pick can be changed only while it is the farm saved (34, 36, 49); the pick holds the field, so a Field Setup save under way is seen (38); which bill rule 4 takes, and that a field without that record gets no lock (13, 14, 15); what counts as touched, main payer included (3, 5, 6); what sending an invoice back does, and a Field Setup split that comes after a pick (33, 37); what undo keeps, and what one half of the release does without the other (2, 42, 43).
- **Added to the proof:** 10, 11, 16, 24, 26, 40, 41.
- **Written down under "Left as they are":** 1, 8, 9, 17, 25, 28, 32.
- **Not so, from the code:** one farm saved on a planned job decides nothing, so a row without the mark does no harm (4); a 99.99% row can't be saved, and one that is there is made whole when this goes in (21, 22); who takes the rest is one fixed order: main payer, then the largest, then the lowest id (23); the old page knows the refusal (20); the refusal looks at who pays, not at the job's version (19).
