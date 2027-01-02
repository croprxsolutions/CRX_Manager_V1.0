# Invoice posting follow-ups: behavior contract

Read at `origin/Dev` 7bc6211793 (2027-01-02). Follows `2027-01-02-split-post-names-every-payer-CONTRACT.md` (PR 4890). Screens only: who may
post, what posts, every amount and every database rule stay as they are. No migration.

## 1. Outcome and authority

1. **Credit limit warning on every screen that posts** (Mason, 2027-01-02: "Yes, all five"). Only `InvoiceDetail.tsx` warned. Five others did
   not: the Invoices list (`Invoices.tsx`), the sale page (`OrderDetail.tsx`), the field application invoice (`FieldApplicationInvoice.tsx`), the
   unposted field invoices list (`FieldInvoicesUnpostedPanel.tsx`) and Office Cockpit's post all clean (`OfficeCockpit.tsx`). Each now runs
   `creditPostWarning` (the existing `creditPayers` and `evaluateCreditLimit`) when Post is pressed. The post question names every customer over,
   with the limit and the amount over, and the button reads "Post ... anyway". A split counts every payer it posts, also ones a filter hides. A
   limit that cannot be read opens no question and posts nothing, and the message says whose. The invoice page keeps its own banner.
2. **Split Billing counts a saved invoice once.** `creditFinding` in `splitGroupPostChecks.ts` added the saved amount to an exposure that already
   includes drafts. It now passes `alreadyInExposure: true`. Only that file changes.
3. **A sale split by field that cannot post says why.** `SPLIT_INVOICE_GROUP_PROVENANCE_REQUIRED` gets plain words in `describePostInvoiceBlock`.
   The refusal stays. The database raises it when an invoice of the split was deleted or changed. The message stays until it is closed. The way out they give was tried on the Dev site first (see Proof).
4. **Lost reply on the invoice page.** When a post fails or its reply is lost, and when a split turns out to have changed, the page reads what the
   invoice (or every member of its split) is now. If nothing can still post, it says so (already posted, voided, cancelled or deleted) and
   reloads. A normal post reads nothing extra.
5. **Cancelled draft on the sale page.** Only posted, overdue and paid count as already posted. A voided, cancelled or deleted draft is named as
   not posted. Other sales' drafts still post. A split with a live draft left goes to the server, which posts all of it or none.

## 2. State and failure

- **The status read fails:** the sale page posts nothing for that invoice and says so; the invoice page shows the refusal it already has.
- **Double click, retry, two users:** the server's version check and retry keys are unchanged and still decide. Every new read is advice only. An
  unknown status is never called posted: the post itself gives the answer.
- **The question belongs to what was checked.** The unposted list and Office Cockpit now bind it to the invoices and versions it was opened for, as
  the other three already did. If they changed, Post stops and says so.
- **A negative invoice never cancels out a positive one.** The exposure counts a credit as nothing, so an invoice of $0 or less is left out of the
  check instead of being subtracted. An amount that is not whole cents fails the check.
- **Something changes after the credit check:** a snapshot, as on the invoice page. The server still refuses a changed invoice.
- **Older open tabs** post without the new warning until they reload.
- **Who sees what:** `customer_credit_exposure` already answers for every role that may post (admin, sales rep, office).
- **Undo:** revert the PR. Nothing new is stored.

## 3. Delivery

One screen PR into `Dev`. Any release order works.

## 4. Proof cases

1. When a payer is over their limit, then each of the five screens names them before anything posts, and Post anyway posts.
2. When several selected invoices put two payers over, then one question names both, including an unticked payer of a split.
3. When a limit cannot be read, then no question opens and nothing posts.
4. When a saved invoice brings a payer exactly to the limit, then there is no warning; one cent over, then there is one.
5. When one draft of a sale split by field was deleted, then Post says so and what to do, and doing it bills every share again.
6. When the post committed but its reply was lost, then the page says it is already posted.
7. When a draft was cancelled, voided or deleted after the sale page loaded, then it is never called posted, and the others still post.

**Case 5, tried on the Dev site before the words were written (2027-01-02, test data):** a delivered $61.98 sale split 50/50. With one draft
deleted, Post was refused with the raw code. With the other draft deleted too, the sale page offered Create split invoices, which made both
$30.99 drafts again.

## Challenge

Astra (`gpt-6.3-astra`, high), cold, 2027-01-02: 74 findings. Mason asked for it as a second opinion too. How they were settled:

- **Changed the contract:** the warning moved from a banner after the question into the question itself, which removes a reusable override (12, 13,
  14, 20); hidden split payers are checked (2); negative and malformed amounts (3, 6); payer names kept (10); whose limit is unreadable (22); checks
  in batches of ten (23); review binding on two more screens (25, 27, 28); the recovery words waited for proof (40 to 48); the status is read after
  an uncertain result, not before every post (50, 53, 54, 57); mixed outcomes named one by one (55, 58, 61, 62, 65).
- **Settled by the database:** customer, number and total can never be blank on an invoice (4, 5); versions, locks and retry keys already stop a
  double post (49, 52, 56); office may post and may read exposure (32, 36); another rep's invoice is refused by the server (34, 35).
- **Accepted as it is:** the warning is a snapshot and a screen rule (19, 39); older tabs (69); reverting does not unpost (68); no new audit row (73).
- **Left alone, older and outside these five:** batch summaries that show three failures (66), and the invoice page's own banner flow (16).

## Code review findings not fixed

- The credit warning shows a rep the customer's whole open balance. Older: the invoice page and its database function already did.
- After a lost reply, the other posting screens still say the post failed. Older; trying again is safe because the retry key is kept.
- A long list of customers over their limits is one paragraph. The question scrolls and its buttons stay in reach.
- A credit message can show after the user left the list. It names the customer and says nothing was posted.
- A split with one invoice voided (not deleted) and others still draft is refused with "reload it". Older; not seen on a real screen.

- An amount above about 70 trillion dollars could show one cent off. No customer or limit comes near it.
- The same failure can leave more than one notice when Post is pressed again without doing what it says. Each can be closed. Merging them
  belongs in the shared notice code, not here.

## Business decisions

None open. Settled: all five screens warn in the post question, and staff can post anyway (Mason, 2027-01-02, after Astra's opinion).
