# Page off means off: the saves behind five job items

Status: built on `claude/field-page-off-locks`, for Dev; not applied or deployed anywhere else. Mason's rule (2026-12-26): when an admin switches a page off for a person, that person cannot do that page's work, also not through the database. He named lot numbers (Record Book), job tags, loader worksheets, job attachments and customer notices.

## Today

The app already hides a switched-off page and sends the person to their home screen. This change makes the database apply the same switch when these five things are saved. Newer saves (dispatch, field loads, field billing) already work this way.

## Behavior

"Page on" means: the page is not in the person's own Page Access off list. It is an extra condition. Every role, assignment and ownership rule of today still applies, and nobody gains an action.

| Save | Page | Who may do it today, unchanged |
|---|---|---|
| 1. Lot numbers on a spray record | Record Book | admin, sales rep |
| 2. Job tags: create, rename, recolor, delete; add to or remove from a job | Job Schedule | admin, sales rep |
| 3. Saved loader worksheets: add, change, select, mark loads, delete | Job Schedule | admin, sales rep |
| 4. Job attachments: upload, delete | Job Schedule | admin and sales rep: any file. The applicator assigned to the job: upload, and delete their own files |
| 5. Notice before spraying: record, mark as sent, email | Job Schedule | admin, sales rep |
| 6. Notice after spraying: record, mark as sent, email | Job Schedule **or** Field Invoices | admin, sales rep |

- **Active admins** keep all they have, whatever their list says. An inactive account is refused, admin or not, as today.
- The office and driver roles do none of these six today, and still do not. Applicators can open the Record Book but not save lots; that stays.
- An empty list, or one with only unrelated pages, switches nothing off here. The database does not store a missing list; the check would read one as empty.
- The Season Reports page shares the Job Schedule switch, so the database counts its name (`field-season-reports`) as Job Schedule too. The app reads that older name as Job Schedule as well. A test fails if the app gives one of these three pages another name the database does not know.
- A refused request changes nothing itself. Four saves are more than one request; see "Half-done changes". A retry by someone whose page has since been switched off is refused too, also when the first try was saved. A page switched off while a notice or lot save is running waits for that save.
- A person refused with a screen still open sees "You do not have access to this page. Ask an administrator if you need access". A refused delete is never shown as done.

**The older worksheet on the job itself** (tank capacity, carrier rate and instructions, shown when a job has no saved worksheet) is part of the job. The instructions are saved with the job (`save_job`), the capacity and rate through `edit_jobs`. Both already refuse a sales rep whose Job Schedule is off, so nothing was added for them.

**Decided (Mason, 2026-12-29).** A sales rep with Job Schedule off and Field Invoices on may still send the after-spraying proof from the field invoice. Yes: nobody loses anything they use today.

**Decided (Mason, 2026-12-29).** Filing a spray record from a blend ticket keeps filing that ticket's own lot numbers with it, also when the person's Record Book page is off. It follows the Blend Tickets page. This is how it is built.

**The same for a job correction.** Finishing a correction that changes a filed spray record clears that record's typed lots, with a copy in the record's history, as it does today. It is part of the correction, so it follows Job Schedule and not the Record Book.

## Half-done changes

The screens send some saves as more than one request, and the database can only judge each request by itself. With the page off from the start, every request is refused and nothing changes. If an admin switches the page off in the moment between two requests, the first stays done and the second is refused. That is exactly what happens today when the connection drops at that moment; the lock adds a second, rare way to get there.

| Save | What is left | What the person sees |
|---|---|---|
| Selecting a worksheet | No worksheet is selected, and printing uses the job's own numbers | The page message, and the list read again |
| Uploading an attachment | The file is stored but on no list. The clean-up is refused too | Which file failed, and the page message |
| Deleting an attachment | The row is still listed but its file is gone | The page message |
| The bulk tag window | The tags already added or removed stay so | The page message, not which tags were saved |
| Sending a notice | The notice is recorded; if its email went out, it stays marked as failed | The page message |

Accepted, because closing it means making each of these one save in the database, which is a separate later item. The proof states each of these end states instead of only checking for a refusal. Two smaller limits of the same kind, also accepted:

- The email function asks about the page once, just before it prepares a job notice. A page switched off in the moments after that does not stop that one email.
- File storage can issue an upload link that works by itself until it expires. One issued while the page was on is not withdrawn when the page goes off. The app issues none for job attachments.

## Not changed

- Who can see or read anything, including opening attachments.
- Every other file bucket (delivery photos, receiving photos, note attachments, documents, blend ticket images, signatures, supplier evidence, customer documents).
- Every other email, the field-work saves (they have their own checks), money, stock, and records already saved.
- Which growers get the notice after spraying (`20270504130000`).

## Database part

`20270505160000_page_off_locks_job_extras.sql`.

- **Two small functions** read the caller's own active profile: `my_page_is_on(pages)` answers yes or no, `require_my_page(pages)` refuses with the existing page message. They say nothing about roles. The older `_require_page_access` answers for sales reps only, which would have stopped the assigned applicator, so it is left alone. That also keeps the dispatch change's undo working.
- **Tags, tags on jobs, worksheets, attachment rows and files:** one extra restrictive rule for each of add, change and delete, fifteen in all. The older rules are not rewritten. Nobody can change a tag link, an attachment row or an attachment file in place today; those three "change" rules only make sure the page still counts if a later rule allows it. The page is read once per statement, not per row. On the four tables the rule refuses out loud, so a delete is never quietly ignored. File storage is shared by every bucket, so there the rule only answers yes or no, and only for the job attachments bucket.
- **Lot save and the three notice functions:** written out again whole, each with the page check after its own sign-in and role checks and before a saved answer is looked up. Marking a notice sent makes those checks before it looks the notice up, so a person without the role gets the same answer whichever notice they name. A wrapper was considered and dropped: it would have run the page check before each function's own role checks, added four more functions, and still needed the same version checks. Arguments, defaults, answers, owner, grants and settings are the same, and the proof compares them.
- A preflight stops the migration if a function it replaces, or the grower choice it relies on, is not the reviewed version.

## Email part

`send-email` asks `my_page_is_on` as the signed-in sender, for the two job notice emails only. No answer means no email, and the reply says nothing was sent.

## Order

1. **Needs first:** `20270504130000` and `20270505070000` (which has its own earlier files).
2. **Go live:** the migration, then `send-email`, each on Mason's yes. The other way round, job notice emails stop until the migration is in. Between the two steps, recording a notice and marking it sent already follow the page, and both screens record a notice before they email it.
3. **Finished** when both are live and a rep with the page off has been seen to be refused, and one with it on to send.
4. **Undo, newest first:** put the earlier `send-email` back, then `scripts/smoke/field-page-locks-reverse.sql`, then `field-rig-carry-in-reverse.sql`, `field-before-stock-switch-reverse.sql` and so on. The undo checks the functions' versions both ways, compares the full text of each page rule before it drops it, and touches no saved row.

## Screens

Small message changes only: the worksheet panel, attachments, and both notice screens now show the page message when that is the reason. The tag screens and the lot editor already did.

With the page off, both requests of selecting a worksheet are refused, and so are both requests of uploading and of deleting an attachment. A page switched off between the two is described under "Half-done changes". The upload control always comes back, also when the app cannot find out why a file was refused: it asks for at most five seconds, then shows its own message.

## Proof

- `scripts/smoke/prove-field-page-locks-real-schema.mjs` (Docker, network off, real schema): every case before the migration, after it and after its undo, then applied again; every kind of write; the four on/off pairs; retries; inactive accounts; page lists; what is left when the page goes off between two requests; adding, changing, deleting and reading in every other bucket, by each role, with nobody signed in and with the service key; the undo and its refusals; the undo chain down to `20270505070000`.
- **What that proof cannot show:** the `customer-documents` bucket under its production rules: the shared harness skips `20260914100700`, so that bucket is compared under its older rules.
- Deno tests for `send-email`: each on/off pair, no answer from the check, and every other email a rep may send never asks.
- Screen tests: worksheets, attachments, tags, lots, both notice screens.

## Left out (recommended follow-ups)

- **One save each** for selecting a worksheet, bulk tags, and uploading or deleting an attachment, so neither a dropped connection nor a page switched off halfway leaves a half-done change.
- **A notice that went out but is shown as failed.** Both notice screens count "sent, but could not be marked as sent" as a failed email, so somebody may send it again. Older behavior; a page switched off between the email and the marking is a new, rare way to get there.
- The bulk tag window can overstate how many jobs changed, and can report a failure when a colleague added the same tag at the same moment. Older behavior.
- **Reads** of jobs, job products, grower shares and spray records. Many other screens read these rows, so a person with only Job Schedule off would get empty or wrong screens there. It needs its own plan.
- Other Job Schedule saves outside the five items (for example starting and completing a job, as-applied entries, batches and ground crews). Trace and lock them as a second change before the first regular rep.
