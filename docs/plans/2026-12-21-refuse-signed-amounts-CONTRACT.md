# Refuse signed or malformed money entries · #3874, #4055, #4048

Baseline: staging 0f9546ec40, December 21, 2026. Approved by Mason in conversation ("Fix it now", same day).

## Outcome and boundary

A typed minus sign or malformed amount must never become a different positive amount. `parseDollarsToCents` returns the absolute value (`src/lib/parseCents.ts`), and its callers' "above zero" checks run after the sign is gone. The server cannot see the lost sign, so this is a screen-only change.

One new reader, `readDollarEntry` in `src/lib/parseCents.ts`, replaces the parser at these entries:

| Entry | File | Sends to |
|---|---|---|
| Record Payment on an invoice (#3874) | `InvoiceDetail.tsx` | `allocate_payment` |
| Apply Credit (#4055) | `InvoiceDetail.tsx` | `apply_credit_memo_to_invoice` |
| Write-Off Balance (#4048 remainder) | `WriteOffModal.tsx` | `apply_write_off` |
| Prepay Stage Allocations (#4055) | `PrepayWorkspacePanel.tsx` | staged list, then its save |
| Prepay New Check total and splits | `PrepaymentManagerPanel.tsx` | `create_prepay_check_splits` |
| Prepay Edit Balance | `PrepaymentManagerPanel.tsx` | `edit_prepay_credit` |
| Record a refund | `useRefundOrReturn.ts` | `record_outside_refund` |

Unchanged: the shared parser and its other callers, the standalone Payments page (it has its own strict reader from #4054 and #4059, and open PRs are editing it), who may act, all database objects, retry keys, duplicate checks, dates and early-pay rules.

## Behavior

- Accept unsigned dollars with up to two decimals. Also accept one leading `$` and correctly grouped thousands commas, as the Payments page does.
- Refuse every sign (ASCII, Unicode, fullwidth, leading or trailing, signed zero), parentheses, exponents, extra dots, misplaced commas, other text, and amounts too large to be exact cents. Message: "Enter a positive amount, such as $125.00."
- More than two decimals keeps `MONEY_PRECISION_MESSAGE`. A sign takes priority over precision.
- Blank and zero read as 0 with no problem, so each screen's existing "enter a valid amount" rule still answers them, except Edit Balance below.
- A refusal sends no request, changes nothing staged and leaves the typed text in place for correction.
- Early-pay hints on Record Payment treat a refused entry as no amount.

**Text boxes.** A number box drops characters it does not know on paste (`(100)` or a Unicode minus becomes 100) and reports unfinished text such as `5-` as blank. Every entry above therefore becomes a text box with the decimal keypad, as the Payments page and the refund form already are.

**Entries that skip blanks.** Stage Allocations and New Check splits skip blank and zero rows. One bad row refuses the whole action; nothing is partly staged. Staging with no amount at all is refused with "Enter an amount for at least one invoice" instead of announcing $0.00 staged. Bad split amounts are refused even when no bucket is picked. A split with an amount but no bucket stays as today (#4009).

**New Check preview.** The totals preview uses the same reader and exact cents, because its float parsing would read `1,000` as 1. It never shows a match while any split is refused.

**Edit Balance.** Blank is refused with "Enter the balance. Use 0 for none." Today blank saves $0.00 over a live prepay balance. A typed 0 still works. A signed entry says "Enter a balance of 0 or more, such as $125.00." Locked balances still send no balance.

## State, timing, rollout

No stored data, automatic action, lifecycle or undo change. No backfill: the typed sign was never stored. Double click, retry, lost reply and stale reply behavior are unchanged, because a refusal returns before any request starts. The Apply Credit key scope and the refund key are derived from the parsed cents, as today; a refused entry has no cents (null) and never sends. An unresolved Apply Credit keeps its amount box locked, as today. Screens ship alone; there is no database order. A browser tab left open keeps the old code until it reloads. Reverting the PR would bring the defect back, so a fault in this change is fixed forward.

## Proof cases

1. When `-100`, `−100`, `(100)`, `1e2`, `5-`, `+5`, `-0` or `1,00` is read, then it is refused; when `125`, `$1,234.56`, `.01` or `0.01` is read, then exact cents come back. (unit test)
2. When `-100` is typed in Record Payment, Apply Credit, Write-Off, New Check or Record a refund, then no RPC is sent and the message shows; when corrected to a positive amount, then the exact cents are sent once. (screen tests, failing first on the old code)
3. When one Stage Allocations row is `-25` or `5-` beside a valid row, then nothing is staged; when it is corrected, both stage exactly.
4. When a New Check split is `-5` beside splits that equal the total, then the check is refused.
5. When Edit Balance is blank or `-50`, then `edit_prepay_credit` is not called; when it is `0`, then 0 is sent.
6. When an amount is one cent, exactly the balance, or over the balance, then existing results are unchanged.
7. Browser check with invented data for at least the write-off and one text box, on the local app.

## Challenge record

Astra (`gpt-6.3-astra`, high), December 21, 2026: 56 findings on the first draft. Adopted: text boxes everywhere (1 to 3), the empty-staging refusal (18), the zero-safe balance message (32), the rollback and open-tab wording (46, 47). Already in the contract or build: reading every split before filtering, null for a refusal, locked balances, the refund message, invalid preview (7, 12, 13, 16, 17, 22, 28). The server's amount checks were read in the current definitions (33): six of the seven functions refuse zero or negative amounts; `edit_prepay_credit` relies on the table rule that a prepay balance is never below zero. Existing behavior outside this change, not altered: invoice overpay to prepay, absolute balance edits, split without a bucket (#4009), late write-off replies, refund confirmation state, multi-line paste joining, historical entries (4, 14, 15, 20, 23 to 25, 31, 36, 41, 43).

## Open business decisions

None. Refusing instead of guessing follows Mason's 2026-09-03 rule for money entry (refuse, never round or truncate).
