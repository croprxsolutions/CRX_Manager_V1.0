# Job page: a field with no split is paid by its owner

Facts read at `794cb891ab` (2026-12-29); moved onto `Dev` on 2027-01-01, where line numbers differ. Invented names. Line numbers are `src/pages/JobDetail.tsx` unless named.
**Approved (Mason, 2026-12-29, "Yes, fix it"):** "fill in the field's owner, as the page already does when you add a field by hand, and don't allow a save until Field Setup has loaded." Nothing more.
**Also approved the same day ("Yes, add it"):** on an ordinary job, say when the job's split is no longer Field Setup's, with a button that uses Field Setup's. See "When Field Setup has changed".
**His rule for who pays, same day, his words:** "field is billed at whaterver % split we have setup on that field". This piece does not fully meet it: **an ordinary job still bills the copy of the split stored by its last save.** A Field Setup change after that save does not reach it. A tank-stock job bills the split of the day sprayed. Not storing the copy was checked and dropped: it breaks crew reports on tank jobs and would let the payer change after spraying.

## Today

Smith's job, made from a quote, has Jones's field. No split is saved on the job and none is in Field Setup.

- **Fault 1.** On load, `fetchJobDetailShares` (471) gives that field the job's customer at 100% (506). Every save sends all shares (3786) and `save_job` stores them. The office changes only the date, and Smith is now stored as the payer. On an ordinary job, Split Billing then bills Smith (before the save: Jones), and Create Invoice bills Smith (before the save: refused, no split). A tank-stock job still bills Jones, and only offers Smith's split as a pick.
- **Fault 2.** When the office read of `field_billing_defaults` fails on load, line 506 still fills in the job's customer and Save works, so a correct 50/50 split in Field Setup is overridden.
- **Same faults when a field is added (4585).** The read's error is ignored (4594), so a failed read stores the owner at 100% over a real split. If the page's own field list lacks the field (it was created after the page opened), line 4609 falls back to the job's customer.

## The rule

1. For a field with no split saved on the job, the page asks for the field's owner and its Field Setup split **in one read** of `fields`. Split found: use it. Field returned with no split: its owner at 100%. The job's customer is never used.
2. If the read fails, or a field comes back missing or malformed (a blank owner or payer, a payer listed twice, a percent above 100, or a split that does not add up), that counts as **not read**, never as "no split". The page fills in nothing for that field and refuses to save while it is on the job.
3. Loading, adding a field, changing a field in its row and Try again all use this one read and rule. It uses the existing paged-read helper, so a long list of fields is read whole or not at all.
4. A reply counts only for the current load and the current pick of that field. Removing or replacing the field, changing the job's customer and every reload cancel it. An old reply never clears a newer loading or failed state.
5. An owner filled in because no split exists anywhere is labelled as not saved yet (words below) until its customer or percent is edited or the job is saved. **Primary** and **Add customer share** keep the label. On a job that can no longer be edited, no owner is filled in.

`fields.customer_id` cannot be blank in the database, and admins and sales reps can read every field, so "no owner" can only mean the read did not work. An inactive owner still pays.

| Case | Result |
|---|---|
| Every field has a split saved on the job | No extra payer read and no extra payer limit on Save; sent back unchanged |
| The office chose Smith for Jones's field and saved | Kept |
| No saved split, Field Setup has one | Field Setup's split, as today |
| Neither, on load or when added | Jones 100%, labelled (load: was Smith) |
| Neither, on a completed, invoiced, cancelled or deleted job | No payer shown, and the box says no split is saved |
| Read failed, or the field was not returned | No payer shown; Save refused; bar with Try again |
| Read still running on load | The page shows its loading state, so there is no Save button yet (as today) |
| Read still running after adding a field, or on Try again | Save says to wait |
| Try again works | Payers filled in, typed edits kept; Save works |
| Try again fails | The bar stays |
| Try again while a save or Start is running | Not offered |
| The same field is picked again in its row | Nothing happens; its split stays |
| A field is removed, then added again | Starts again from Field Setup. The page does not remember its old split |
| A percentage with no customer | Save refused, naming the field (today the row is dropped without a word) |
| A customer with a blank, zero or negative percent, even beside a split that totals 100% | Save refused, naming the field |
| The same customer on two rows of one field | Save refused, naming the field; it never counts as the same as Field Setup |
| A payer the page's customer list does not have, filled in from Field Setup or as the owner | Shown by the name that read gave |
| A wholly empty row, left from **Add customer share** | Not refused beside a whole split: it is not sent, as today |
| Start while Try again is running | Start goes ahead; its reload answers for the field, and the late reply is dropped |
| Every payer on a field is removed | Not refused. The job saves with no split for it, and the page then fills it in from Field Setup again and shows it |
| The field is removed, or the job's customer is changed (which clears the fields) | Nothing left to wait for; a late reply is dropped |
| Crew login | Unchanged: names only, no percentages, no Save |

**What is blocked:** saving the job, through `runJobSave`, which every save passes (Save, the over-label reason, Assign Anyway). There is no autosave, "Save and new" or leave-with-save on this page. **What still works:** typing, leaving, Start, Complete, Cancel, printing and Create Invoice. They send no split, and Start and Complete already ask for a save first when something was typed.

**Counts as changed?** A payer filled in on load does not mark the page changed, as today. Try again adds only its own filled-in rows to what the page compares against, never the whole form, so everything the office typed still counts as changed and an untouched page stays untouched.

## When Field Setup has changed

Ordinary jobs only: a tank job bills the split of the day sprayed. For each field the page compares the split it shows with Field Setup's split now, by customer and percent. **Primary** alone is no difference, and a field with no split in Field Setup gets no line.

| Case | Result |
|---|---|
| Open job, the split differs | "Field Setup now says Smith 25%, Jones 75%." and a button **Use the field's split** |
| Button pressed | The field is read again, and what Field Setup says then takes the place of that field's rows, as an unsaved edit. Nothing is stored until Save, other typed edits stay, and the old split can be typed back (the job then counts as unchanged) |
| Button pressed, and that read fails | Nothing changes, the box says so, and the button can be pressed again, even when there is no line to show with it. Save works |
| Button pressed, and Field Setup now matches the job or has no split | Nothing changes and the line goes |
| Save, Start or Complete pressed while that read runs | Save says to wait; Start and Complete ask for a save first |
| The field is removed or replaced, its shares are edited, the customer changes or the job reloads while that read runs | The reply is dropped |
| Two reads give different answers for a field | The line compares with the one whose read started last, whichever arrived first |
| The job is being saved, started, completed or cancelled | The button is off until the reload is done |
| Completed, not yet invoiced | "Field Setup now says Smith 25%, Jones 75%. This job is completed, so its split can't be changed here." No button |
| Invoiced, cancelled or deleted; tank job; crew | Nothing |
| The split was typed by hand on this job | Same line. The job keeps its split until someone presses the button and saves |
| The button would remove a payer linked to a crop program | Same as removing that payer by hand today: the save is refused until the link is cleared |

**The read behind the line is for information only.** It is separate from the read a save waits for. If it is slow or fails, or leaves a field out, the page says nothing, fills in nothing and saves as usual. It is made when the job loads or reloads and when its fields change, so a Field Setup change made while the page is open shows after a reload, or when the button is pressed.

## Boxes keep their value

**Approved (Mason, 2026-12-29, "Yes, fix it"):** the Field box and the payer box lost their value when somebody tabbed through them, if the field belongs to another customer or the payer is inactive.

This is about a row that has a value. Its current field and current payer are always first among that row's own options, exactly once, under a name that is never blank. Tab, Escape, Enter without typing, and typed text that was not picked change nothing. Emptying a box on purpose still clears it.

| Case | Result |
|---|---|
| Another customer's field on the job | "Creek Bottom (Jones Farm)"; just the field's name when the page has no name for the owner. A field picked on the map brings its owner's name. Crew see just the field's name |
| An inactive payer saved on the job | "Old Farm (inactive)". The word only appears when the job's read says so, and that read wins over the page's older customer list |
| No name could be loaded, or it is blank | "Field (name not loaded)", "Customer (name not loaded)" |
| Two customers with the same farm name in one list | The account number after the name, for those only, when both are on the page's customer list |
| The payer the row already has is picked again | Nothing changes |
| Another row, or an empty one | Its own list is not widened. Enter in an empty box still takes the first choice, as before |

These names are only shown. They are not written into the job's fields, do not count as a change, and are not sent. The job's own read brings each saved payer's name and whether they are active; the crew read is unchanged. `SearchableSelect` is unchanged.

Later, not now: a list that loads while somebody is typing resets the typed text, and text typed into a box with nothing picked stays there. Both were so before.

## Exact words

| Where | Words |
|---|---|
| Bar at the top with **Try again**, and when Save is pressed | "We couldn't load the billing split for North 40. Your changes are still here. Try again before saving." |
| The same bar on a job that can't be edited | "We couldn't load the billing split for North 40." |
| Save pressed while reading | "Loading billing information for North 40. Please wait before saving." |
| Shares box, owner filled in | "No billing split is set. Saving this job will bill Jones Farm 100% for North 40." |
| The same on a tank-stock job (the page calls it a batch job) | "No billing split is set for North 40. A batch job bills Field Setup's split on the day it is sprayed, or Jones Farm 100% if there is none." |
| The same while the page does not know yet whether it is a batch job | "No billing split is set for North 40." |
| Shares box, completed job with no split anywhere | "No billing split is saved for North 40. Check Field Setup before invoicing." |
| Save pressed, a customer with no percent above 0 | "North 40 has a customer with no percent. Enter a percent above 0, or remove that share." |
| Save pressed, a percent with no customer | "North 40 has a percent with no customer. Pick the customer, or remove that share." |
| Save pressed, the same customer twice | "North 40 lists the same customer twice. Put their whole percent on one row, and remove the other." |
| Save pressed, any other total | "The customer shares for North 40 must total 100%." |
| Beside the total in the shares box, for the same four | "Total: 100.0% — a customer needs a percent", "Total: 100.0% — needs a customer", "Total: 100.0% — a customer is listed twice", "Total: 90.0% — must equal 100%" |
| Under the Field Setup line when the button's read fails | "We couldn't load the field's split. Nothing was changed. Try again." |

Two fields with the same name are told apart by their stop number. "Add customer share" is hidden for a field until its read works. The office no longer sees "Could not load payer names" for this failure; crew still do.

## Every place that fills in, copies or stores a payer

| Place | Verdict |
|---|---|
| Job page: load, and reload after a save, Start or closing | **Fault 1 and 2. Fix** |
| Job page: add a field, pick on the map, change a field in its row | Owner is right; failed read and missing field are wrong. **Fix** |
| Job page: change the job's customer | Right: clears fields and shares |
| New job | Same as adding a field. **Fixed with it** |
| Duplicate or copy a job | No such feature |
| Quote to job (`create_job_from_quote_section`) | Right: stores the field and no split |
| Bulk edit (`edit_jobs`) | Right: cannot change customer, fields or shares |
| Field import; phone and tablet | Right: never write a job's split |
| `save_job` (both bodies) | Stores what it is sent. No change |
| Split Billing (`resolve_line_split_vector`), `derive_customer_shares_from_fields`, tank-job billing | Right: fall back to the field's owner |
| Create Invoice (`_job_transfer_shares_20270207`) | Right: refuses a field with no split |
| Names on the Jobs list, crew page, field sheet, loader sheet, chemical report, notices and customer proof (`get_job_billed_customers`, `get_jobs_billed_customers`, `record_job_pre_notifications`, `record_job_post_notifications`, `get_job_proof_data`, `applicatorSheetPrintData.ts`) | Same wrong fallback to the job's customer, but only while no split is saved. They read the saved job, not the filled-in payer. **Not approved; listed** |

## Database

Screens only. `runJobSave` is the one way the job page saves, and no other screen writes a job's split. Whether anything else may write `job_field_shares` directly depends on the migrations at the target: `20270505030000`, in `Dev`, leaves `save_job` as the only writer. Two limits:

- `save_job` cannot tell a payer the office chose from one the page filled in, so a tab opened before the release keeps sending Smith until it is reloaded. Refusing Smith there would also refuse a payer the office chose on purpose.
- No data repair: production had no jobs on 2026-12-29 (read-only count by the coordinator).

## What follows once Jones is stored

As for any field added by hand today: notices and proof for that field go to Jones instead of Smith, Jones's own crop program can be linked, and crew may add Jones's other fields to the job. Before a save, notices and sheets stay as today. Create Invoice bills Jones instead of refusing. That refusal (Mason, 2026-11-22: name the field, do not guess) still holds for a job that was never saved with a payer.

## Files

`src/pages/JobDetail.tsx` (the two fill-in functions, the save check, the bar, the shares box); new `src/lib/jobFieldPayers.ts` (the read and the rule), `src/components/jobs/useFieldPayerReads.ts` (which reply counts), `src/components/jobs/useFieldSetupSplits.ts` (the information-only read) and `src/components/jobs/JobFieldPayerNotices.tsx` (the words); new `src/pages/JobDetail.fieldPayer.test.tsx`; `JobDetail.billingHazard.test.tsx` (one case expects 100% after a failed read, which is the fault); `src/__tests__/idempotency-reset-order.test.ts` (its exception for this page is no longer needed); `JobDetail.recordBinding.test.tsx` (it holds the old read open on purpose, so it must hold the new one); other JobDetail tests whose made-up fields need an owner; new `scripts/local-app/e2e/job-field-payer.spec.ts` and `scripts/smoke/prove-job-field-payer-real-schema.mjs`. Changelog entry; what is left is on the private findings list.

## Proof

Real page, network answers faked, on a job that saves when the read works. The fake answers both the old and the new read, so a * case fails on `794cb891ab` because of the wrong payer, not a missing answer.

1. * Smith's job, Jones's field, no split: shows Jones 100% with the label; a date-only save sends Jones 100%.
2. * Failed read on load: Save sends nothing and says the words above. Try again keeps the typed date, fills in the real 50/50, and Save sends both.
3. * Field missing from the reply, or a malformed one: same as a failed read, on load and when added.
4. * Failed read when a field is added: Save refused; Try again works.
5. Late replies: remove and add again with the two reads answered in either order, old good and new failed, old failed and new good; customer change; a reload. Only the current one counts.
6. All splits saved and the read would fail: no read is made, and a save sends the same split.
7. Try again on an untouched page leaves it untouched; after a typed date and an edited split on another field, both still count as changed and Start still asks for a save.
8. * The same field picked again keeps its saved split and an unsaved typed one.
9. * A percentage with no customer is refused with the field's name. All payers removed: saved with none.
10. A completed job with no split shows no payer and the words above. Crew page unchanged.
11. Two tabs: a split saved in one makes the other's save refused. A Field Setup change alone is not noticed by an open page (known limit).
12. * Field Setup changed: the line and button; pressing it edits that field only, counts as a change, and Save sends it with the other typed edits; the old split can be typed back. No line when only Primary differs or Field Setup has no split. Completed: line, no button. Invoiced, cancelled and tank jobs: no read, no line.
13. The button reads the field again and applies that answer; a failed read, each way the reply is dropped, the waits, and the lock while completing and cancelling, as in the table above. An older comparison is gone after Try again. A payer linked to a crop program: the save is refused and the edit stays.
14. A half-filled share row in each form is refused with its own words; a wholly empty one is not. The label survives Primary and Add customer share. A batch job gets its own sentence.
15. The information-only read fails, never answers or leaves the field out: nothing shown and the save goes through. A field with no saved split whose own read failed stays blocked even when this read works.

Real database, invented data, both billing paths run for real:

- Ordinary job, Smith and Jones with different price tiers and application rates. The page's own payload is saved, then Create Invoice and Split Billing run. Payer, quantities, prices, application charge and totals are checked in cents, worked out from the fixture. The old payload must bill Smith, the new one Jones.
- A payer linked to a crop program keeps the link after a date-only save.
- Tank-stock job whose split on the spray day differs from today's: the bill follows the spray day, and today's saved copy is only offered as a pick. This needs the combined branch's billing.
- The new read runs as an admin and as a sales rep: owner name, payer names and percentages, by value. It is checked as SQL against the page's own column list; the browser walk is what sends it through the API.
- In the browser: open the job, change the date, save, bill on both paths; then the 50/50 case with the read cut off once; then a Field Setup change, the button, and the bill.

## Landing

One PR with no migration, so no database step. `JobDetail.tsx` is on the Sol list. It combines with `claude/field-combined-next` and `claude/field-invoice-notice`, which do not change these two functions; their JobDetail tests need the same owner added to made-up fields. After combining, rerun this proof there, with the tank-stock case. Reload open pages at release.

## Accepted leftovers

- An ordinary job bills the copy from its last save. A later Field Setup change reaches it only when someone presses the button and saves, so it can still be billed on the old split.
- The names in the last row of the table above, until the job is saved.
- The shares inside the job read are not counted separately: no job comes near 1,000 of them.

## Follow-ups, not built

- Different rules for what adds up to 100%: the Field Setup screen takes exactly 100, its database rule 99.99 to 100.01. Settled for the job page on 2027-01-01: it now rounds as `save_job` does, so 99.994% is refused with the field named.
- A payer taken off a field and added back goes to the end of the list, so the job counts as changed and asks for one extra save.
- A tank job prices every farm at the job customer's price level and spray rate.
- While a completed or cancelled job reloads, the other boxes on the page can still be typed in, and the reload drops what was typed. Only the new button is locked then.
- Pressing Enter in an empty Field or payer box takes the first choice in its list.
- A completed tank job whose kind could not be looked up can offer the ordinary invoice button; the database refuses that invoice.
- Two payers with the same farm name get no account number when one of them is not on the page's customer list: the job's read does not bring the number.

## Business questions

None open here. Mason should be told: saving a job with no split anywhere makes the field's owner the payer, so Create Invoice then bills the owner instead of refusing; notices for that field go to the owner; and crew may then add that owner's other fields.

## Challenge

`gpt-6.3-astra`, 2026-12-29, one run on `df3dc7ef3e`: 19 findings (2 BLOCKER, 6 HIGH, 7 MED, 4 LOW). It confirmed both faults and the combined read.

- **Corrected here:** the label and the read-only words (1, 7); the same field picked again (2); which reply counts (3, 11); paged read, and missing is not "no split" (4); checking the rows really sent (5); what Try again adds to the comparison (6); who may write a split (13); wording (16, 17); the held-open test and tests that pass for the wrong reason (18, 19); proof for the spray-day split, two tabs, cents and program links (8, 12, 14, 15).
- **Declined:** remembering the split of a removed field (2): adding it again starts from Field Setup. Counting the shares embedded in the job read (4): no job comes near that size. Refusing a field with every payer removed (5): Field Setup decides who pays, and the page shows it.
- **Follow-ups:** 9 and 10.

## Review of the code

Two independent reviews of `242a27ab90`, 2026-12-29: `gpt-6.3-astra` (A, 11 findings) and a security read (S, 9 items). None BLOCKER or HIGH. Each was checked against the code.

- **A1, S6:** the button reads the field again; every newer read replaces the answer the line compares with.
- **A2, S4:** a customer with no percent above 0, and any percent with no customer, is refused with its own words.
- **A3:** blank ids and a payer listed twice count as not read.
- **A4:** the button is off while completing and cancelling reload the job.
- **A5:** a replaced field keeps its place and its payers' order.
- **A6:** a batch job gets a sentence that is true for it.
- **A7, A8:** browser walk: the customer is picked from the open list, and the rate exists for every season the dates can fall in. Its first run also showed a wrong expected amount for the tank job (one spray rate, the job customer's); corrected. Since 2026-12-31 each farm pays its own rate, and the walk expects that.
- **A9:** the real-schema proof checks the read's names and percentages for both roles.
- **A10:** the billing-hazard test fails the office's own read and checks that this is the error reported.
- **A11:** what Field Setup accepts, corrected above.
- **S5:** the label survives Primary and Add customer share.
- **S7:** a percent with no customer says a customer is needed.
- **S8:** no line when Field Setup has no split. Accepted above.
- **S9:** page tests added for a program-linked payer and for Start during Try again.
- **S1, S2:** fixed in "Boxes keep their value".
- **S3 and the rest of A's pre-existing list:** not part of this change; they stay follow-ups.

Second read by `gpt-6.3-astra` of `1d7e4b0e13`, 2026-12-29: 11 findings (7 MED, 4 LOW), each checked against the code. Fixed: 1 (the answer whose read started last wins), 2 (failure words and button stay), 4 (the button stays off through the reload after a refused Complete), 5 (payer names), 7 (the same customer twice), 8 (no promise until the job's kind is known), 9 (a percent above 100), 10 and 11 (the browser walk checks the exact refusal, and makes the tank job's invoice). Follow-ups: 3 (one extra save) and 6 (the rounding difference).

Plan for "Boxes keep their value", `gpt-6.3-astra`, 2026-12-29: 16 findings (1 BLOCKER, 4 HIGH, 10 MED, 1 LOW). Fourteen settled in that section and its tests; two are the "Later" line.

Third read by `gpt-6.3-astra`, `1d7e4b0e13` to `f3e117f23c`, 2026-12-29: 6 findings (3 MED, 3 LOW), each checked against the code. Fixed: 1 (the job's read decides that a payer is inactive), 2 (the map's owner is kept for the label), 3 (failure words and button also stay when there is no difference left to show), 5 (crew see the plain field name), 6 (the test ends on a job that really is completed or cancelled). Follow-up: 4 (account number for a payer not on the list). What it lists as older than this change is in the follow-ups.

**Moved onto `Dev`, 2027-01-01.** A security and money read (Opus) and `gpt-6-luna` on `ddcc8b31a8`: 0 BLOCKER, 0 HIGH. Fixed: the page adds up to 100% as `save_job` does; **Try again** waits while completing or cancelling; the button also stays off through the reload after somebody else finished the job. Not changed: a payer whose farm name is blank still counts as read, because the payer is known and refusing would leave the office stuck; the name beside a field can be older than its payer row, and only the row is saved; the browser walk leaves its tagged rows in the local test database, as the other walks do. Older than this change: Create Invoice uses the job's own chemical price for every payer until each farm's own price lands as its own piece; the notices of an unsaved job are settled by the notice pieces that follow.
