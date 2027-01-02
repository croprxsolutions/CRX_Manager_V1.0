## 2026-12-21 — Minus signs refused in payment, credit, write-off, prepay and refund boxes (#3874, #4055, #4048)

Typing a minus sign or a malformed amount no longer records a positive amount. The entry is refused with "Enter a positive amount, such as $125.00.", nothing is sent, and the text stays in the box to correct.

This covers Record Payment, Apply Credit and Write Off Balance on an invoice, and on Prepay Credits: Stage Allocations, New Check and its splits, Edit Balance, and Record a refund. One bad row refuses the whole prepay action. A blank Edit Balance is refused instead of saving $0.00; a typed 0 still works. Ordinary amounts, a dollar sign and grouped thousands are accepted.

Screens only: no database change. The Payments page already had this check.
