# Purchase order editor and unit cost correction

Issues #4177, #4178, #4179, #4182, #4166 and #4206. Screen only: no database change.

## Facts (read at origin/staging, 2026-12-21)

- Correct Unit Cost (`handleSaveCosts` in `src/pages/PurchaseOrderDetail.tsx`) prefills every line with its saved cost. A line
  whose box is empty is skipped without a word, and a half-typed number such as `2e` reads as empty in a number box. With two
  edited lines, one unfinished, the finished line is saved, the dialog closes and the message says "Unit cost saved". With only
  the unfinished line edited, the dialog just closes.
- The server (`set_purchase_order_item_costs`, newest body in `20270223100000`) saves every line it is sent or none, checks the
  admin, the expected old cost and product of each line, whole cents, the reason for received lines, the closed-short rule and
  the vendor-bill limit. It returns `lines_changed` and `lines_confirmed`, and a retry with the same key returns the first result.
  It cannot know about a line the screen left out.
- Edit PO and Correct Unit Cost keep their fields and Close button live while a save is pending. The late success closes
  whatever is open then, dropping later typing. Controls come back before the order has been read again.
- Edit PO already refuses blank or malformed costs. Leaving `2e` in the box and typing `15` makes `2e15`.
- The Edit PO product search cancels its timer but not a request already sent, so an older answer can replace a newer one.

## Behavior contract

**Outcome.** A cost correction either accounts for every line shown or saves nothing. The message says how many lines the server
saved. An editor never loses typing to an earlier save, and controls return only when the page shows the saved order.

**Authority.** Unchanged: active admins correct costs; admins and sales reps edit; those two plus Office submit and cancel. The
server derives the actor and checks everything it checks today. No new object, permission or automatic record change.

1. **Correct Unit Cost.** Every line in the dialog needs a plain dollar amount with at most two decimals. An empty, unfinished,
   negative or over-precise box on any line stops the whole save before any request, names the line and its product, shows its
   saved cost, focuses the box and leaves all typing in place. The box itself stays marked until it is finished. The box keeps the exact text typed (a text box with a decimal
   keyboard, as New PO already uses). Zero stays valid. Lines left as they were are not sent, except an Unconfirmed line, which is
   confirmed as before. The box is named before a missing reason is. If no cost differs, the screen says nothing was saved.
   Close discards; reopening starts from the saved costs.
2. **Message.** Counts come from the server's answer: "Unit cost saved for 2 lines", with "1 line confirmed" added when that also
   happened, or "Unit cost confirmed for 1 line". If another admin had already
   confirmed the same costs, it says nothing changed. A cost someone else changed is refused as stale (KI-197), even to the same value.
   After a retry the counts describe the first attempt, and the page shows the current costs.
3. **While a save is pending** (Edit PO, Correct Unit Cost, Cancel PO): fields and Close are locked, as Close Short already
   does, and the page buttons that open an editor or change the order are locked too. On success the dialog closes and the
   controls stay locked until the order has been read again, whatever status it then has. If that read fails, the page shows its
   existing "could not be loaded" state. On an error or lost reply the dialog, its typing and its retry key stay, except the two
   existing cases: a key bound to a different request is retired, and a cost changed by someone else closes the dialog and
   reloads the order (KI-197).
4. **Leaving the page** or moving to another order while a save is pending: the late answer never closes or changes the
   other order's dialogs, and that order's change buttons wait for it. The database outcome is unchanged. Moving to another order
   closes every dialog that would act on the order (edit, cost, cancel, close short, reverse). No new reversal can be opened while
   one is pending.
5. **Edit PO unit cost.** Leaving an unfinished number clears it, as ordered quantity already does, so the corrected amount
   stands alone. Blank is still refused at save. Received lines stay locked.
   **Switched product (Mason, 2026-12-22).** Choosing a different product on an unreceived line clears an admin's cost box, so a
   new cost must be typed before the order saves. The refusal names the line. Choosing the same product keeps the cost; switching
   away and back does not restore it. Quantity and other lines stay. New PO already uses the chosen product's own cost, and the
   database already sets the catalog cost when a sales rep switches a product.
6. **Product search.** Only the answer for the open row and current text may show. Changing row or text, choosing, or closing
   drops the earlier answer and its error message.
7. **Cancel PO reason** clears when the dialog closes without cancelling.
8. **Submit** stays locked until the order's current status shows.

**Two admins at once.** Unchanged: the server refuses a sent line whose cost or product no longer matches what the screen loaded.
It does not compare lines that were not sent. Two people using Edit PO at once is #2681. **Existing rows.** No
conversion. A tab opened before the release keeps the old behavior until it reloads. **Rollback.** Revert the screen change; costs
already saved stay and are corrected the normal way. **Downstream.** The PO total, cost history and vendor-bill limit use the same
server writer and the same per-line request as today.

## Proof cases

- When two costs are edited and one is empty or `2e`, then no request is sent, both boxes keep their text and the unfinished line
  is named. After it is corrected, one request carries both lines and the message says 2 lines. Database: both costs and the
  PO total match. (Unit test and local browser with the local database.)
- When only an emptied box differs, then the dialog stays open and nothing is sent.
- When a cost has three decimals or is negative, then nothing is sent. When it is `0`, it is saved as $0.
- When a cost save fails, then the dialog and typing stay, and retrying unchanged sends the same key.
- When a cost or order save is pending, then the fields, Close and Escape do nothing; after success a reopened editor shows the
  saved values.
- When an order save is pending and staff open another order, then the late answer leaves that order's editor open.
- When an older product search answers last, or fails last, then only the newer row's results show and no error appears.
- When `2e` is left in an Edit PO cost and `15` is typed, then $15.00 is saved.
- When an admin switches a line's product, then its cost is blank, saving is refused by line name and nothing is sent; after a new
  cost is typed, one save stores the new product and cost, the other lines and the matching total.
- When Cancel PO is closed with a typed reason and reopened, then the reason is empty.
- When Submit succeeds and the order read is slow, then Submit, Edit and Cancel stay locked until Submitted shows.

## Design challenge

One GPT-6.3 Astra (high) challenge, 2026-12-21, covered this contract and the receiving one. Adopted: the wording above for stale
and rejected retries, equal saves by two admins, a no-change save, the hidden unfinished-cost message, and closing every order
dialog on a move. Declined as unchanged by this work: server permission, trigger, vendor-bill and replay behavior already proven in
their own contracts, and changing which numeric formats are accepted.

## Open business decisions

None. An emptied box being refused instead of skipped keeps today's rule that Edit PO and New PO already follow.
