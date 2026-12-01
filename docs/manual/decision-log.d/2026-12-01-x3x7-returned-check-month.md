## 2026-12-01 — A returned check stays in the month it was paid and comes off in the month it bounced (X3/X7)

**Decision (Mason, 2026-12-01, Slack):** "On the returned check: go with Month-End's way. The check stays in October (the month it was paid) and comes off in November (the month it bounced). A closed month should never change, same as the Close Month lock. Please make Payment History match."
**Why:** Month-End, the customer statement, Transaction Review and the M7 lock already date a return on the day it was recorded in CRX (always an open month); Payment History was the odd one out.
**What this forbids/implies:** Payment History and Month-End read one database list (`_payments_received_rows_20270410`; Taha, 1 Dec, plan Q1). The bounce month is the return's `entry_date`; the bank's return date is shown as text only (Q3). Payment History shows a negative "Returned check" row on that day, including for a Prepay Credits check, and the card line "N payments, less M returned checks ($X)" with no "before returns" total (Q2, design Q1/Q2). Month-End uses the same words, text only (Q4). Office sees admin's numbers, still with no ⋯ menu.

## 2026-12-01 — Payment History lists Record Payments only (X3/X7, #2817)

**Decision (Taha, 2026-12-01, chat, on #2817):** Payment History lists Record Payment rows only (`allocation_sets.entity_type = 'payment'`), not order or invoice allocation entries.
**Why:** it is what makes Payment History and Month-End count the same rows (Month-End never counted the other entity types); order and invoice allocation entries still show on Customer Transactions.
**What this forbids/implies:** do not add non-payment allocation sets back to Payment History's list, totals or CSV; plan section 4's "the table keeps its allocation_sets list" now reads "the table keeps its Record Payments list".

## 2026-12-01 — Month-End's returned-checks note keeps browser-number precision (X3/X7, #2817)

**Decision (Taha, 2026-12-01, chat, on #2817):** accept Sol round 5's HIGH as a known limit: Month-End's returned-checks note can lose a cent only above $90 trillion of returned checks in one month.
**Why:** unreachable for this business; Month-End's other figures already share the same limit; Payment History adds in exact bigint cents.
**What this forbids/implies:** no further precision work on Month-End in X3/X7; if Month-End ever needs exact cents beyond 2^53, carry them as strings or bigint end to end in a separate change.
