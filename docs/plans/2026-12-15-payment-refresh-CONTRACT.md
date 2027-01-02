# Keep the payment split intact during invoice refresh · #4061

Staging 306af9056959, December 15. Payments retains a draft while reloading the same customer. If that read fails, the invoice rows disappear behind Try again, but the check-match Fill button and Clear remain active. In local Chrome with simulated invoices, a $294 check and $25 on A, Fill B moved the $25 off A and allocated $294 on B while the list was hidden. Retry revealed the changed split. The relevant screen code is unchanged since that observation.

## Behavior

While invoices are loading or the read has failed, use the existing invoicesNotReady condition (PaymentAllocation.tsx 577, 1048–1104, 1263). Hide the entire match hint and disable the allocation Clear button. The other allocation buttons and Apply are already disabled, and individual lines and Undo are unavailable. Preserve the existing draft totals, retry prompt and customer controls. No change to what happens when a user intentionally clears or switches the customer. The readiness rule applies to everyone who can use Payments.

Retry with the same list and balances keeps the split. Show a match only if the refreshed data still qualifies. A changed invoice list continues to discard the old split and warn the user. The current request counter ignores superseded replies. Retain current handling of failed discount lookups and payment retries. No new state, parsing or server dependency. No new save, date, discount, eligibility, authority or money rule. Existing allocate_payment validates eligible invoice balances and totals (20270429001200_check_receipt_scope_and_binding.sql 318–382 and 405–455). This concerns unsaved edits only.

## Proof

Fail a component test first. Use invoice A without a discount and B with a $300 balance and $6 offer. On a $294 check allocate $25 to A. Re-select the same customer and fail the invoice read. Verify there is no Fill B hint, the split cannot be cleared and Apply remains disabled. Start Retry and check that the same controls stay unavailable until the read completes. Confirm A keeps $25, B is empty, Fill B appears again and works, and no payment is sent. Check normal refresh, changed list and loading behavior. Repeat the failure and recovery locally in Chrome with invented invoices at phone and desktop widths. No live payment.

Only src/pages/PaymentAllocation.tsx and src/pages/PaymentAllocation.earlyPay.test.tsx change. Sol review required. Reverting the UI and test together restores the previous behavior. No historical records to change.
