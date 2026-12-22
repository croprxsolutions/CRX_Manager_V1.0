# Refresh receivables after a payment reversal · #4028

December 15, staging 1b44bd44e5. The admin walkthrough on 306af90569 used invented invoices totaling $500. After a $25 void on desktop, Payment History showed Voided while Total Owed and Net Position stayed at $475. A $35 returned check on a phone left both at $465. Each reversal restored $500 after reloading. The two payments were entered and reversed in sequence. See the browser evidence on #4028. The diff from 306af90569 to 1b44bd44e5 changed neither screen nor the reversal and aging routines.

## Behavior

In src/pages/PaymentHistory.tsx the two confirmed success paths already refresh history. They will also notify the embedding AccountsReceivable.tsx page via one optional callback. Standalone Payment History still refreshes only its own data. No automatic notifications on opening, cancellation or refusal. An explicit Refresh or history retry should reread both panels even after a lost reply. Keep this separate from the initial history effect so updating the summary never starts another history read. A reload is a read, never another attempt to reverse the payment.

Reuse the summary retry path. Clear Total Owed and the failure flag immediately so all prior cards are hidden during refresh. Check the phone layout during recovery. A failed refresh shows the existing error and Try again. An older read may not overwrite a newer result. Do not remount the history page, reset filters or change tabs. Use the existing business date, queries and exclusions. Preserve both requests and their success rules, access checks, money calculations, inventory, reporting policy and audit history. No new database work. Finance charge generation on the separate aging tab is outside this reversal fix. Other users' changes and consistency between independent reads remain separate in #4043.

Added December 21 after #4085 landed: Payment History opened while a void is still pending waits for it, then also asks the workspace to refresh its totals once. This covers leaving Accounts Receivable mid-void and coming back before it finishes.

## Proof and rollback

Extend PaymentHistory.returnedChecks.test.tsx using the shared paged RPC helper and the return dialog success callback to exercise the embedded screen, both success paths, refusal or cancellation, a delayed read and failed summary recovery. First reproduce stale amounts with the existing code. Check standalone, dates, exclusions and the full ship suite. In a matching isolated local app with invented records, recheck desktop and phone before and after reversal, then reopen. No live data. Run the Sol review path and hold the draft for Mason. If rollback is required, revert the UI patch. No stored records need repair.
