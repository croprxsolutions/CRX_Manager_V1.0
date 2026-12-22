# Behavior contract: a split invoice save whose reply was lost (#2912)

First read at 0da5c28ddc; read again on the Cancel draft branch with its database rule (#4430, `20270501110000`). Screen only: this change adds no migration of its own. It replaces a first attempt that was never pushed.

## Facts
- The page learns a saved split's id only from the reply. If the reply is lost and a line is then corrected, the server refuses
  the changed request under the used key (`IDEMPOTENCY_PAYLOAD_CONFLICT`) without saying what it stored.
- The original request under the same key returns the first save's receipt and writes nothing. Receipts last 24 hours; after that
  the same key would save again.
- One save gives its billing lines and every invoice in the split one same time. A later edit, post, void or cancel changes that.
- A saved split's job can never change, and a job that was ever on a split can never go on another, even after a cancel.
- Reps read their own invoices, deleted ones too, so a rep's page can see that an admin cancelled the draft.
- The server saves an existing split again only while every invoice in it is an open draft (`SPLIT_DRAFT_CLOSED`, #4430). It looks for the
  key first, so a finished save still gets its receipt, and "closed" also says that none of this key's saves was ever kept.
- A save takes no expected version, so the server cannot refuse one because the draft changed.

## Decided (Mason, 2026-12-22)
- A draft without a job is never overwritten. Staff are told to have an admin cancel it and start again.
- A leftover draft without a job is left unposted.

## Outcome and files
The page never guesses what a lost save did and never leaves staff without a next step. Who may save, prices, amounts and
posting do not change. Files: `src/components/field-invoices/useSplitSave.ts` (new), the editor page, tests, docs.

## Behavior
1. **Unchanged retry:** same key, same request, first answer. It says saved only when the draft is exactly as that save
   left it. If it was changed, partly or fully cancelled, posted (also when unposted again) or can't be read, the page says so and
   rules 3 and 4 apply. Once it has confirmed an untouched draft, correcting it and pressing Re-save is ordinary editing, with or
   without a job: "never overwritten" is about a draft whose save is still unsettled, and about different work.
2. **Changed after a lost reply:** the page sends the new request under the same key. If the first one never arrived, this simply
   saves. If the server says the key was used, the page asks for the receipt with the original request, and only then acts.
3. **The first draft has no job:** nothing is written, whatever is on the screen. The page names the invoices, says not to post
   them, says an admin can remove them with Cancel draft, and links to that split in a new tab, so the typed lines stay.
   **Starting again without retyping:** press Save on the same page. The page looks at the first draft on every press, and once all
   of it is cancelled or voided it saves a new split under a new key. Until then it writes nothing, even if the first lines are typed
   back. This also covers a re-save of a job-less draft whose reply was lost, whether or
   not it arrived: once an admin has cancelled the draft, one press starts the new split, with or without a changed line.
4. **The first draft has the same job:** the save goes onto that draft, only if it is exactly as its last save left it. If it was
   edited or partly cancelled, nothing is written; the page links to it and says how to get missing corrections billed: cancel it, then
   bill the job as a regular field invoice, because it can't go on a split again. If it was posted, the page says not to bill it again. If all of it was cancelled, the page says the
   job can only be billed as a regular field invoice now.
5. **A different job, or the job cleared:** nothing is written. The page explains the two ways on: go back to the first job (one
   button, because the job search no longer lists it) and correct that draft, or reload and start a new split. It warns against
   cancelling the first draft, because its job could never go on a split again.
6. **An ordinary re-save of a closed split, with nothing unanswered,** is refused by the server, and the page says what #4430 says: which
   invoices closed it and what to do next.
7. **Anything else the server refuses** shows as today and changes nothing the page remembers; the note about an unanswered
   save, or the found draft's invoice numbers, stays on the page.

## Failure and timing
- **No answer, or 30 seconds without one:** the page says the save may have gone through and to press Save again before leaving.
- **The receipt or the first draft cannot be read:** nothing is written, the page says so, and Save tries again.
- **The second save's reply is lost too:** the same rules apply again.
- **A receipt older than 20 hours is never asked for,** by either the clock or the page's own timer. The page points to Field Invoices.
- **Cancel draft** (#4430) also stops waiting after 30 seconds and says it isn't known yet; pressing again sends the same request.
- **Double click:** one request.
- **Two people:** no screen lets a second person re-save a split. An edit, post or cancel by another person is found by the check.
- **Leaving the page during a save, or with one unanswered:** one general note says it may have been saved and to look in Field
  Invoices first. If the answer is already in, the note says saved or refused instead. It stays until closed, gives invoice numbers only when the draft was found, and nothing is said later on another page. A check still running then writes nothing more.
- **`/split-billing/new`, each saved split and each signed-in person get their own page,** so one split's answer or memory cannot reach the next.

## Accepted limits
- **The leftover can still be posted by mistake.** Nothing locks it: the instruction and the Cancel draft button are the
  protection. Mason knows (2026-12-22).
- **Reloading or closing the tab forgets the attempt.** The page asks staff to press Save again first. Nothing is stored for it.
- **An edit in the moment between the check and the save is not seen,** exactly as in today's ordinary re-save. A cancel, void or post in
  that moment is: the server refuses the save, and the page looks at the draft again.
- **Ships only with the Cancel draft button (#4430),** which the instruction depends on.
- After an ordinary answered save, Re-save works as today, with or without a job.

## Proof cases
Through the real page on a local database, dropping the reply after the server commits. Invoices, billing sets, jobs and amounts
owed are compared before and after:
- no job: unchanged retry; changed lines; different customers; a job added;
- same job: changed lines; draft edited, posted, cancelled or voided meanwhile; a different job, then back;
- the receipt request fails; the draft check fails; the second reply is lost; the first request never arrived;
- a double click; leaving mid-save; a sales rep's view;
- a lost re-save that arrived or not, cancelled, then Save with and without a changed line;
- the whole way: lost save, instruction, admin cancels, Save starts a new split, posted once.

## Design challenge (Astra, gpt-6.3-astra, high, 2026-12-22)
It read this contract and code excerpts, not the finished code, and returned 48 items. Settled against the code:
- **Corrected here:** an unchanged retry whose draft can't be read (5), a write after leaving (34), a change of signed-in person (18),
  the note lost after a refusal (40), a leftover changed by someone else (23), the release order (45).
- **Already in the design, now stated or tested:** several unanswered saves (1), a second lost save (4), undoing the correction (6),
  a new key and no set id for the new split (7), what the page remembers (8), an empty read (14), posted leftovers (22), the clocks (29).
- **Disproved:** the receipt request is sent only after the server says the key is used, hours before that receipt can expire, so it
  can't save (2). A timed-out request is dropped by the page, so it has no late answer (28). No screen re-saves a split it did
  not make, so equal times mean the last save was this page's (9). A re-save after an answered save is today's ordinary re-save (3).
- **As today, not part of this change:** posting checks, page reads and validation before Save (31-33, 35, 36, 41).

## Open business decisions
None.
