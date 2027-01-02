## 2026-12-21 - Payments fixes combined: safer typing, Undo, limits, exact cents and a lost-reply warning

Ten reviewed changes land together because they edit the same Payments screen: #4216, #4228, #4238, #4253, #4252, #4255, #4260, #4269, #4270 and #4245.

- **Typing an invoice amount (#4216):** the box keeps the digits and decimal point as typed and formats the amount on leaving the box. A comma amount such as 1,500 can be typed; nothing can be applied until it is complete.
- **Undo (#4228, #4238):** the cursor stays on the same invoice when Undo leaves no usable button there, including when the restored split is over the payment limit.
- **Searching for another customer (#4253):** the split cannot be changed until a customer is picked or kept. Clear also stays off while the invoices failed to refresh.
- **Early-pay discounts after a save (#4252):** every discount is checked, 500 invoices at a time, and the receipt says so if some could not be confirmed.
- **Exact cents (#4255, #4260):** totals, prepay previews and early-pay hints show exact cents.
- **Payment limit (#4269):** a check, an invoice amount or a split above $9,999,999,999.99 is refused before saving. The typed digits stay on screen to correct.
- **Late discount warning on an invoice (#4270):** it names the invoice that was paid and shows only to the employee who recorded the payment. It stays until dismissed and is removed on sign-out.
- **Lost confirmations (#4245):** reopening Payments after a lost reply shows the earlier payment to check before another can be entered. A payment refused after the employee left the page now says it was not saved. Close old Payments tabs when this goes live.

No database, permission or payment calculation change.
