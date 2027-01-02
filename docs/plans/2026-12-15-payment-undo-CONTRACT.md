# Keep early-pay Undo within the current payment draft · #4052

Staging 1888f6fd1c99, December 15. On Payments, the match prompt can move a $25 allocation from A to B. Clear then blanks both. Entering the discounted amount on B by hand can bring back Undo, which currently restores $25 on A from the abandoned split. Local Chrome with invented invoices confirmed this. PaymentAllocation.tsx 234, 493–495 and 539–557 keep the prior amounts in a ref even when the allocation list is replaced. Only positive allocations enter the payment snapshot (608–612). The server cannot tell which prior edits a person discarded.

## Outcome

Undo can restore only what its Fill replaced within the current unsaved split. Keep the existing fallback for an exact discounted amount entered manually without a Fill history. Undo on that row clears it. No new controls, save behavior, role, payment or discount rules.

- Clear allocations, clearing or changing the customer, a fresh check and any load that discards allocations must discard the saved Fill history. This includes an invoice list changing on refresh and a stale-list refusal. An unchanged refresh that keeps the split also keeps Undo. Late loads cannot clear newer edits. Keep existing request sequencing.
- Successful Auto-Allocate and Pay full balance replace the split and retire prior history. An action refused before changing allocations must leave Undo alone. Editing just the check amount, date or notes does not discard the split.
- An accepted manual change to one row retires its own prior Fill and prevents another row's older Undo from overwriting this row, even if it is now blank. Keep other invoices' independent Undo actions. Preserve normal immediate Undo on both Fill entry points, including a match that temporarily cleared another allocation. Preserve focus and current behavior when no earlier value exists.
- Read and update history synchronously in the same handlers as the allocation changes, outside React state updaters. No new asynchronous work. No payment or credit is recorded by Fill, Clear or Undo. Apply uses the resulting visible split, with existing validation, confirmation, duplicate and retry handling.

## Boundary and proof

Only src/pages/PaymentAllocation.tsx and src/pages/PaymentAllocation.earlyPay.test.tsx. Sol review applies. No change to permissions, queries, money parsing, saved records or the database. Existing allocate_payment checks actor, customer and eligible invoice balances and enforces the total (20270429001200_check_receipt_scope_and_binding.sql 169–548). No historical data correction. Revert the UI and tests together if necessary.

First fail a regression on the original page. Enter a $294 check, $25 on A (no offer) and nothing on B ($300 balance with a $6 offer). B’s row Fill is disabled. Use the unique-match hint to fill B before clearing. Confirm Clear, manual entry of $294 and Undo leave no allocation on either row, with the entire check still unallocated. Cover a fresh customer selection, retained versus replaced lists, both bulk actions and a refused action, later manual edits, both Fill buttons, ordinary Undo and independent invoices. Prove with simulated page tests and Chrome at phone and desktop widths. Inspect draft totals and ensure these actions send no payment. No live save or new server dependency.

Specifically check customer X and return, a change of farm and return, both next-check buttons after a simulated save, a stale-list refusal, a changed list, a retry that keeps an unchanged list, and manually entering the exact discounted amount without history. Any accepted manual edit counts, even when the cents are unchanged. Method and reference edits preserve the split just like notes. Use the existing load counter for late reads. An installed app must refresh after deployment to pick up the change.
