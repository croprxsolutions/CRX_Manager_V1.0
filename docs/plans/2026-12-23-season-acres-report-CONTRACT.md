# Behavior contract: Season acres report counts in the database

Issue #3231. Mason, 2026-12-23: hold the season acres screen until the database function does the counting itself; he has
now given the go to build that. Code read at `ce72c03250` (branch of PR #4513).

## Outcome

`get_field_season_acres_report` returns the finished answer: the acres that count, the acres held out and why, and the
acres only a blend ticket shows. The Season Reports page shows that answer and corrects nothing. Read only: no table,
column, trigger, price or record changes.

**Smallest change.** One migration re-creates two existing functions with the same names, arguments, owner and grants
(`get_field_season_acres_report`, `get_field_blend_report`). No new function, no overload. Both return `jsonb`, so new
keys need no new signature.

**Who may see it: the same people.** An active admin, or an active sales rep whose Job Schedule page is on
(`_field_report_office_caller`). Office, driver, applicator, an inactive profile and a signed-out visitor are refused.
Blend ticket lines come from filed spray records (`application_records`), which these same people can already read; they
show the record number, not the ticket. One thing is new: a rep whose Fields & Maps page is off now sees who paid for a field the crew
added, by its split on the spray day. Accepted: that rep already reads today's splits, and hiding it would give two people
different totals for the same report.

**Callers checked.** `src/`: the Season Reports page only (blend report today, season acres again with this change). No
Edge Function, no other database function, no scheduled job calls either one.

## Facts

- Crew entries: `job_applied_records` + `job_applied_record_fields`. Tank-stock (`batch`) jobs close through
  `close_field_job`, which refuses an undecided possible repeat. Older (`at_completion`) jobs finish through
  `complete_job` with no such check, and their entries carry no office decision.
- `complete_job` writes one `application_records` row with no crew entry (`job_applied_record_id` is null) and one
  `application_record_fields` row per planned field. Create Invoice bills those acres.
- A closed tank-stock job can be reopened for a correction (`field_job_corrections.closed_at` is null while it is open);
  its status does not change.
- A crew-added field has `extra_field = true`. Its own split is the Field Setup split version in force on the spray day
  (`_field_split_in_force_20270303`). A field with no split has no version. The split imported when split history began
  (2026-11-28) is saved as starting in 1900 with `history_known = false` (`20270305190000:913`).
- A blend ticket filed as a spray record is an `application_records` row with `source_type = 'blend_ticket'`.

## Decisions already made (Mason, 2026-12-23, issue #3231)

Count each pass once; only settled work in the totals; Complete Job acres count field by field and never twice; a
crew-added field follows its own split, and when that cannot be known it reads "Crew-added field: check who pays" and is
in no grower's total; rows, totals and anything not counted come from one moment; split shares add up to the whole pass.

## The rules

**Season and service.** As today: a job's season is its saved season, else the season of its date. Deleted and cancelled
jobs are left out. Passes the office removed are left out. A blend ticket on a live job is in the job's season and under
the job's service, beside the acres it may repeat; the Record Book files it under the ticket's own date.

**1. What counts (`rows`).** Only jobs that are `completed` or `invoiced` with no open correction.
- **Crew entry:** every pass on such a job, unless rule 2 holds it out.
- **Complete Job:** for each field on the Complete Job record, the acres above what counted crew entries already show for
  that field on that job. No crew entry: all of it. Crew entries for as much: none. So crew plus Complete Job is the acres the
  field was finished with.
- **The office's acres win (Mason, 2026-12-31).** When the record kept the sprayed acres (`sprayed_revision`) and a field on it
  has fewer acres than its counted crew entries, also 0, the filed acres count and those entries are held as
  `office_filed_less`. Crew logs 40, the office files 30: 30 count, like the spray record, stock and bill. A field that is not on
  the record keeps its crew acres. A record from before sprayed acres were kept is billed from the plan, so there the crew's
  acres count. The page says "finished with", not "the office": an applicator can finish a job too, and a field nobody typed
  acres for is filed with its planned acres.
- **What that means for a second real pass.** Complete Job refuses more acres than the field's size, so a job finished that way
  counts one coverage of a field, like its bill, and lists the crew's entries. A second full spraying needs a job of its own.
- A job has one Complete Job record: its status only moves forward (`20260620150000:37`), Complete Job needs `in_progress`
  (`20270429140000:963`), and only the database functions write these records (`20260714230100:90`). Create Invoice's
  refusal of two of them guards hand edits.
- Every Complete Job record names its fields' acres. The older kind that did not was cleared from live on 2026-11-24
  (`20270301100000:120`). The exception is a job with no fields: its one total is the whole job's, so every counted
  crew entry on the job is part of it and only the rest counts, with no field.
- A pass with a note but no field and no acres stays listed at 0 acres, as today.

**2. What is held out (`held`), listed with its acres and a reason, in no total.**

| Reason | When |
|---|---|
| `job_open` | The job is scheduled or in progress, Job done or not: the office has not closed it. |
| `being_corrected` | A correction is open on the closed job: all of that job's passes wait. |
| `possible_repeat` | Finished job; the pass has no office decision and another live pass has the same job, field and day. The same rule the close check uses, so entries that name no field are not repeats of each other. A kept pass counts; the undecided one waits. It asks the acres as saved, before rounding, as that check does. |
| `no_field` | Finished job; the entry names no field, and the job has Complete Job acres, so these may be the same ones. |
| `office_filed_less` | Finished job; its record has fewer acres for the field than the crew's counted entries. The record's acres are in the totals. |

**When the record does not prove the field, service or coverage, the report does not guess.** The acres are listed as not
counted, with the plain reason, and never dropped. So a held pass says a fact, not a verdict: `completed_acres_in_totals` is
the Complete Job acres in `rows` for its field (for the whole job when either names no field). When there are some, the page
lists the pass under "Beside Complete Job acres" and says the acres may already be in the totals; otherwise it is waiting. An
`office_filed_less` pass has its own list, "Finished with fewer acres": it is neither waiting nor counted.
Each held pass is a line of its own with its Record Book number when it is filed, its field and its acres, and says when it may repeat another one, on screen, in print
and in the CSV.

The office cannot keep or remove a pass on a finished older job (`review_field_work_pass` is for tank-stock jobs, and the
job page locks its entries), so such a repeat stays listed. **Open for Mason**, below.

**3. Whose total.**
- **A field on the job:** the job's saved split, else Field Setup's split, as Create Invoice reads them. No split: the job's
  customer. That last step is this report's rule only: Create Invoice stops until a split is set (`20270420150100:1075`).
- **A field the crew added:** that field's own split on the spray day (application shares), whatever the job's split is.
  No split on that day, or only an imported one on or before the day it was imported (it proves nothing for that day, the
  rule the batch spray report uses, `batchReportPayers.ts`): grower "Crew-added field: check who pays", no grower id, in no grower's total. It still counts
  for the service.
- **Another field no longer on the job:** the same rule, reading "Field not on the job: check who pays".
- **Acres with no field:** a job with no fields is its customer's, as billed. Otherwise the job's one payer when every field on the job has the same single payer; otherwise "No field
  recorded: check who pays".

**4. Exact shares.** Shares are whole millionths of an acre by largest remainder: round each share down, then give the
leftover millionths to the largest fractions, the job's main payer first on a tie, then by customer id (Field Setup's dated split names no main payer). They always add up to the pass exactly. A
sole payer's line keeps all the acres. Saved acres are read to a millionth everywhere. 100 acres in thirds is 33.333334 + 33.333333 + 33.333333.

**5. One reading, one set of totals.** One SQL statement builds everything, so rows, held passes, blend lines and totals
are one snapshot. The database returns every counted total and the page prints those, never a sum of its own:
- `acres`, `totals_by_grower` and `payer_not_known` for the whole report, and the same three inside each entry of
  `totals_by_service`. In each, acres = growers + payer not known.
- `totals_by_service` has one entry per service **and** outside company saved on the job, so two companies that flew under
  one service are never added together.
- Acres nobody is known to pay for are only in `payer_not_known` and the service and report totals. The page shows them in
  a box of their own, "Check who pays"; the CSV line says "In no grower total".
- Waiting acres have no database total to disagree with: the page adds the lines it lists, which are whole millionths.

**6. Blend tickets (`blend_only`).** A filed ticket's acres are listed on their own, in no total, unless its live job shows
acres for that same field. **Open for Mason**, below. `reason` says what is known:
- `may_be_job_acres`: its job has acres in the totals, and they or the ticket name no field, so they may be the same acres.
- `ticket_only`: everything else. They are in no total in any form.

"Shows" means a live crew entry, waiting, counted or listed as `office_filed_less`, or a Complete Job line. A pass the office removed in a correction shows
nothing, although its filed record stays until the correction is finished.

A ticket whose fields are all at 0 shows its own total with no field, because nothing says which field it is for. A ticket
on a live job has the job's service and company, even when the job picked none. A cancelled or deleted job is no job here:
the filed record still stands, with the company of the ticket's own service. Per-field acres are used as filed; a ticket
total that differs from them is not shown.

**7. Blend report.**
- `Gal` and `gal` are one line, shown as the product's own stock unit when it matches, else in small letters.
- A confirmed load whose only products were all corrected to zero stays, with each at 0. In any other load a zero line
  stays off, as today. A load holding only carried-in product stays off (it counts where it was mixed), also when
  a new product on it was corrected to 0. Gallons carried from tanks that held no product are water, so that load stays at 0.
- A product, and a vendor, shows its current name on every line, so a rename never shows two names.
- A load shared by jobs in two seasons still shows in both; the page already says so.

## Left as they are

- Product amounts are the spray record's (`_field_work_pass_products`), not the job page's tank amounts; the page says so.
  Follow-up: issue 3231.
- Acres per individual sprayer: not returned, and the page says totals are by service.
- Changing the service on an open job moves its acres; those acres are now held out until the job closes.
- A field with no saved split on the job follows Field Setup's split of today, as Create Invoice does.
- On field-work jobs the bill will follow its own payer rules, which can differ from this report: Field Setup's split on the spray
  day for a planned field, and the grower a crew-added field was added under. Those jobs cannot be invoiced yet. The billing
  piece settles it.
- A crew entry keeps the day the crew logged; a Complete Job line has the day the office filed. The page says so.

## Delivery

Database first: the page needs the new answer, and fails with a plain "could not be loaded" against the old one, never a
wrong total. The app live today calls only the blend report, whose shape does not change. Rollback: a reviewed forward
migration re-creating both functions from `20270423140000` and `20270419180000`; no data to undo. In a practice database, `scripts/smoke/field-season-acres-reverse.sql`.

Page: the held branch's screen (`790a9f2376`) on the current page, using this answer. `src/lib/fieldSeasonAcresChecks.ts`
does not come back.

## Proof cases (`scripts/smoke/prove-field-season-acres-report-real-schema.mjs`, real schema, expected acres worked by hand)

1. When two undecided passes share a job, field and day, then neither is in a total and both are listed as possible repeats,
   even when one is 0.0000004 acres.
2. When the office kept one of them, then the kept one counts and the other waits.
3. When the older job behind them has Complete Job acres on that field, then those acres count once and the held passes say so.
4. When a job is still open, or a correction is open, then its acres are held with that reason; finishing it moves them in.
   When a pass is removed in an open correction, then the filed ticket for that field is listed.
5. When Complete Job has a field with no crew entry, then its acres count; partly logged, only the rest; fully logged, none.
   Finished with fewer than the crew logged, also 0 or over several days: the filed acres count and the entries are listed. A
   difference under a millionth of an acre is none. A listed pass shows its Record Book number.
6. When an entry names no field and Complete Job counts the job, then it is held and nothing doubles. When counted crew
   entries already used up the Complete Job acres, then none are offered beside a held pass. When another field has repeats,
   then what is said of an entry with no field does not change.
   When a job with no fields has one total of 33 and the crew named a field for 14, then 33 count, not 47.
7. When the crew added a field with its own split, then its payers get their shares; with no split, no grower does.
   When its split was imported on the spray day, then no grower does; from the next day its payers do.
8. When three growers split 100 acres, then their shares are exact and add up to 100.
9. When a filed blend ticket is the only record of a field, then it is listed outside the totals; when the job has acres for
   that field, not. When counted job acres or the ticket name no field, then it is listed as "may be the job's acres"; when
   the job's acres only wait, not. When its live
   job picked no service, then it has none.
10. When totals are added up, then by service = every counted line, and by grower + check-who-pays = the same number. When one service was
    flown by two outside companies, then each has its own total and growers. When nobody is known to pay for a crew-added
    field, then its acres are in the report total and `payer_not_known`, in no grower's. Adding up the lines gives every total.
11. When admin and sales rep call it, then both get it; office, driver, applicator, a rep with Jobs off, an inactive
    admin and a signed-out visitor are refused. No key names a cost or price.
12. Blend: two spellings of a unit are one line; a zeroed-only load stays at 0, also with water carried in; a renamed product and vendor show one name.

Each case must fail on the current functions, except the ones that guard what already works. Then the page itself in the
local app: totals, held list, blend list, print and CSV.

## Open business decisions

1. **Do acres filed only from a blend ticket count?** Built as: listed on their own, not in the totals. (a) Keep that: no
   total can be too high, but someone adds them by hand. (b) Count them: fuller totals, but a ticket says what was mixed
   for the field, not that a crew sprayed it, and its field split is not saved on the ticket. **Recommendation: (a)**
   until field billing runs in CRX, then look at how many there are.
2. **Acres per individual sprayer.** Not built. Passes name the person and the rig, but Complete Job acres often name
   only one person for a whole job. **Recommendation:** decide together with how sprayers are paid.
3. **Two entries for one field and day on an older job that is already finished.** Nobody can mark them kept or removed.
   Built as: they wait on the list, and Complete Job acres count instead where the job has them. (a) Keep that. (b) Let
   the office keep or remove a pass on a finished older job; that changes a spray record, so it needs its own plan.
   **Recommendation: (a)**, because new tank-stock jobs cannot close with one undecided.

## Challenge

**Codex Luna, round 1 (2026-12-24, head `18b832eb76`): no BLOCKER or HIGH, 2 MED. Both were right; both fixed.**

1. *Acres with no known payer were grouped into "Acres by grower", and the CSV called them "Grower total".* Fixed as rule 5
   says: their own box and CSV line, in no grower's total, and still in the report total.
2. *`totals_by_service` merged two outside companies under one service, while the page added up its own totals.* Fixed: one
   entry per service and company, and the page now prints the database's totals. The same check on the other lists found
   that a blend ticket with no job left out its service's outside company; fixed too. Growers were already kept apart by id.

**Codex Luna, round 2 (2026-12-24, head `67c3492776`): 1 LOW, fixed.** With only waiting acres, the screen left out the zero
total that print and the CSV had. All three now show the report total.

**Codex Sol, round 1 (2026-12-24, head `67c3492776`, advisory): no BLOCKER or HIGH, 6 MED, 5 LOW.** Nine fixed, two refuted.

- *1, 3, 5, coverage, field and service inferred:* fixed by the one rule above; the coverage calculation is gone.
- *2, two sprayed completion records:* cannot occur; the lines are in rule 1. Nothing was built for it.
- *4, an old completion with one total hides a ticket:* that record cannot exist any more; the line is in rule 1. The special
  handling of such records was removed, and a ticket is now hidden only by acres on its own field.
- *6, a load holding only carried-in product shown at zero:* fixed; it stays off.
- *7, 8, CSV and print:* fixed. Each CSV line has its record number, exact acres and repeat mark; screen and print list
  each pass that may be a repeat.
- *9, 10, 11:* fixed. The blend retry test fails only the blend read, the smoke reads keys and not note text, and the print
  copy has ids of its own.

**Codex Sol, round 2 (2026-12-24, head `ea887fde4d`, advisory): no BLOCKER or HIGH, 9 MED, 9 LOW, 2 older.**

- *1, a pass removed in a correction hid a filed ticket:* fixed. The ticket check now reads the same lists the report shows.
- *2, a load at zero with only water carried in disappeared:* fixed. The tanks behind it are read for product.
- *3 and older MED, one customer name of only spaces stopped both reports:* fixed; it reads "Customer name missing".
- *4, 17, the proof could reuse another container or an old build:* fixed. It reuses only a template with this checkout's
  fingerprint and otherwise touches nothing.
- *5, an imported split read as known history:* fixed, as rule 3 says.
- *6, a ticket "may already be counted" when its job counts nothing:* fixed.
- *7, a ticket linked to a job in another season follows the job:* kept on purpose; the rule is now written down.
- *8, speed:* fixed and measured. An invented season of 3,000 jobs, 12,000 fields,
  4,200 Complete Job lines and 1,000 tickets took 13.9 seconds, over the live limit of 8, and now takes 3.2 with the same
  totals. The scan Sol named was a small part; the season filter hid from PostgreSQL how many rows to expect.
- *9, a repeat lost to rounding:* fixed.
- *10, the cost review key:* the release does it, not a feature PR (`.claude/commands/ship.md:102`).
- *11, 12, 15, 16, 18:* fixed. One line per held pass, a picked service with nothing this season says so, record numbers in
  the CSV, the read time on a waiting-only screen, and "Ticket for" when there is no job.
- *13, "Billed by CRX":* the job page uses the same words for the same setting (`JobDetailOfficeAdditions.tsx:109`), so they
  stay, with a note that it does not say an invoice was made.
- *14, no split and Create Invoice:* the words in rule 3 were wrong and are corrected. The rule did not change.
- *Older LOW, the smoke with batch stock on:* left out. Its fixture would have to go through the field work functions.

**Codex Sol on the fix commit (2026-12-24, `00ef5d073c`, advisory): no BLOCKER or HIGH, 4 MED, 2 LOW.** The SQL did not change.

- *1, the carry trace stops after 100 loads:* refuted. It is the limit the dose itself uses (`_field_load_carried_mix`,
  `20270417120000:1860`), and a job cannot close past it (`FIELD_JOB_CLOSE_HISTORY_TOO_LONG`, `20270502010000:789`).
- *2, carried gallons with no source load:* refuted. `confirm_field_load` is the only writer and takes both from one source
  row (`20270413210000:1509`). Nothing updates either column, no login can write the table (`:582`), and a source load
  cannot be deleted (`ON DELETE RESTRICT`). Only the proof's own early fixture had that shape.
- *3, two proof runs in one container:* the proof says one run at a time.
- *4, blank ids passed the page's check:* fixed. Only typed names may be blank.
- *5, the import day at the Chicago date edge:* pinned with an import at 01:00 UTC.
- *6, the function reference:* corrected.
- *One filed record per pass:* `application_records_job_pass_unique_idx` (`20270417120000:114`) allows only one. A correction
  updates that record, or files a new one after the old one was deleted (`20270502010000:1091`).

**Move to Dev (2026-12-31).** Two Claude Opus reviews of the first version, one of the version with Mason's rule, and Luna twice:
no BLOCKER or HIGH. Fixed: the page's words, the Record Book number on a listed pass, a hair over the filed acres, and the undo's order.

- *Older records without `sprayed_revision` add planned acres:* kept. Their spray record and bill use the same acres, and
  live has no such record.
- *A Complete Job record hides a ticket during a correction:* cannot happen. A correction opens only on a tank-stock job
  (`FIELD_WORK_BATCH_ONLY`), and Complete Job refuses those.
- *An empty season shows no zero total and has no CSV:* kept. The page says "No finished acres for this season".
- *A job with no fields is credited to its customer:* kept, as billed; rule 3 now says it.

**Codex Sol on the move (2026-12-31, `cc1981d789`, advisory): no BLOCKER or HIGH, 7 MED, 3 LOW, 1 older.** The SQL did not change after it.

- *1, products saved by Complete Job are not shown:* the page now says they are in the Record Book. Showing them here is new work.
- *2, crew entries can add up to a millionth of an acre over the filed acres:* kept. It shows at no place the page prints.
- *3, the page before its database change:* on Dev the change runs right after the merge and is checked then. A release applies it first.
- *4, one read for the whole season:* kept. A season of 3,000 jobs and 12,000 fields takes 3.5 seconds (3.2 before the new rule); the live limit is 8.
- *5, the live smoke with batch stock on:* left out, as before.
- *6, a tank carried from more than 100 loads in a row:* kept, as before. A job cannot close past that limit.
- *7, two outside companies with one name in the CSV lines:* kept. The totals keep them apart; the lines have the job number.
- *8, "waiting" acres that never count:* fixed. The page says "not in the totals", and an open pass may still be a repeat.
- *9 and 10, the kept proof database and the smoke's blend rows:* test tools only. A full proof builds its database new, and it
  covers the blend rows.
- *Older, an entry with only a note on the record itself is not listed:* unchanged. It has no field and no acres.
