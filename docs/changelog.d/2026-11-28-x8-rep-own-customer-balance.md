## 2026-11-28 — X8: a sales rep sees the balance of their own customers

- Customer › Financials no longer fails for a sales rep ("Financials could not be loaded"; `get_ar_aging` is admin-only
  since #1313). For a customer whose commission split names the rep, the tab shows Outstanding, credit utilization and
  the aging buckets, as an admin sees them. For any other customer, Outstanding reads "Not shown · Shown to the reps on
  this customer's commission split and to admins".
- "Own customer" is Mason's commission rule (Slack, 28 Nov): the rep is on the customer's commission split in customer
  setup. A customer with no split or an empty one belongs to no rep.
- Migration `20270316130000_rep_own_customer_ar_aging` adds `get_customer_ar_aging(p_customer_id)`. `get_ar_aging` keeps the
  same admin gate, grants and rows; its body now runs through a shared owner-only implementation.
- Admins are unchanged: the page still calls `get_ar_aging` for them.
- Not changed, on purpose (Mason, Slack 29 Nov: keep them open to every customer, as set on 13 Oct): reps can still
  read every customer's 90-day statement and prepay credits (`20261013220000_reps_work_any_customer`). Prepay history
  and the tie check stay admin-only (M9).
- Proof: `scripts/smoke/prove-rep-own-customer-ar-aging-real-schema.mjs`; tests in `src/pages/CustomerDetail.test.tsx`.
