# Behavior contract: Cancel draft on a saved split invoice (#4430)

Read at commit d4b20cc9eb (origin/staging). Screen only, no migration.

## Outcome and authority
- An admin cancels every invoice of one saved, unposted split from `/split-billing/:id`, with a reason and a confirmation. Sales reps can open the page but get no button; office users cannot open it. The server refuses both.
- Not offered on `/split-billing/new`, on a posted split, or when any member is posted.
- Files: `CancelSplitDraft.tsx`, `splitDraftMembers.ts`, `splitMembersRead.ts` and `useHeadingFocusAfterReload.ts` (new), small edits in `FieldAppSplitInvoiceEditor.tsx`, tests, docs.

## Which server function

| Function | Takes a split draft? | All members together? | A member posted just before the call |
|---|---|---|---|
| `void_invoice`, one per member | Yes, status `cancelled` with the reason | No, one transaction each | **Voided.** It takes no expected status or version |
| `void_invoice_group` | No: `INVOICE_GROUP_PROVENANCE_REQUIRED` | Yes | Refused |
| `batch_void_invoices` | No: skips drafts and returns 0 | Yes | **Voided** |
| `delete_invoices` | Yes | Yes | Skipped, left posted |

Each row was run on a local database (rolled back) as well as read in the code.

**Chosen: one `delete_invoices` call.** It is the only one that takes all members together and cannot touch a posted invoice. The single field invoice's Delete already uses it. What it does:
- Invoices: `deleted_at` is set and the status stays `draft`, so they leave every list, including the Cancelled filter.
- Billing set and lines: unchanged, kept as history.
- Job: back to `completed`, unlinked. Pending commissions: cancelled at $0. It refuses if one is in an active payout batch.
- Audit: one `invoice_deleted` row per invoice (who, when, amount). It has no reason field, so the page writes the reason to the activity feed: one entry per invoice, under that invoice's customer, naming no other customer's invoice. It shows on the Customer page's Timeline.

## State, failure and timing
- **Rule:** this button never cancels a posted invoice. The page reads the split again just before the call; the server skips posted invoices whatever the page thinks.
- **Half done:** not possible from this button's one transaction. A split can still be half removed another way. The page then says so, blocks Post, and Cancel draft takes the rest.
- **Posted, edited or cancelled in another window:** nothing is sent; the page says why and reloads.
- **Double click:** one request.
- **Lost reply:** the dialog stays open and keeps saying we don't know yet, until the server gives an answer. Until then no message says that nothing was cancelled, including when a later check or retry fails. Pressing again sends the same key: the server returns the first answer, or does the work if it never arrived. The retry asks for that first answer only when every one of its invoices is deleted. In any other state the usual check applies: a split posted, voided or changed meanwhile is left alone and the page reloads.
- **Leaving the page meanwhile:** the message names the split's invoices and points at the Field Invoices list, never at a button that is gone. After a lost reply it stays until dismissed.
- **A New split page left open elsewhere:** Re-save first reads the split. If any invoice in it was cancelled, voided, deleted or posted, or the read fails, nothing is sent. The page names the invoices, says what to do next and keeps the typed lines.
- **New opened from a saved split** (the menu link): starts empty. Before, it kept that split's identity and would have saved over it.
- **While a cancel is running:** Post is off.
- **Signed out before the answer:** no message is shown, because the messages name invoices.
- **A payer added in the last moment:** the page reads the split again after the cancel and names what is left, instead of a plain success.
- **Reason not saved:** the page says the split was cancelled and names each invoice whose reason was not kept.
- **Only some cancelled** (one was posted or removed in the last moment): the answer does not say which, so no reason is written for any customer, and the page says so.
- **Posted, voided, then deleted:** the page says Voided, not Cancelled.
- **Undo:** none on screen. To bill the work, start a new invoice.

## The source job
After the cancel the job is `completed`. It can be billed as a regular field invoice. It can never go on another split: the save refuses any job that already has a split billing set (`SPLIT_JOB_ALREADY_BILLED`), whatever happened to that set's invoices. The confirmation says so.

## Proof
`scripts/local-app/e2e/cancel-split-draft.spec.ts`, through the real page on a local database: two and three payers, with and without a job, both roles, double click, lost reply, request that never arrived, posted while the dialog is open, posted between the check and the call, changed or cancelled elsewhere, half-removed split, phone width. Invoices, billing set, job, commissions, audit rows, customers and amounts owed are compared before and after.

## Accepted limits
- An edit in the moment between the page's check and the call is not detected; the edited draft is cancelled. In the same way, a re-save sent at the same instant as a cancel can create the invoices again. Closing both needs a database change: https://github.com/croprxsolutions/CRX_Manager_V1.0/issues/4461
- If the page is closed after a lost reply, the cancel stands but the reason is not recorded.
- After a lost reply, leaving the page and coming back starts a new request. If the first one lands meanwhile, the page says this request cancelled nothing, not that the split is still there, and the first reason is not recorded.
- After a lost reply, the reason on the Timeline is the one typed on the last press. Both are the same admin's.
- The dialog's X looks active while the cancel is running, though it does nothing: the shared reason dialog has no setting for it.
- A split that was posted, emailed and then unposted can be cancelled with no warning about the email. Deleting a single field invoice gives none either.

## Decided (Mason, 2026-12-22)
1. **Drafts with a job keep the button, with the warning** that the job can't go on a split again. It can still be billed as a regular invoice.
2. **Cancelled drafts leave the invoice lists**, as Delete on a single field invoice does.

Recorded in `docs/manual/decision-log.d/2026-12-22-issue4430-cancel-split-draft.md`.
