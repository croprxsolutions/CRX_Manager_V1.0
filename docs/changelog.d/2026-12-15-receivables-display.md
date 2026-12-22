## 2026-12-15 — Chicago invoice ages and exact receivables totals

Payments now shows the age of each invoice in Chicago calendar days. The age updates on the next render after midnight, keeping the current allocation intact. Accounts Receivable adds and subtracts whole cents, so equal charges and credits show $0.00. Neither fix changes posted transactions.

Local tests reproduced both defects, then 189 focused tests passed. In Chrome with invented records, a $12 allocation survived the change from 30 and 90 days to 31 and 91 days. The summary showed $0.00 on $100.10 owed, $100 prepaid and $0.10 in credit. No payment was posted. A deployed staging check with a database remains open.
