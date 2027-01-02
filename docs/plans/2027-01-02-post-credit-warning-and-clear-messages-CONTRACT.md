# Invoice posting follow-ups: behavior contract

Read at `origin/Dev` 7bc6211793 (2027-01-02). Follows `2027-01-02-split-post-names-every-payer-CONTRACT.md` (PR 4890). Screens only: who may
post, what posts, every amount and every database rule stay as they are. No migration.

## 1. Outcome and authority

1. **Credit limit warning on every screen that posts.** Today only `InvoiceDetail.tsx` warns. Five others post with no check: the Invoices list
   (`Invoices.tsx`), the sale page (`OrderDetail.tsx`), the field application invoice (`FieldApplicationInvoice.tsx`), the unposted field invoices
   list (`FieldInvoicesUnpostedPanel.tsx`) and Office Cockpit's post all clean (`OfficeCockpit.tsx`). Each would reuse
   `useCreditLimitCheck().checkPayers` and `creditPayers`, run after the post question is confirmed and before the first post, with the same banner.
   Posting several shows one banner naming every payer over. Continue Anyway accepts exactly those warnings; the person then presses Post again.
   A limit that cannot be read stops the whole press, as on the invoice page. **OPEN: see Business decisions.**
2. **Split Billing counts a saved invoice once.** `creditFinding` in `splitGroupPostChecks.ts` adds the saved amount to an exposure that already
   includes drafts. Pass `alreadyInExposure: true`, and total a payer's invoices in the split through `creditPayers`. Only that file changes.
3. **A sale split by field that cannot post says why.** `SPLIT_INVOICE_GROUP_PROVENANCE_REQUIRED` gets plain words in `describePostInvoiceBlock`,
   which every posting screen uses. The refusal stays. The database raises it when any member of the split was deleted, voided, cancelled or no
   longer matches what the sale created, so the words must be true for all of those. Believed fix, to be proved before the words are written:
   an admin deletes the remaining drafts of that split, then the sale page's Create Invoice makes the whole split again.
4. **Lost reply on the invoice page.** The post committed, the reply was lost, the page still shows a draft. Post again then mints a new key and
   sends the old version, so the person reads "changed", not "already posted". Before checking anything else, `openPostConfirm` reads the current
   status of the invoice (or of every live member of its split). If none is still a draft or unposted, it says what it is now (already posted,
   voided or cancelled) and reloads the page. Nothing is sent.
5. **Cancelled draft on the sale page.** `handlePostAllDrafts` treats every status that is not draft or unposted as already posted. It counts only
   posted, overdue and paid as already posted. Voided or cancelled ones are named as not posted, with the reason.

## 2. State and failure

- **The status read fails (4, 5):** the page says the invoice could not be checked and posts nothing.
- **Double click, retry, two users:** the server's version check and retry keys are unchanged and still decide. Every new read is advice only.
- **Something changes after the credit check:** a snapshot, as on the invoice page today. The server still refuses a changed invoice.
- **A batch partly fails:** the posted ones stay posted. Pressing Post again checks the remaining ones afresh.
- **Who sees what:** reads use the person's own access. `customer_credit_exposure` already answers for every role that may post.
- **Undo:** revert the PR. Nothing new is stored.

## 3. Delivery

One screen PR into `Dev`. Any release order works.

## 4. Proof cases

1. When a payer is over their limit, then each screen in item 1 names them and posts nothing; Continue Anyway and Post then posts.
2. When two of several selected invoices put two payers over, then one banner names both and nothing posts.
3. When a limit cannot be read, then nothing posts and there is no Continue Anyway.
4. When a saved Split Billing draft brings a payer exactly to the limit, then there is no warning; one cent over, then there is one.
5. When one draft of a sale split by field was deleted, then Post says so and what to do, and doing it posts every share.
6. When the first post committed but its reply was lost, then Post again says it is already posted and sends nothing.
7. When a draft was cancelled or voided after the sale page loaded, then Post drafts never calls it posted, and the others still post.

## Business decisions

**Item 1 is open.** Mason asked for another agent's opinion first (2027-01-02).
