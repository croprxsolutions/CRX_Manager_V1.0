# The after-spraying notice, sent from a job's invoice

Status: built, moved onto `Dev` on 2027-01-01 and walked there on the local test copy; the pull request has the proof. The piece that corrects who is told and which day is named is built in with it, database and screens (`docs/plans/2026-12-29-notice-farms-and-days-CONTRACT.md`). Where the two differ, that one counts. Mason, 2026-12-29: "Yes, add the button".

## The rule

A person who can open a spray job's field invoice can send that job's after-spraying notice from it. It is the same notice as on the job page: same wording from Settings, same growers, same log. The button itself needs no database or Edge Function change. Nothing about the invoice's money, posting or number changes.

## Today

- The button was only on the job page (`JobDetail.tsx`, Customer Notifications).
- A job's invoice opens in `InvoiceDetail.tsx` at `/field-invoices/:id`. That route is for admins and sales reps with Field Invoices on (`appPages.tsx`).
- `FieldApplicationInvoice.tsx` has "Send Proof", but sends away any job invoice without field locations of its own. Nothing in the migrations that makes a job's invoice gives it any, so that button is not reachable for them. Old live rows: UNVERIFIED.
- The database already allows the send with Job Schedule **or** Field Invoices on (`20270506200000` 442-444, and 283-285 for marking it sent). `send-email` asks the same (`index.ts` 131, 359-369).

## Which invoices show it

| Invoice or job | Button |
|---|---|
| Field invoice with a job, ordinary or tank-stock: draft, unposted, posted, overdue, paid | Yes |
| Per-line split invoice: posted, overdue or paid. Before posting it opens in Split Billing instead, also when it was unposted while open here | Yes; not posted: none |
| Voided, cancelled or deleted. Sending a set back cancels it | No. The next bill's invoice has it |
| No job: blend ticket invoice, invoice made in the field editor. Chemical sales, credits, a new invoice | No |
| Job not completed or invoiced, ended unsprayed, or deleted | No, as on the job page |
| Every field sprayed at 0 acres, or the spray record is being corrected | Shown. The press says why and opens no window; nothing is sent |

## Who is told

Every farm the job page would tell, also farms billed on other invoices. The server picks them and gives each its own day (`20270507010000`). The window lists each farm with its day, who has no email, and who was already told. When the farm billed on this invoice is not on that list (a field can have a new owner since), the window says so. A warning, never a block.

## Who sees it

- Admins, and sales reps with Field Invoices on, whatever their Job Schedule switch says. A rep opens only invoices they made or are the rep on (`20270405130000` 4938).
- "This is Rep A's job" is not asked. The job page does not ask it for notices either (`docs/changelog.d/2026-12-25-other-rep-spray-job-warning.md`, combined branch).
- Unsaved invoice edits do not block it: the notice contains nothing from the invoice.

**Every read works with Job Schedule off.** Row security asks for the role, not the page: `jobs` (`20270314160000` 151), `job_notifications` (`20260628120000` 81), `customers` (`20270417190000` 98), the notice wording in `app_settings` (`20270502200000`), and the list of farms by its own check (`preview_job_post_notice`: Job Schedule or Field Invoices).

## On screen

A card, **Spraying notice**, in the side column, whether or not the invoice has related records. On a phone it comes after the lines. Its button is a secondary one: the invoice keeps its one main button.

- While it loads: "Checking previous notices…". No button yet.
- Could not be read, or no answer within 20 seconds: "We couldn't check previous notices. Try again before sending." with **Try again**. The same when the list cannot be read again after a send; the old list does not stay. The invoice itself still works.
- Nothing sent yet: "No spraying notice has been sent for job {number} yet."
- Otherwise one line for each customer: "Sent Dec 28", "Failed", "No email on file", or "Sent Dec 28. A later try: failed". No email addresses.
- Button: **Send spraying notice**, or **Send spraying notice again**. Under it: "Goes to every farm sprayed on the job. This does not email the invoice."

The window: "This emails 2 farms sprayed on job {number}, the whole job: {farm} (sprayed Dec 28), {farm} (sprayed Dec 26). [Already emailed by the last try, so only recorded: {farm} (sprayed Dec 28).] [No email on file, so only recorded: {farm} (sprayed Dec 26).] [No spray day is on record for {farm}; Dec 26 is used.] [The farm billed on this invoice, {farm}, is not on this list. Check who should be told before you send.] [Already told: {farm} ({day}). They get it a second time.] [An earlier try to {farm} is marked Failed, but its email may have gone out. Check with them first.] This does not email the invoice." Two farms with one name show their account numbers, also in the warnings. The window sits with the page's other windows, not in the side column: that column is a layer of its own, and the main column took the click. The Failed warning comes from any earlier Failed line that had an address, whatever came later.

From the press until the send has ended the window stays open and cannot be closed: "Checking previous notices…", then "Sending… Keep this page open until it is done." It blocks the page beneath it, so nothing on the invoice or job can be changed meanwhile and unsaved edits stay. Every wait has a limit: 20 seconds for a check, 30 for saving the list, 45 for each email (the service itself may take 30), 10 for each marking. A credit lookup that comes back while a window is open does not open its own; it asks to click again.

The job page keeps its button names. Its window has the same list and warnings, plus "This job already has post-notifications sent to {n} customers", which counts customers, not sends.

## No accidental second email

- **One log.** Both pages read `job_notifications` by job, so a notice sent from either shows on the other, and "Send Proof" counts too.
- **Two fresh looks, on both pages.** At the button, and again at Send, the page reads the job, the list of farms with their days, the whole log and the wording in Settings, and on the invoice also the invoice. Something the window rests on changed: nothing is sent, and the window comes back with "Nothing was sent yet: the farms or their spray days changed. Check the new list.", or "something changed while this window was open" when it was something else. What was compared is what is sent. The invoice or job no longer takes a notice: the window closes and the page says so. A read that fails sends nothing. After the last read the page checks that it is still open; if not, nothing is recorded.
- **A third look before each email:** the list and the log, as the farms-and-days contract says. A stop names who was not tried and brings the window back. Somebody else's line that goes from Failed to Sent stops it like a new line. When the window cannot come back, the log is read again all the same, and after an email went out nothing says "Nothing was sent".
- **How each email ended is kept apart,** with the farm's name:
  - Refused: "The email service would not send to {farm}. Call them, or fix it and press Send again on this page." This is also what a farm without an invoice gets on a job with several.
  - No definite answer: "We could not confirm the email to {farm}. It may have gone out. Check with them before sending again."
  - Out but not marked as sent: only the marking is tried again, twice. Still not: "The email went out to {farm} but could not be recorded as sent. Press Send again on this page to record it; they will not be emailed twice." That press only marks; the email service is not asked, so a corrected address cannot stand in the way. If the list or the wording changed meanwhile, the new try takes these farms along: it marks the old line first, does not email them again, and marks their line in the new list as sent with the neutral text. The window says so. A farm whose own day or wording changed is the exception: it gets an ordinary new email, and the window says it was told before. So does a farm whose earlier text is not known here (the email service only said it had already gone out): accepted.
  - Emailed by an earlier press: "{n} had already been emailed by the earlier try and got no second one." A farm whose line this try already marked sent is not given to the email service again.
  - After the person left the page, no message speaks of "this page". It says: "Open the job or its invoice and check the notice list before sending again."
- **Retry key.** Kept after a failure or a lost answer. Replaced after a clean send, when no customer has an email, when the list, the days or the wording changed, and after 20 hours (the server forgets it after 24). It belongs to the person and the job, and lives in the page. Leaving the page drops it.
- **An open try** is known by its key in the log. "The last try from this page did not finish. This finishes it for {farms}; anyone that try already emailed is not emailed again. If you changed an email address, reload the page first." Only those rows get that promise. Any other send, or possible send, is warned about as always. If the first request was never saved there is nothing to finish, and the window is the ordinary one.
- **The list, a day or the wording changed between two tries:** the old try is let go, and the window is that of a new one, with who was already told. Emails still to be marked go along (above). Should the server still refuse the key (`IDEMPOTENCY_INTENT_MISMATCH`): "Nothing more was sent: the list or the wording changed since the last try. Press Send again to see the new list and who was already told."
- **Leaving during a send.** The search window (Ctrl+K) can still open over the window that blocks the page. Going somewhere else that way is leaving the page, which is handled below.
- **Late answers.** Another invoice or job closes the window. A running send finishes by itself and its message names its job. Older reads change nothing. The log is read again after every try, also after a lost answer.
- **Page switched off meanwhile.** Only with **both** Job Schedule and Field Invoices off is the notice refused; with one still on it goes out. Refused before it is recorded: nothing is sent. Refused between two emails: the emails already out stay out, the rest are not started, and the message counts each group. An email past the check when the page goes off still goes out, and may then stay marked Failed.
- **Accepted:** two people pressing Send within the same second or two can both send. Only the server could stop that.

## Shared code

- `src/hooks/useJobNoticeLog.ts`: the log on screen, read whole or not at all.
- `src/hooks/useJobPostNotice.ts`: look, ask, look again, send, and the key.
- `src/lib/jobPostNotice.ts`: the reads, one try, and what to say about it.
- `src/hooks/useInvoiceNotice.ts` and `src/components/invoices/InvoiceJobNotice.tsx`: the invoice's side. The words are in `postNotification.ts`.
- `JobDetail.tsx` uses the first two. Its save-first refusal stays, and its check that a tank-stock job still has the day and customer on screen (`savedJobStillShown`) stays just before the notice is recorded. The notice before spraying is unchanged but for the shared log. "Send Proof": the farms-and-days contract.

## Proof

- **Unit and page tests:** `jobPostNotice.test.ts`, `postNotification.test.ts`, `useJobPostNotice.test.tsx`, `InvoiceDetail.sprayingNotice.test.tsx`, `JobDetail.completeDialog.test.tsx`. Each new protection was taken out in turn and a test failed.
- **Browser walk,** `scripts/local-app/e2e/notice-from-invoice.spec.ts`, invented data, signed in as a rep with Job Schedule off. **2026-12-29:** 10 of 10 passed at `7be5a5930a`, in the combined version. It covers: both farms from one invoice and the job page after it; a notice from the job page while the invoice window is open; the days and an address changed between the look and Send, and a database without the list; a lost answer, and a failed marking with the address corrected after it; the day corrected after a lost answer; an email that went out without an answer while another farm was refused, then finished with the same key; no clear answer, no invoice and another address from the email service; one farm and every farm at 0 acres; a correction, a cancelled invoice, a blend ticket invoice and a job ended unsprayed; both pages switched off; widths 360, 820 and 1440; the invoice row unchanged. `sprayed-day-emails.spec.ts` (2 of 2 there) covers a tank-stock job with two farms and two days, from the job page, from an invoice and with "Send Proof".
- **No real email.** The local copy runs no Edge Functions (`scripts/local-app/README.md`), and the walk catches every `send-email` request in the browser and answers a repeated key as the real function does. So it cannot show the function's own answers. The page checks have Deno tests (`send_email_test.ts`); the refusal of a second send is read from the code.

## Landing

1. `20270504130000`, `20270506200000` and then `send-email` go live as their own contracts say, and are seen working. Without the first, farms sprayed at 0 acres are told too. Without the other two, a switched-off page is not refused.
2. The farms-and-days migration, `20270507010000`. Until it is live these screens send nothing, from either page.
3. Then this, the screens of both pieces, with or after the combined field work. Reload pages that were open before: an old page names the job's last day to every farm. `JobDetail.tsx` is on the Sol list. Undo: revert the change; no data to undo.

## Risks and limits

- **Older limit, both pages:** on a job with two or more invoices, `send-email` refuses a grower who has no active invoice (`index.ts` 520-549), for example one with nothing to pay. After a set is sent back, everyone is refused until it is billed again. The log says Failed and the result names the farm. Accepted for now. Changing it needs the email service.

## Questions for Mason

1. One press from one grower's invoice emails every sprayed grower on the job. **Recommended: yes**, as on the job page, and the window says so. Telling only that grower needs a database change.

The build follows the recommendation unless he says otherwise.

## Challenge

gpt-6.3-astra, 2026-12-29, read at `006d72389b`: 27 findings (4 BLOCKER, 9 HIGH, 9 MED, 5 LOW), verdict "build after fixes". "Follow-up" means the farms-and-days piece, except 5 and 16: the first is narrowed there, the second is under "Risks and limits". The scope stayed screens only.

1. Who is told can differ from who is billed: follow-up, to land before or with this.
2. The invoice is not checked by the server: the screen re-reads it at the button and at Send. On the server the notice is about the job, by the agreed job-level rule; a bill cancelled in the last second does not make the spraying untrue.
3. Sent but shown as failed: fixed on both pages; only the marking is retried, and the message is truthful.
4. Two people at once: narrowed to the same second or two by the look at Send; the rest is accepted, as today.
5. Eligibility is not checked again at the email: follow-up, needs the server.
6. Old records without field acres: follow-up.
7. One day for every farm: follow-up.
8. The job page sent from an old log: fixed, both looks are in the shared code.
9. A changed text refuses the retry: the key rules stay; the message now says it.
10. A partial send looks like a re-send: the key rules stay; the window says it finishes the last try.
11. Page-off lines were wrong: corrected above; no further email starts after a page refusal.
12. An invoice-only rep tells the whole job: accepted, the rule is job-level (Job Schedule or Field Invoices); the window says so.
13. Mixed jobs and keys: the window, key and running send belong to the person, job and record; older reads are ignored.
14. Split drafts: the table now excludes them; they open in Split Billing.
15. Deleted invoices and blend tickets: checked explicitly, with a list of allowed statuses.
16. $0 split invoices and growers without an invoice: follow-up.
17. Sends counted as customers: distinct customers now; an earlier send and a later failure are shown apart.
18. Names before sending: already-told farms are named; a list of who will be told needs a server answer, follow-up.
19. The tank-stock changed-elsewhere check: kept at its point; the window also closes when the job is found changed.
20. The first log row carries the main customer's name: follow-up.
21. Save, Void and others during a send: they wait; progress and key are kept above the card.
22. A log read cut short: read whole with the server's count, or treated as unread.
23. The card hidden with Related: it has its own place and condition.
24. Plain words on the invoice: done; the job page keeps its labels.
25. The loading and failed states: worded as proposed.
26. `success` and `deduplicated` were ignored: both are read, and recovered emails are reported apart.
27. Old references: refreshed, Mason's answer recorded in the page contract, landing order corrected.

### Review of the build

At `ecd20c404d`, 2026-12-29: gpt-6.3-astra, 18 findings (1 HIGH, 14 MED, 3 LOW), and a security read, 12 findings (3 MED, 9 LOW).

- **Farms-and-days piece:** the wrong farm, one day for all, the list read again before each email, old records without acres, neutral saved text.
- **Accepted:** a farm without its own invoice is refused by the email service; the result names it.
- **Fixed here:** all others, as described above.
- **Follow-up:** the leftovers are on Mason's private findings list.

Second look at `f596536cd5`, 2026-12-29: gpt-6.3-astra, 18 findings (2 HIGH, 12 MED, 4 LOW).

- **1, 2, 3, 4, 6, 15:** solved by the farms-and-days screens, now built in.
- **Fixed:** 5 a farm already told is left alone; 7 the page must still be open after the last read; 8 no "this page" after leaving; 9 an older Failed email stays warned about; 10 time limit on the card's reads; 11 no old list after a refresh that failed; 12 an answer without a list is not an empty log; 14 email addresses are blanked in error reports; 16 farms named; 17, 18 the walk.
- **Declined, 13:** the search window can still open during a send; leaving that way is leaving the page.

Third look at `4f41ba29ff`, 2026-12-29: gpt-6.3-astra, 18 findings (1 HIGH, 10 MED, 7 LOW), and the first browser run.

- **1** a new owner is told instead of the farm that was billed: accepted before; the invoice's window now warns.
- **2** pages open across the change: a line under "Landing".
- **3, 4, 5, 10** "Send Proof" retries: fixed, see the farms-and-days contract. Of 5, one case is a follow-up.
- **Fixed:** 6 emails still to be marked go along with a new try; 7 a line that turns Sent; 8 no "Nothing was sent" after an email went out; 9 the log is read again after every stop; 11 more kinds of address are blanked; 12 the job number as read; 13 account numbers in the warnings; 14 the day of a farm without an email; 15, 16, 17 the walks; 18 the changelog.
- **Browser run:** the window moved out of the side column.

Fourth look at `edbb6643f2`, 2026-12-29: gpt-6.3-astra, 16 findings (1 HIGH, 12 MED, 3 LOW).

- **1** a new owner is told: stays as decided; the owner is being asked.
- **2** a farm is left alone only when its email said the same day and wording; **5** "Send Proof" looks again before every email; **7** its preview closes when nobody on the first list is told any more; **8** an empty list ends a try with nothing to mark; **9** another saved list always opens the new list; **10** a farm told by an earlier press is not called untried; **11** the billed farm's name and account number are part of what is confirmed; **13** addresses are blanked first and whole; **15** farms are counted, not lines; **16** the contract's claim corrected: fixed.
- **3, 4, 6** "Send Proof" does not see a field change while farms and days stay the same: accepted, one follow-up.
- **12** pages open across the change: reload them, "Landing". **14** farms with one name: accepted, farms-and-days contract.
- **Browser walk at `edbb6643f2`:** `sprayed-day-emails.spec.ts` 2 of 2, `notice-from-invoice.spec.ts` 9 of 10. The tenth switched the pages off while the window was still reading; it now waits for the list. At `7be5a5930a`, in the combined version: 12 of 12.

Fifth look, only at `7be5a5930a`, 2026-12-29: gpt-6.3-astra, 7 findings (5 MED, 2 LOW).

- **1** an unknown earlier text gives a new email with the warning: accepted, above.
- **Fixed:** a line that turned Sent in the last look is left alone; a farm that has only an outdated email does not count as reached; emails taken along are judged again before Send; blanking an address stops at the next parameter; a test fixture; the wording about the walk.

### The move onto `Dev`, 2027-01-01

Security and correctness review by Claude Opus at `da3f63bb5d`: 0 BLOCKER, 0 HIGH, 1 MED, 12 LOW.

- **MED, fixed:** "Send Proof" promised that nobody is emailed twice, and then started a new try when the list changed. An email that is out but not recorded is now recorded first, and the press stops there when its try is gone.
- **Fixed:** a page switched off during "Send Proof" says so; the window cannot open on a job page that is already locked; an invoice address in capitals shows the card; the worker protection notice counts a farm it cannot name; a press that only records is not logged as another send; the lost note and the changelog.
- **Accepted:** a farm skipped because none of its fields can be shown keeps a Failed line, so a later window warns about it. That is one call too many, never one email too many.
- **Luna (gpt-6-luna), same head: 0 BLOCKER, 0 HIGH, 5 MED, 1 LOW.** Fixed: each step of "Send Proof" has the shared notice's time limits; an email without a clear answer is said to be unclear, not failed; the first read of the notice list has a limit too; the unrecorded email above. Accepted: a try that was partly sent is finished with the fields it was saved with, so a field given to a farm in between is not in that email (the office can send again). Refuted: two farms with exactly the same name are one name on the worker protection notice; that is what its test asks for.
- **Older than this work, on the private findings list:** "Send Proof" does not read the log again while its preview is open, its preview shows one day for the whole job, and it lists the whole job's products to every farm.
