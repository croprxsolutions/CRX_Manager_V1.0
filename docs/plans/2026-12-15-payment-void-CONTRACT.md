# Keep a pending void tied to its payment · #4074

On the December 15 local admin walkthrough, closing a pending void let its reply erase the next payment's draft reason. Leaving and reopening History before the reply also left the voided payment actionable until reload. Reproduced on ac2692f4b0 with invented checks. Staging 1b44bd44e5 has the same dismissal and tab behavior.

## Behavior

Keep today's immediate dismissal, even on an installed phone with no Back button. The initial lock proposal would trap staff during a stalled connection. Keep Close and Escape available and say that closing does not cancel submission. Lock the submitted reason and prevent repeat submission. On refusal keep the original open dialog editable. On success close it and read history again. Do not change retry keys, amounts, permissions, the database or returned checks.

Until the request settles, show progress instead of actionable history, totals, expanded allocations or export. Cover all history reads, including Refresh, retry and reopening the screen. Share only a completion signal per operator in this app tab. Clear it after success or failure. No new void can begin while one is pending. Keep other screens accessible. This is a short-lived UI wait, with no new timeout, persistent storage or cross-window behavior. Lost replies remain #4075 and #4076. Receivables cards are separate in #4077.

## Proof and rollback

Use the existing PaymentHistory.returnedChecks.test.tsx fixtures. When a delayed void is dismissed, no later draft can be opened until settlement. On remount and Refresh, no read should expose the old action. After success expect one void submission and a fresh list on the reopened screen. A refused request leaves the reason editable if still open. In local Chrome use invented checks, keyboard, mouse and phone widths, and verify the AR tabs and payment history route. Check #4077 still applies and its summary callback still runs after success. Run the full ship checks. Revert the UI patch to roll back. No stored data needs repair.
