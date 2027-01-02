# Warn when a hand-made field invoice and a spray job bill the same work

Issue #4525. Read at `Dev` 092a251ac3. It adds a warning. It stops nothing, and changes no row, price, stock or who may do what.

## Outcome

A field application invoice typed by hand has no link to a job (`invoices.job_id` is empty), so the job stays in the unbilled list and Create Invoice can bill the work again. The existing "Possible Double-Bill" flag counts invoices by `job_id`, so it never sees this.

1. **Before a job is billed:** the job page, and the Create Invoice and Transfer to Invoice questions, name every live hand-made invoice that looks like the same work.
2. **While an invoice is typed by hand:** its page names every job that looks like the same work, and says if that job is already invoiced.

Staff can always go on. Nothing has to be ticked or typed.

## Facts

- `_save_field_app_invoice_impl_20260714` (latest body: `20270427160000`) inserts no `job_id`. Its fields are in `field_app_locations`, by `invoice_id`, or by `invoice_group_id` with `invoice_id` empty when several farms pay.
- `invoices_select` lets a sales rep read only invoices they made or are the salesman of. A read from the screen would stay silent about another rep's invoice, so the match is made in the database.
- `jobs_select` and `job_fields_select` let admins and reps read every job.
- A blend ticket's invoice has no `job_id` but names its ticket, and the database already refuses that double bill. It is left out.

## Decisions

- Warn, never block (Mason, 2026-12-23: "we are too restrictive").
- Per-acre field prices are retired (Mason, 2026-11-22; `20270224110000`), so issue #3698 cannot happen and is not part of this.

## What counts as the same work

- The invoice is a field application invoice with no job and no blend ticket. It has at least one line and is not deleted, voided or cancelled. Drafts count, and the warning gives the state.
- The job is in progress, completed or invoiced, not deleted, and not one where nothing was sprayed.
- They share at least one field: one the job planned, or one the crew added and recorded acres on, which a tank-stock job bills too. When several farms pay, an invoice counts only for a field its farm has a share of.
- The invoice's date is from 14 days before the work to 60 days after it, or 180 days after when they also share a product the job bills. The work runs from the job's planned day to the day it was finished (today while in progress), Central time.

Another pass on the same field can match too. The warning shows numbers and dates so a person can tell, and says "may".

## The database part (ships first, in its own pull request)

One migration: two read-only functions over one private rule. `SECURITY DEFINER`, `STABLE`, `search_path = public, pg_temp`. An active admin or sales rep with Job Schedule or Field Invoices; signed in only; no anon or service grant.

- `get_hand_made_bills_for_job(p_job_id uuid)`: each match's id, number, date and state. For those the caller may not open, one entry that says only that there is one.
- `get_jobs_like_hand_made_invoice(p_field_ids uuid[], p_product_ids uuid[], p_invoice_date date)`: each match's job id, number, date, state and `billed`. It takes what is typed, so it works before the first Save. `billed` means a live invoice of the job or of its blend ticket, not the job's status.

A rep may not read another rep's invoice, so the answer says only "an invoice you cannot open", as Split Billing already does. No amount, customer or line is returned to anyone. Such an invoice is matched by field and season, never by its date or products: otherwise moving the job's date until the warning goes away would show the date. The price is a vaguer warning, all season.

Undo: revert the screens, then drop the functions. Nothing stored depends on them.

## The screens (second pull request, after the database part is in Dev and its run is green)

- Job page: an amber note while the job is in progress, completed or invoiced, for ordinary and tank-stock jobs.
- Transfer to Invoice (job page) and Create Invoice (unbilled list, Bill next too): the note is added inside the question. The words already there stay.
- Hand-made invoice page: an amber note while the invoice can be edited and has no job and no blend ticket.
- While the check runs, the question says it is checking; the two page notes say so once it takes two seconds. A failed or unreadable answer says "Could not check whether this work is already billed." Neither reads as "nothing found", and billing still works.
- Each open of a question, and each change of fields, products or date, asks again. Only the newest answer is shown.
- The billing calls, their repeat keys and their own holds are not touched.

## Not covered

- Split Billing started from a job. Other work is open on that screen.
- Two hand-made invoices for the same work. No job is involved.
- An invoice made between the check and the click. The note is re-read when the question opens; the moment after it is accepted, because this only warns.
- A job on part of a grouped field and an invoice on the whole group: only the same field matches.
- A job sprayed more than 14 days before its planned day, or completed before the finish time was kept (2026-12): judged by the days the job does have.
- A tank-stock job's shared product is read from the recipe, not from what the tanks used. It only moves the 60 or 180 day limit.
- A Split Billing invoice saves its fields by name only. Two farms with a field of the same name in one split are both named; a name given to another field of the split since then can miss one.
- Create Invoice on a blend ticket's own page. The database refuses it only when the ticket's job already has its own live invoice. Other work is open on that page; on the private findings list.
- The draft invoice made by itself when a job is completed, if that setting is on (it is off). Nobody is asked anything there; the job page names the hand-made invoice right after.
- The Split Billing page with no job picked shows no note while typing. The job's own warning still finds that bill.

## Proof cases

Database, on a real migrated database as the real caller:

1. When a hand-made invoice bills a job's field, then the job names it and the invoice names the job; the job still bills, and `billed` follows the live bill.
2. When several farms pay for different fields, then a job names only the payers of its own field, and no deleted one. Split Billing with no job too.
3. When the invoice is voided, cancelled, deleted, empty, or came from a job or blend ticket, then it is not named. Every live state is.
4. When the field differs, or the date is a day outside the range, then it is not named. The first and last day are, with and without a shared product. A field the crew added counts; one removed in review or with no acres does not.
5. When the job is planned, cancelled, deleted or never sprayed, then it is not named. A job finished long after its planned day counts from both days.
6. When another rep made the invoice, then the rep learns only that there is one, not how many, unless they are its salesman. The row rules give the same answer. Changing the job's dates or products never changes what the rep is told.
7. When a driver, applicator, office login, deactivated user, rep with both pages off or signed-out caller asks, then it is refused.
8. When several fields and products are shared, then an invoice or job is named once. A job its blend ticket billed says so.
9. When there are 4,000 jobs and 4,000 invoices, then each answers in under 3 seconds.
10. When the undo runs, then only these functions are gone, and the migration applies again.

Screen, in a local browser:

11. When staff open Transfer to Invoice or Create Invoice on that job, then the question names the invoice and keeps its own words, and confirming still bills the job.
12. When staff pick that field on a new invoice, then the note names the job before the first Save, and Save still works.
13. When the check fails or is slow, then the page says so, and both still work.
14. When nothing matches, then no note shows.

## Open business decisions

None.

## Challenge

Astra (`gpt-6.3-astra`, high), 2027-01-02, cold: 63 points. Settled against the code:

- **Changed the plan:** a shared product is no longer needed, only a longer range (1 to 4, 8, 63); the work's own dates (12); never-sprayed jobs out (15); payers matched to their own fields (17 to 21); `billed` from live bills, blend tickets included (29 to 31, 34); no id for an invoice the caller may not open (37); page switches and exact permission cases (38, 41, 43, 45); the page's own eligibility (48); existing words kept (51); checking, newest answer only and unreadable answers (55 to 58); undo order (62).
- **Checked and already so:** tank-stock invoices store their job (25); the saved invoice date defaults to the Central day, and the page always sends one (59); the per-acre price is refused by the database, run locally (28).
- **Left as is, because this only warns:** a shared additive, another pass, partly sprayed jobs and other ranges (5, 11, 14, 16); older invoices with only field names, which cannot be matched by field (22). The tank-stock Billing panel sits on the job page that shows the note, so it gets no second one (46).
- **Corrected later:** the answer to point 36 was wrong. The double-bill flags never name a hand-made invoice, so another rep's invoice now gives no number, date or state. Found by the access review before the first commit.

Luna, 2027-01-02, round 1: one MED, refuted. Where a grouped bill cannot say which payer has the field (no shares, or a split whose field was renamed since), every invoice of the group is named. That is meant: this only warns, it says "may", and staff can open the invoice and then bill the job. Naming none would hide a real double bill.

Sol, 2027-01-02, round 1: one HIGH, two MED, two LOW. Fixed: the match for an invoice the rep may not open (HIGH), a job marked done but still in progress (MED), and a live check that could pass without checking anything (both LOW). Split Billing's field names (MED) are listed under Not covered.

Sol, 2027-01-02, round 2: one HIGH, one MED, five LOW, all fixed. Hidden invoices now give one entry together, so a rep cannot count them (HIGH). The list limit is 5,000, not 500, so a large invoice is still checked (MED). The LOWs tightened the proof and the live check. Live has no spray job yet, so there the live check says ACCESS ONLY rather than claiming that it compared anything.

Sol, 2027-01-02, round 3: one HIGH, one MED, three LOW. Fixed: fields the crew added while spraying are matched, as tank-stock billing reads them (HIGH); an old job with no season uses the season of its date (MED); the live check tests for a line and for the paying farm (two LOW). Left: the shared smoke runner prints PASS for an access-only run (LOW); the migration record says so.

Screens, Luna, 2027-01-02, round 1: one MED, fixed. The notes name every match, not three and a count.

Screens, security and page review (Opus), 2027-01-02: nine points. Fixed: a test that could not pass; the job page asks again whenever it loads the job again; the page notes say when a check is slow; a year half typed is not asked about; the pages' own wiring is tested. Listed under Not covered: a blend ticket's own page and the automatic draft. Left: a screen reader may not announce the answer that arrives in an open question (LOW), because the shared question box has no place for it. Refuted: a long list of matches is meant, since naming every one is the promise.
