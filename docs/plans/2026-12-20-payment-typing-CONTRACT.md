# Payments · Keyboard entry in invoice allocations (#4056)

## Scope and evidence

At staging 4c021af2a6 PaymentAllocation.tsx reformats a single digit as dollars with two decimals. A second digit then looks like a third fractional digit. GitHub #4056 records a $25 check, $2 allocated and $23 left for prepay. Open PR #4059 at 2d2010d16 guards invalid pastes but retains the formatting bug.

Keep #4059 intact. Reuse its exact unsigned validation and regression cases in this draft so it is safe independently and compare the combined tree before delivery. Touch PaymentAllocation.tsx and its tests only. No change to Check Amount, payment eligibility, database calls, stock, role access or invoice history.

## Behavior

While an invoice input is focused, show the valid dollar text as entered (strip currency, spaces and grouping) and immediately apply its integer cents to that row, the totals and the existing submission path. Keep at most one transient display edit for the same invoice and accepted cents. Discard on blur, invoice reload, submit, clear or customer reset. Never persist or submit the display string. When focus leaves, format positive cents with exactly two digits using integer digits and show zero as blank. Edits cannot override an automatic allocation, cleared list, Fill, Undo or a customer change.

Use #4059 rules. Reject signs, invalid grouping, unsupported magnitudes and fractions below one cent, retaining the last valid visible amount with feedback. Accept a valid dollar paste, grouped thousands, .01, 0. and a trailing point. On focus select the full formatted amount for replacement. Do not change the value or move a pointer-selected caret by reformatting on focus. Test Tab back to 2.00 then 5 gives 5, and typing 25 replaces it with 25. Reset to formatted cents after refusal to prevent appending to a rejected edit. The one extension to #4059 is a typed decimal point (insertText) as the beginning of 0.xx. Pasting a lone point remains invalid. Type digits without grouping, as the check requires a complete comma group. Only intentional zero or deletion clears a line. A lone currency symbol is invalid.

### Comma groups while typing (2026-12-21, combined Payments review)

This replaces "strip grouping" and "Type digits without grouping" above. Typed key by key, "1," used to be refused and could leave $1.00 allocated. Now a partly typed comma group ("1,", "1,5", "1,50") stays on the row exactly as typed, with "Finish the amount, such as 1,500.00." While any row is unfinished its text is never read as cents, totals are hidden, and Auto-Allocate, Pay full balance, Fill and Apply Payment are unavailable, including after leaving the box. A complete group ("1,500", "1,500.25") is accepted, as in Check Amount. Commas show as typed until the box loses focus. This applies to typing and deleting only. A pasted partial group, signs, wrong grouping and other malformed text are still refused under #4059. An amount above the payment limit is held the same way, with the limit message (#4251).

## Authority and proof

Keep the same allocated cents, positive-row filter and persisted payment reference. The server still verifies the caller, customer, invoice balances, total, prepay and retry intent in allocate_payment. Repeated attempts and corrections use existing rules. No new query, automatic financial action or migration.

Use invented invoices in focused tests and local Chrome at 390 and 1440 pixels. Reproduce 2 then 5 before and after. Check fractional typing, pause, blur, correction, signed and formatted paste, overprecision, clearing, other rows, prepay, submission payload, customer changes and automatic and early-pay controls. Run full checks and compare with the open payment branches. No live receipts. Keep both PRs held. Recommend #4059 first, then this change. Test a temporary combined tree, including #4059 tests. Refresh this draft onto #4059 after it lands so a revert preserves its checks. If this draft alone ships first revert the whole change, retaining #4059 checks separately if subsequently adopted. Require Luna, Sol and independent reviews before delivery. No landing.
