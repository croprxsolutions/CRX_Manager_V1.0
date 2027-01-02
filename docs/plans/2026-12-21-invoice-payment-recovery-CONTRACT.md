# Invoice page · Record Payment after a lost confirmation (#4264)

## Outcome and authority

A payment recorded on an invoice whose reply was lost must be checked by the clerk before another payment can be entered, after closing the form, reloading, opening another tab or moving to another invoice. A new, intended payment stays possible after the check. This extends the Payments screen safeguard in `2026-12-20-unconfirmed-payment-CONTRACT.md` (#4207), which Mason decided on 2026-12-20. It reuses the same warning, so either screen catches a payment lost on the other. No new business decision, table, job, timer or lock. No change to the server, roles, amounts or the early-pay rules.

Facts read at bf1ea78e13: `InvoiceDetail` keeps the retry key in memory only, does not remount when the invoice in the address changes, and keys the retry by invoice. `allocate_payment` (20270429001200) binds actor, key and arguments, and replays the saved receipt for the same key. `ProtectedRoute` shows the page only once the profile is loaded for the signed-in user, and removes it when another user signs in. Only admin and office see Record Payment, on posted or overdue invoices.

Files: `src/pages/InvoiceDetail.tsx`, `src/pages/PaymentAllocation.tsx` (imports the shared receipt check), `src/hooks/usePaymentRecovery.ts`, `src/components/invoices/PaymentRecoveryNotice.tsx`, a small `src/lib/paymentReceipt.ts`, tests and the local walkthrough specs.

## Rules

1. **One warning per login on this browser,** under the storage key and browser lock the Payments screen already uses. It is written before the payment is sent. If it cannot be written, nothing is sent. The invoice ID is added to it as an optional field; warnings saved without one stay readable.
2. **Only Record Payment is blocked.** Its dialog shows the notice instead of the form. The rest of the invoice page works. The notice names the farm, amount, dates and, when known and readable, the invoice number.
3. **Retry in place.** While the clerk stays on that invoice, a payment with an unknown outcome keeps its details locked in the form, even if the form is closed and opened again. Record Payment resends exactly that payment, as it was first sent, with the same key (and the same day after Record Anyway), so the database returns the saved receipt or saves it once. The form says so, and says to reload the page to check it instead.
4. **A retry belongs to its invoice and its visit.** The hook refuses a retry whose invoice, farm or amount differs. Leaving the invoice gives up the retry, and its lock once any reply still on its way has landed, and the warning then needs a check. Coming back to the same invoice counts as a new visit with a new key, so an old key can neither pay another invoice nor return an old receipt for a new payment.
5. **What settles the warning.** A receipt counts only when it has a valid ID and its invoice and prepay totals match what was sent (the Payments rule, now shared). Confirmed while the page is open: the warning is removed, the message shows and the form closes, with no extra click. If the clerk has moved to another invoice, the message names the invoice that was paid. Confirmed after the clerk left the invoice page altogether: it is kept as "already saved" until Continue, with no late message except the existing early-pay warning. A definite refusal of a first attempt removes the warning; after the clerk left, a message that stays says it was not saved, only if that clerk is still signed in. A refusal never clears an earlier attempt whose outcome is unknown.
6. **After the check** the dialog closes and the invoice reloads, so the next payment starts from the current balance. It sends and undoes nothing. The 15-second wait and the 23-hour retry limit are unchanged.
7. **Other tabs.** Opening Record Payment reads the shared warning again. If another tab settled a payment since this page last looked, the invoice reloads first and the clerk clicks Record payment again. A form already open when that happened cannot send and asks for a reload.
8. **Wording** that named "Payments tab" or "Reload Payments" is general, because it now shows on both screens.

## Timing

- Double click: the second is ignored while the first is starting or being sent.
- Two tabs: one sends, the other sends nothing.
- Moving to invoice B during a save: B's Record payment stays off until the reply lands. A lost reply then shows the notice on B; a confirmed one shows its message, naming A, and leaves B alone.
- Closing the form during a save does not cancel it. If the payment turns out not to be sent, the form opens again with the reason, or, if the clerk has moved on, a message says it was not sent.

Outside this change: other devices, cleared browser data, Prepay Credits, Apply Credit and write-offs. When this goes live, first settle any payment whose confirmation was lost, then close or reload every invoice and Payments tab: an old invoice tab does not check the warning. Rollback is reverting the screens after each employee has settled any warning on the browsers they use.

A payment that never gets any reply keeps the button busy. Reloading the page keeps the warning and allows the check. An invoice that was paid in full has no Record payment button, so nothing can be entered on it twice; its warning shows at the next payment on any other invoice or on Payments. The balance is only as fresh as the last load: the database refuses more than the invoice owes, as today.

## Proof

- When a reply is lost and the page is reloaded, then Record Payment shows the notice, nothing more is sent, and after the check a new payment is sent with a new key.
- When a reply is lost on A and the clerk opens B with the same farm and amount, then B shows the notice and sends nothing. The same for A, B, then back to A, and the later payment on A has a new key.
- When a payment is lost on one screen, then the other shows it, both ways. Warnings saved by the earlier version still show.
- When another tab holds the payment, settles one before the form is opened, or settles one while the form is open, then rule 7 holds.
- When the payment is refused, needs Record Anyway, is confirmed, or is refused after an unknown attempt, then rule 5 holds, with the same key and day on each retry.
- When the form is closed and opened after a lost reply, then the retry sends identical details.
- When storage or the browser lock is missing, or the receipt does not match, then nothing unprotected is sent and the warning stays.
- Where: focused screen tests with simulated replies, plus the local walkthrough in real Chromium against the local migrated database with the invented farm.

## Challenge

Astra (gpt-6.3-astra, high) challenged this contract once on 2026-12-21: 52 points (34 defects, 6 decisions, 10 missing evidence, 2 suggestions). Most defects describe the code before the change and are what rules 1 to 7 fix.

- **Contract corrected (13):** a confirmed reply after moving names the invoice (1); the lock is kept until the reply lands (5); how a hung send is left (6); unsent, refused and unknown outcomes after closing or moving (8); the early-pay warning survives leaving (40); the notice says what Continue does on an invoice (41); settle open payments before closing old tabs, and per browser before a rollback (45, 46, 47); a paid invoice has no payment button (29); balance freshness (31); the walkthrough counts the saved receipts (48); leaving and coming back during a send is tested (49).
- **Built in and tested or read in code (18):** 2, 3, 4, 9, 10, 13, 17 (receipt ID must be text), 19, 20, 21, 22, 23, 32 (the payment now names the signed-in employee, as Payments does), 34, 35, 38, 42, 50.
- **Answered with evidence (12):** a warning seen earlier has waited longer, so 15 seconds is a minimum (24); a partly written settlement leaves the warning in place (26); the marker ID is random and written once (27); the notice follows its payment (28); keys are new for each payment, so receipt errors can only follow an unknown attempt, which stays unknown (14, 37); receipts last 24 hours in 20260210000000, and the browser stops at 23 (16); totals are bound to the request by the key (18); only `allocate_payment` receipts are warned about, and History reads those (36); a payment still unanswered at midnight is saved for the day it is finally saved, as on both screens today (11); a second duplicate refusal asks again and saves nothing (12); access uses each login's own reads, with an office fallback (33).
- **Already decided for #4207 or unchanged today (6):** 7, 15, 25, 39, 43, 44.
- **Separate, existing (1):** a posted invoice with a zero balance would send a whole payment to prepay (30).
- **Declined (2):** dropping the retry in place (51) would remove a safe path staff have today; moving the form to its own component (52) is a larger change to a shared screen than this needs.

## Review corrections (Opus on 63ad7d2bef, 2026-12-22)

- A posted credit memo or zero-balance invoice takes none of a payment: the invoice part is never below zero, so the receipt (all prepay) matches. Whether Record payment should show there at all is a separate business choice.
- Any reply that lands after the clerk moved to another invoice names the paid invoice and stays until dismissed, whether refused or unknown.
- A confirmed payment is settled first and shown afterwards, so trouble showing it can never make it look unconfirmed or free the form to send a new one.
- An unusable reply says in plain words that the payment was not confirmed.

## Review corrections (Opus on bfa7f39da5, after merging staging, 2026-12-22)

- The locked form says how the payment splits between the invoice and prepay, and stops offering a resend once a resend is refused.
- The message for a payment still being sent no longer assumes another tab.
- The early-pay warning names the invoice saved with the payment.
