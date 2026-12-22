# Keep invoice lookup alerts on Payments · #4057

Staging 306af9056959 on December 15. In Chrome at 390 and 1440 px a simulated admin selected an invented farm and left before its invoice request failed. The next page displayed “Failed to load invoices”. App.tsx keeps ToastProvider above the routes. PaymentAllocation.tsx checks a load sequence that changes when a customer is picked or cleared after the list and after each early-pay read, but leaving does not invalidate that request.

## Behavior

A lookup result belongs only to the mounted Payments page and its latest customer selection. At both existing response checks use the page's mounted flag as well as the request sequence. A late error must not show on the next page. A delayed success, including one waiting for discount details, must not issue a changed-balance warning after exit. If a payment was refused because balances changed, keep the refusal alert even after exit. Its subsequent lookup can start after exit, so checking the mounted flag handles a case that incrementing the sequence only on exit misses. Do not suppress save or recovery outcomes.

Current failures must still show the invoice error, prevent Apply and allow Retry. Keep the existing changed-balance warning while on Payments. No changes to customer selection, authority, data reads, allocation math, payment rules or database writes. No new money or permissions decisions.

## Proof

In src/pages/PaymentAllocation.test.tsx, fail both tests before the fix. Leave with an invoice read pending, then release its error. Also allocate to an invoice, reselect the farm with changed balances and an early-pay offer, wait for the offer request, discard the draft and release the offer. Neither lookup may alert after leaving.

In local Chrome, hold the invoice response for an invented customer, navigate away and release a simulated HTTP 400. Check before and after at phone and desktop widths. Repeat while staying on Payments. The error must appear only there, Apply must be unavailable and Try again must recover. Run both PaymentAllocation test files, the AR load failure and payment duplicate cases, then the ship checklist.

## Rollback

Only if a regression requires rollback, reverting the UI change restores the former alert behavior. No migration or data repair.
