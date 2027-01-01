# Office Complete records the acres sprayed (issue #3269) — behavior contract

Read at `origin/staging` `d850af030a`. The completion form began as screen only. Three migrations came later: the invoice date (round 5), who gets
the notice after spraying (round 6), and the day sprayed (Mason, 2026-12-25).

## Outcome and authority

When the office completes a spray job, the spray record, the stock draw and the later bill use the acres the office
confirms for each field. Today the office form sends no acres, so the server files, draws and bills the plan. Local walk,
2026-12-23: 30 of 80 acres logged, then Complete: 80 filed, $1,180.00 billed instead of $442.50.

**Facts**
- F1. `complete_job` already takes `p_applied_info.field_acres` `[{field_id, acres_applied}]`, checks each entry
  (number of 0 or more, field on this job, no duplicate, not above the field's largest known size) and uses it for the
  record, stock and billing (`20270429140000_release_apply_review_fixes_8.sql` L671-690, L980-1022, L1212-1262). An
  omitted list falls back to the plan.
- F2. The phone (`src/pages/FieldView.tsx` `readCompletion`) sends it, and `expected_job_updated_at` online.
- F3. `JobDetail.tsx` `handleComplete` sends neither. It is the only other screen that calls `complete_job`.
- F4. A sales rep completing a booking someone else created must send every field, `expected_job_updated_at` and
  `acres_confirmed: true` (L967-978, L1019-1027). Job Detail is refused there today.
- F5. The saved result for a repeated key is returned before the version check, and the version is left out of the
  request fingerprint (`_complete_job_work_canonical`).
- F6. Logged passes are `job_applied_records` (`applied_acres`) with per-field `job_applied_record_fields`. A pass can
  have a total and no field lines. `job_fields.field_id` is NOT NULL and unique per job.
- F7. Every field at 0 is refused by the server (`NOTHING_SPRAYED`).

**Established decisions**
- 2026-11-22 (KI-185) 1: the office Complete gets the same per-field "acres sprayed" boxes as the phone, and the page's
  as-applied log is not a billing source. 4: all zeros is refused; cancel instead.
- 2026-12-06: a field cannot be sprayed on more acres than it has.
- 2026-12-13 follow-ups contract: show every field and its acres, never set `acres_confirmed` silently, and an edit
  needs a new confirmation.
- 2026-12-23 (Mason, in chat, "Build it"): fix the office Complete billing 80 acres when 30 were logged.

**Who may act:** unchanged. The server decides. Values from the screen are locators plus the acres the person typed.

**Every other way in:** the phone form (already sends acres), the offline queue (phone only) and batch jobs (closed by
Field work review; `complete_job` refuses them). None changes.

## State and failure

- **Who.** `/jobs/:id` opens for admins, sales reps and applicators (`appPages.tsx`). The Billing Office role has no such
  page, so "the office" here is admins and sales reps. All three get the boxes.
- **One read.** For admins and reps the form reads the job in ONE select: status, `updated_at`, customer, application
  service, fields with their sizes, chemical lines, payer shares, logged passes and their field lines. RLS lets both roles
  see every row, so an empty list means there are none. An applicator reads the same things from
  the crew views, without prices, share percentages or billing settings. If the job cannot be read the form says so and Complete stays off.
- **Planned acres** are the server's: `acres_to_treat`, else the field's `total_acres`, else 0. The planned total is their
  sum, not the job header.
- **The boxes.** One per job field, planned and logged acres beside it. Logged acres of a pass follow the page's own rule:
  its field lines, else its typed total.
  - No pass logged: starts at the planned acres, as on the phone.
  - Passes logged: a field starts at its plan only when its logged sum equals it. Otherwise it starts **blank**, and the
    person types the acres or taps **Use logged acres**, which fills every field whose log is clear (Mason, 2026-12-23: "One-tap
    button"). The log never becomes the bill without someone choosing it.
  - A field's log is clear when passes name it and their sum is not above its plan (repeat coverage and overspray look the
    same). Any logged acres not tied to a field on the job (a total with no field line, or a field since removed) make the
    whole log unclear, and the form shows that number. Exception: a one-field job whose passes name no other field.
  - A 0 logged on a field is a known 0, not blank. A total of 0 with no field line is what a weather-only entry saves, so it
    is not.
  - The number in the box when the person confirms is what is filed. The log is only a suggestion (decision 1).
- **Accepted text:** digits with an optional decimal part, up to 40 decimals, so any stored number fits. No sign, exponent or
  separator. Acres are compared and added exactly. The exact text shown is what is sent.
- **Date sprayed** (added after Sol round 4). The server files the record under the day of the start time, and Start stamps
  now, so a job sprayed earlier and never started was filed under today. The form shows the date, and the confirm box repeats
  it. It starts at the day the job was started; for a job never started, the first logged day, else the job date, never a
  later day than today. **The page sends the day and never a time; the server works out the time** (Mason, 2026-12-25: "use the
  real time when the date is today"; see "The day sprayed"). Blank, half-typed, future and pre-2020 dates are refused; a different start day, logged day or
  job date is a note. The box follows the job on every read until someone picks a date, or this form's own Start goes out;
  then the picked or confirmed date stays. Clear entries puts the suggestion back. "Use current weather" shows only when the date is today (a
  job finished after midnight needs it typed), and moving the date empties the boxes the
  lookup filled, corrected ones too. A box typed in while the lookup runs is never filled or counted as fetched. Closing the form or opening another
  job drops a pending lookup, and Clear entries forgets an earlier one.
- **Same field name twice:** the farm that owns the field, then its place on the job, is added in the form, the messages and
  the confirm box.
- **Refused on screen, naming the field, before Start or Complete:** blank or bad text, acres above the largest known size
  (the server's rule: override, measured, recorded or planned; no cap when all are 0), all zeros on a job with planned
  acres, any acres on a job with product amounts but a planned total of 0 (round 6), a stored plan or log that is not a number of 0 or more, and negative gallons.
- **Warned, never blocked:** a box that differs from its logged acres, a box above plan, and a total below the logged total.
- **Confirm** lists EVERY field with its acres, then the total of the planned total, and says stock and the bill follow it.
  It names the customer when the caller can read the job. Editing means confirming again. This is the review that `acres_confirmed: true` reports.
- **Job changed while the form was open.** On confirm the form reads again and compares the customer, service,
  applicator, crew, vehicle, dispatches, fields, chemical lines, shares, each pass by id, field and acres, and the status
  (only this form's own Start may have moved it).
  - Different: nothing is started or completed; the new figures load and a message says to check them.
  - The job's version must match too, so a change the form does not list (a crew comment, a batch number) also asks for a
    second look; the typed acres stay when the listed figures are the same. One gap is accepted: Start moves the version, so an
    unlisted change in that instant is not noticed. Everything that decides the record, stock or bill is listed.
  - Same: it sends the `updated_at` of that read, so the server refuses anything later. A print stamp does not move it.
  - Still `scheduled`: compare, Start, read and compare again, then complete. An edit that lands in the instant between
    the first compare and Start leaves the job started and the second compare stops the completion. Start has no version
    input today; a started job is recoverable.
  - Already finished or cancelled: nothing is sent, the form says so, closes and the page reloads.
- **No answer to Start:** the next try asks again with the same key. Only the server's answer says whose start it was; someone
  else's start needs a second look.
- **No answer to Complete:** it may have been saved. The form locks its entries, says so, and the next try sends exactly the
  same request with the same key, before any new read. A refusal unlocks it and reloads the page.
- **Applicators** are held to the same version and the same comparison as the office. The phone form already sends one.
- **One submission at a time** through a synchronous guard. A pending weather lookup holds the Complete button.
- **Leaving the page** after confirming does not stop the work: Start and Complete finish as confirmed, as before this
  change. If they stop, the message names the job. A reply that lands later touches no other page (existing gate).
- **A failed read**, on opening or after confirming, shows a message and Try again; Complete stays off and typed acres are
  kept. A late reply from an earlier opening is ignored.
- **A job with no fields** sends no acres, as today (the server still refuses it for the F4 reps).
- **Drafts** live in the page only. Typed acres are kept with the weather and notes while the same review still matches,
  count as entries for the "last try" note, and Clear entries puts back the suggestions. Sign-out unmounts the page.
- **Existing rows and undo:** completed jobs are not touched and no correction is added. A wrong one still needs #3266.

## Delivery

One screen PR. Files: `src/pages/JobDetail.tsx`, new `completionAcres.ts`, `useCompletionAcres.ts` and
`CompletionAcresFields.tsx` in `src/components/jobs/`, tests, one local walkthrough spec, docs.
On `Dev` (2026-12-31) it travels with its three database changes: `20270504120000`, `20270504130000`, `20270504140000`. To undo it,
take the page back first, then run the three undo scripts in `scripts/smoke/`, newest first, each named in its record under
`docs/reference/migrations.d/`. Reverting the PR alone leaves the database changes in place.

## Proof cases

1. When 30 of 80 acres are logged and the office completes, the box starts blank, one tap fills 30, and the record, stock and invoice show
   30: 7.5 gal of a $27.00 product ($202.50) and 30 acres of spraying at $8.00 ($240.00), $442.50 in all. On the
   unfixed screen the same case bills all 80. (Browser, local database, real invoice.)
2. When nothing is logged, the box starts at plan and the bill equals plan.
3. When two of three fields have passes, the third is blank and Complete is refused naming it; 0 is then accepted.
4. When a pass has a total and no field line: one-field job uses it; two-field job starts blank and shows it. The same for
   a pass on a removed field, and for logged acres above plan.
5. When a box is blank, "12e", "-5", "1e2", "30,5", above the field's size, or all are zero, nothing is started or sent.
6. When the plan, a chemical line or a pass changes while the form is open, nothing completes and the new figures show. When
   only a print stamp changes, it completes.
7. When the reply is lost after the server committed, a second try returns the saved record; one record, one stock draw.
8. When a scheduled job is completed in one step, Start then Complete succeed with the typed acres.
9. When a rep who sells but did not create the booking completes, the form sends every field, the confirmation and the
   version, which is what the server asks of them (form tests here; the server side by the existing real-schema proof).
10. When an assigned applicator completes here with 30 logged, 30 is filed; one who cannot read the job is stopped.
11. When the acres read fails, Complete stays off and Try again works.
12. When two payers share the job and one field is 0, only the sprayed field's payer is billed.
13. When Complete is pressed twice quickly, one request is sent.

Server results this relies on and does not change (bookings, delivery tickets, unit conversion, rounding, replay binding)
are proven by `scripts/smoke/prove-job-sprayed-acres-real-schema.mjs` and the KI-185 contract.

## Open business decisions

None. Where the log is unclear the box starts blank. Settled 2026-12-23: where the log differs from the plan, the office taps a button or types the acres.

## Challenge

`gpt-6.3-astra` high, 2026-12-23, 105 items, many repeated from different angles.
- **Corrected above:** single read and what an empty read means (3-6, 15, 48); non-acre edits and pass identity (12, 16);
  stale and scheduled jobs (18-21, 56-58); removed fields, mixed and repeated passes (25-28, 33); plan source and total
  (35, 36); every field at confirm (37, 38); text and decimals (39-43); size named before Start (44, 45); zero plan (46);
  double click, drafts, late replies, weather, navigation (62, 64, 65, 68, 69, 72).
- **Answered by code:** Billing Office cannot open the page (1, 2); pass reads allow admin, rep and the assigned applicator
  (`20261217100000` L2021-2025) (4-6); `field_id` NOT NULL and unique (55); wrapper binding (59, 60).
- **Existing behavior, unchanged:** start time as record date (22; the office form sends the day since 2026-12-25), crew without a version (7), phone payload (84, 85), old
  tabs (95), corrections (89-92).
- **Declined:** a separate Start step (103) removes the one-click after-the-fact completion #68 asked for.
- **Named proof cases:** 74, 76, 79, 81.

Targeted re-check of the two revised sections, same model, same day, 27 items:
- **Corrected above and in code:** assignment and dispatches compared (1); a pass moved between fields (2); someone else's
  Start (3); customer named at confirm (4); all zeros with product but no plan (7); stored bad acres and negative gallons
  before Start (9, 10); an applicator's retry reads first (11); the cap only when a size is known (15).
- **Kept, with the count shown:** two passes on one field are added, within plan, and the box says "in 2 passes" (5). A
  one-field job uses a typed total only when no pass names another field (6); both are suggestions the person confirms.
- **Existing behavior, unchanged:** a job with no fields (8), now told "started but not completed"; edited details after a
  committed lost reply are refused with the saved result (12).
- **Answered:** the API returns up to 1,000 rows per list, far above any job (13); the column is `numeric` (14).
- **Tests added:** 16-22, 24-27, and 23 by the form belonging to one job id. Case 4's parts are separate tests.

Code review before Sol, 2026-12-23 (Opus reviewer and Luna, 0 BLOCKER, 0 HIGH). The rules above are as corrected: applicators
have a version and keep access for 7 days after completion, so the earlier "send no version" and "resend without reading"
rules are gone; a job already invoiced counts as finished; leaving the page no longer leaves a job half done.
Declined: a sales rep on someone else's booking with a job that has no acres or no fields is still refused after Start, as
today, and is now told the job was started; Cancel during saving is already off, because the whole form is locked.
Luna round 2 (0 BLOCKER, 0 HIGH, 3 MED, 1 LOW). Fixed: the service charge settings, job date, season and carrier rate are
compared across Start; a lost Start reply says the job may have been started; acres show up to 8 decimals. Refuted: the
500-field limit is in `stage_offline_action` (the phone's offline queue), which this form never calls; `complete_job` has none.

Sol round 1 (1 HIGH, 9 MED, 5 LOW). Fixed: applicators' products and payers are compared; a Start someone else made first is
not taken for this form's own; Clear while loading, closing while loading, a job that disappeared, all zeros for an
applicator, long decimals, both notes at once, the customer name without fields, test cleanup and a zero-acre grower.
Kept: an acreage so small that a product line rounds to zero can complete and then not transfer (the phone form allows the
same); the two service-billing columns are read outright, because their migration is applied before this can merge.
One HIGH, that the log filled the boxes by itself, was settled by Mason's one-tap button (2026-12-23).

Sol round 2 (2 HIGH, 5 MED, 2 LOW). The second HIGH and all MED and LOW are fixed: same-name fields; exact decimals; an
unanswered Complete is repeated as it was sent instead of rebuilt; an unanswered Start is asked again; a failed read after
confirming; the pass count; the changelog wording.

Sol round 3: CLEAN, 6 MED, 2 LOW. Fixed after it: notes are compared; a refusal because the job just changed loads the new
figures; the rep and unanswered-retry tests. Decided: a tiny amount may round to zero (Mason, 2026-12-23, decision-log entry
`2026-12-23-tiny-sprayed-amounts-may-round-to-zero.md` in PR #4666). Follow-ups: #4680, #4681.

Sol round 4 (1 HIGH, 6 MED, 3 LOW). The HIGH, the wrong date for a job recorded later, is fixed with the date box (#4680).
Also fixed: someone who starts and finishes the job in between, a stalled weather lookup, the weather reminder when a draft is
replaced, unassigned acres without fields, test cleanup. Answered: the API returns 1,000 rows per list; field sizes keep 2
decimals. Accepted: the Start instant above.

Opus review of the date box (2 HIGH, 4 MED, 8 LOW; the first two and most others reproduced). Fixed: a kept form missed the
real start, a two-digit year, half-typed dates, Clear entries, weather on a moved date, a slow clock, two messages. Known: a job started, stopped, then reopened on another
computer suggests the start day, with a note naming the job date.

Sol round 5 (2 HIGH, 6 MED, 1 LOW). Fixed: today's weather left behind after one reading was corrected, a late lookup over
typed readings, the contradictory lost-reply message, a Start refused because the job was finished or cancelled, the job-date
note. Follow-ups (#4681):
a pass date edited in the instant before filing, a zero-acre field on someone else's booking, very long decimals.

Sol round 6 (3 HIGH). Two are fixed; the third is open for Mason.
- **Product with a planned total of 0 (fixed on screen).** `_job_sprayed_qty_20270418` multiplies a product amount by sprayed /
  planned acres of the whole job, and leaves it as typed when the plan is 0. With acres sent, such a job would file, draw and
  bill the full typed amount however little was sprayed. Before this branch the office sent no acres, so they fell back to 0 and
  `complete_job` refused (`NOTHING_SPRAYED`). The form now refuses it before Start and says to enter the planned acres on the
  job's fields first. One field planned at 0 beside a planned field is allowed: 80 Gal over 80 planned acres, sprayed 80 + 20,
  files 100 Gal. Jobs without product amounts are unchanged.
  **The phone form is unchanged and still open:** it accepts such a job, and stock and the bill then use the full typed amount.
  That is older behavior. Refusing it would change what the crew can do and what is billed, so it is Mason's decision.
  **Decided 2026-12-26: the phone warns and still lets them finish.** The confirm box on My Day says the full amount will be
  billed and to tell the office if less was sprayed. What is filed, drawn and billed is unchanged.
- **The notice after spraying (fixed in the database).** Migration `20270504130000_post_notice_only_sprayed_growers.sql` changes
  only who `record_job_post_notifications` picks: a customer stays only when a field they were found on has more than 0 acres
  on the filed spray record. Both screens that send it, the job page and the field invoice, get the rule. It also covers a
  job ended unsprayed. When nobody is left the server saves nothing (`NO_RECIPIENTS`) and the screen says nothing was sent.
  Nobody is told who was not told before; access, returned shape and notices already sent are unchanged. A same-key
  retry returns its first answer, less anyone who does not qualify now, and logs nothing. "Nobody sprayed" is not reported to error
  monitoring. A job with no fields keeps its customer, unless its
  spray records list fields (taken off the job later, or added in the field): then the records decide. A customer is on the list only
  through a field, so on a job with fields nobody is told just for being the one billed. An older completion record with no
  field rows does not say who was sprayed, so there everyone on the job is told as before. A field row at 0 counts as not sprayed on
  any record: a blank plan was filed as 0 too, but `complete_job` stores a 0 typed today on a job without a plan in exactly the same
  way, so the two cannot be told apart. The activity line names the job's customer only when that customer was told.
  Proof: `prove-post-notice-only-sprayed-growers-real-schema.mjs`.
- **The time sent with the date sprayed when that date is today (settled 2026-12-25).** It went to Mason under the repository's
  stop rule. His answer is built as the next section says.

**The day sprayed (Mason, 2026-12-25: the real time when the date is today).** Migration `20270504140000_complete_job_takes_the_day_sprayed.sql`.
- **One rule in one place.** The page sends `p_applied_info.sprayed_on` ('YYYY-MM-DD'). `complete_job` turns it into the start
  time through `_sprayed_day_start_20270503`, by the server's clock, in Central time: the day the job was started keeps the
  real start; today is the server's now; an earlier day is midday of that day; a later day is refused with today's date in the
  message. Anything but one plain calendar day, a day before 2020, or a day together with a start or end time, is refused. Nothing is completed.
  An explicit null counts as not sent, like the other optional items.
- **Why the server.** With no time sent it keeps the stored start, so a job started Tuesday and sprayed today would be filed
  under Tuesday. A time from the page depends on that computer's clock.
- **No start after the completion.** The start is a stored start not later than now, now itself, or midday of an earlier day.
  `jobs.completed_at` is the same now. The form sends no end time.
- **Page left open past midnight.** The day in the confirm box is what is sent and filed. The day is part of the retry
  fingerprint and the time is not, so the same request after midnight returns the first answer; the same key with another day is
  refused, as for any changed input.
- **Wrong computer clock.** Ahead: the server refuses the later day in plain words; a job this form just started stays started.
  Behind: the box does not offer the real today until the clock is right, unless the job was started today.
- **Logged passes** keep their own days and times. Before and after this change, completing files one record for the job, under
  the confirmed day, and does not touch a pass.
- **Unchanged without `sprayed_on`:** the phone form, the offline queue and a page opened before the update. That older page can
  still send midday of today until it is reloaded. The offline queue refuses `sprayed_on`, as any item it does not know.
- **Release order: migration first, then the page.** A new page on an older server completes the job, but the server ignores the
  day and files under the day the job was started. To undo, the page goes back first, then
  everyone reloads, and only then the function goes back: a form still open from the new page would send a day the older function ignores.
  Round 9 asked for a check on the page as well: not added, because the release applies its migrations before the page goes out.
- Proof: `prove-complete-job-takes-the-day-sprayed-real-schema.mjs`.

**Review findings on the date box, against this rule.**
- Round 4 HIGH, earlier work filed under today: stays fixed. The day is now sent every time, not only when it differs from the start.
- Round 5 HIGH, the invoice and harvest warning on the planned day: stays fixed. Both read the filed day, which this rule sets.
- Round 5 HIGH, weather left behind when the date moves: a separate rule on the page, still needed. Since round 6 it works per box.
- Round 6 HIGH, a start after the completion: removed. The page no longer works out any time.
- Round 6 MED, fixed on the page: Clear entries after a half-typed date; typed weather readings marked as fetched, or overwritten,
  when a lookup returns late.
- Round 6 MED, left with a reason (issue #4681): a pass date edited in the
  instant before filing (#4681).
- Security read of the three migrations, 2026-12-25 (0 HIGH). Fixed: the 2020 limit on the server, null as not sent, the older record
  above, the activity line, fuller checks before and after each apply, and undo files that refuse a changed or still used function.

**Review round 7 (Sol, 2026-12-25).** The date rule drew no serious finding.
- **HIGH, Split Billing and a field filed at 0 acres: decided by Mason on 2026-12-25 ("Leave Jones off"). Built as its own piece, not here.** Split
  Billing leaves such a field off the bill, as Transfer to Invoice already does.
- **Product without planned acres, on the server.** `complete_job` now refuses it itself when a day is sent
  (`SPRAYED_ON_NEEDS_PLAN`), with the form's rule: fields, a product amount above 0, and planned acres that add up to 0. The
  check reads the record just filed and undoes it, so the body's own refusals come first (round 8 extends that to every answer
  about the day). A call without `sprayed_on` (the phone form) is unchanged and still waits for Mason.
- **Every field taken off a finished job that had acres filed: nobody is told until they are put back. Kept.** The filed record
  does not say whose field it was: `application_record_fields` holds the field and its acres, and `application_records.customer_id`
  is the job's customer, whoever owns the field. Saving the job without its fields also removes its payer rows, and today's
  owner of the field need not be the one of that job. Telling the job's customer could tell a grower who was not sprayed, which is
  what this rule is there to stop. The screen says nothing was sent. The job page cannot change the fields of a finished
  job, so this state comes only from a save made outside it, and putting the fields back takes one too.
- **A definite "nobody to tell" gets a new key**, on the job page and on the field invoice: nothing was sent, so a later try after a
  correction is not held to the first try's list. A try without an answer, or one that failed, keeps its key.
- **The weather button uses the first field the form itself shows.** If that field is replaced while the form is open, the readings
  the lookup filled are taken out, as when the day moves; typed ones stay. The "not started yet" line also goes by the form's own read.
- **Acres are read as text and kept to the last decimal.** As a JSON number, a third of 200 acres comes back larger than it is stored
  (66.66666666666667), and the server refuses it as more than the field has when that plan is the largest size known for the field.
  Checked against a local PostgREST for an admin and an applicator.
- **Only an entry with acres suggests the day sprayed** or counts as logged spraying; one that holds only weather does not.
- **The invoice check** now goes through Transfer to Invoice and the split save, on jobs completed through `complete_job`.

**Review round 8 (Sol, 2026-12-25).** The one HIGH is the Split Billing item above.
- **Every field's acres must come with the day, on the server.** Without them `complete_job` files a field left out at its planned
  acres (`20270429140000` L1217); the phone relies on that. With `sprayed_on` it now refuses (`SPRAYED_ON_NEEDS_ACRES`).
- **A list that comes back at the API's row limit (1,000) is not taken for the whole list.** The form says the job cannot be completed
  there and to split the fields into smaller jobs. It covers fields, products, payers, dispatches, passes and their lines.
- **"Not authorized" comes before any answer about the day, for every kind of job.** What is wrong with the day, the acres or the plan
  is raised after the body behind `complete_job` has run, and undoes it.
- **Clear entries always goes back to the first day the open form suggested.** That day is kept from when it is shown until the form is
  closed, and nothing else changes it: not this form's own Start, not someone else's, not a refused Complete. A form opened again
  starts from what the job suggests then.
- **"Less than the acres logged" compares every decimal** and shows both totals in full.
- **The undo of the invoice date migration** also refuses a trigger that is not the one it removes, down to the function it calls.
- **Accepted:** a refused day can skip an invoice number when invoices are drafted on completion, because those come from a sequence.
  Record numbers do not skip: `next_application_record_number()` takes the highest one on file plus one, under a lock.
- Not built, listed in issue #4681: a notice recorded before a
  correction, the completion's retry key when the page is left, and the three older items of this review.

**Dates after completion (Mason, 2026-12-23: "Date sprayed").**
- Job page: the harvest warning counts from the later of the planned day and the day the record is filed under; the grower's
  post-notice states the day on the filed record itself, read when it is sent; a field-work job files one record per pass, so there
  it is the day of the last pass (Mason, 2026-12-26), and the start day only when nothing is filed. If that read fails nothing is sent. This is the harvest check office users reach: an invoice made from a job opens
  on `InvoiceDetail`, which has none, and `FieldApplicationInvoice` sends such an invoice there.
- Invoice: migration `20270504120000_field_invoice_date_sprayed.sql`, one trigger on `invoices`. A draft or unposted
  field-application invoice with a source job stores the completion record's date, for Transfer to Invoice and the split save
  alike. No screen or PDF prints it today. Amounts, due dates, seasons and posted invoices are unchanged, nothing is
  backfilled. The split save decided whether a quote price is valid by the planned day until `20270508160000`, which reads
  it for the spray day.
- The screen works before and after this apply. Proof: `prove-field-invoice-date-sprayed-real-schema.mjs`.
- The proof email sent from a field invoice states the same day, set on the screen after `get_job_proof_data` answers; each grower
  gets the last day of their own fields (2026-12-26). An ordinary job states its filed acres, without fields filed at 0 (2026-12-31).
- Follow-ups (#4681): printed job papers that show the planned day, an ordinary job sprayed over several days
  (it has one record, under one day), and the date for field-work (batch) jobs once they can be billed.
- Follow-ups from the security read, not built here: the check for a day still to come on the other ways to complete a job; what a
  date sprayed in a closed month should do; marking a midday start as assumed.

## Moved onto Dev (2026-12-31)

The three migrations were numbered again above Dev's newest; their logic is unchanged. Two reviewer agents and Luna read the result:
0 BLOCKER, 0 HIGH.

- **Fixed:** the proof email stated the size of the field when no pass was logged. For an ordinary job it now states the filed acres
  and leaves out a field filed at 0.
- **Refuted: a product job with no fields is started and then refused.** `complete_job` keeps `sprayed_revision` empty for such a job
  (`WHERE ... v_field_count > 0`), so `SPRAYED_ON_NEEDS_PLAN` does not apply and the job completes as before.
- **Accepted (#4681):** a pass date edited in the instant after the form's last read; a correction opened between the notice's check
  and its email; a past harvest of the other season can give a warning that is not needed.
- **Checked:** live has no finished job, so no finished job without a spray record can lose its notice.

Sol read it next (advisory, 2 HIGH, 10 MED, 3 LOW):

- **Fixed:** the harvest warning on a job sprayed over several days counts from the last pass logged with acres, not from the start
  day. A pass taken out and an entry that holds only weather do not count. It is read again each time the passes are read, so a
  corrected pass counts at once.
- **Not created here, built as its own piece:** Split Billing can still bill a field filed at 0 acres, because the office types its
  acres there. Dev does this today. Mason decided it on 2026-12-25 ("Leave Jones off"); that piece moves to Dev after this one.
- **Settled by the notice pieces that follow this one** (farms and days, notice from the invoice): a retry after a corrected day, a
  grower who qualifies only on the retry, a correction opened between two emails, the text logged for an email that went out
  earlier, and the day of each payer's own passes on a field-work job. Field-work jobs cannot be billed on Dev yet.
- **Refuted:** an entry that holds only weather leaves the acres box blank on purpose, so the person types the acres (tested).
- **Accepted (#4681):** a page newer than the database files the start day until the database change has run (the database goes
  first); the proof reads harvest dates of the job's own season; a computer clock set back during an unanswered completion; a field
  filed at under 0.005 acres prints as 0 in the proof; the local browser tests leave invented jobs in their own test database.

Sol's second read (advisory, 3 HIGH, 11 MED, 2 LOW):

- **Fixed:** the harvest warning did not follow a corrected pass until the page was opened again.
- **Not created here:** a spray record keeps the season of its job when it was sprayed on the other side of a season change. Dev does
  the same today for a job started on such a day (`20270429140000`, `v_job.season` beside the actual date). On #4681.
- **Settled by Mason (2026-12-30) and by the notice piece:** a field whose payer changed after spraying. The bill goes to whoever was set
  up as payer when the job was done; the farms-and-days piece makes the notice follow the payers of the day of each pass.
- **With the billing screens piece:** the job page takes over "nothing was sprayed" after a finished correction, so the notice
  button returns without a reload.
- **Declined:** a weather reading taken in the minute around midnight; more than 15 digits in the acres shown beside a box; the scope
  of a local test's cleanup. The other points repeat the list above.

Sol's third read (advisory, 0 BLOCKER, 0 HIGH, 8 MED, 1 LOW):

- **Fixed:** the delivery section above described a page without database changes.
- **Refuted: the harvest warning uses the start day, not the filed day.** Completion writes the day sprayed into the start time, so
  the two are the same. Only a job completed before this change can differ, and live has no finished job.
- **Accepted (#4681):** a field's default payer changed while the form is open (the bill goes to whoever is set up as payer when
  the job is done, Mason 2026-12-30); a failed read of the passes leaves the harvest warning at the start day, while the
  page's own list of passes says that it could not be read; an old phone job without field rows gets no warning about its full
  product amount; two fields with the same farm, name and place are listed in another order on the form; after someone else
  finished the job, one more press of Complete is needed before the form closes, and it completes nothing.
- **Declined:** a computer clock that is a day behind while weather is fetched; acres typed with more than seven digits before the
  point, which are refused with a message.
