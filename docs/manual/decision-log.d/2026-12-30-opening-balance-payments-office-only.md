## 2026-12-30 — Payments on an opening balance are recorded by an admin or Office only

**Decision (Mason, Slack #crx-work, 2026-12-08 14:23Z, answer 9):** a sales rep does not take payment on an opening-balance invoice, even for an own customer. This is later than the #3146 comment of 2026-12-08 05:03Z and replaces the payment half of `2026-12-10-m14-rep-statement-scope.md`, which was built from that earlier comment.
**Why:** payments on balances carried over from Chem Man stay in the office.
**What this forbids/implies:** `OPENING_BALANCE_OFFICE_ONLY` refuses a rep's payment, prepay or credit on an opening balance, and undoing one. Record Payments shows a rep the row without an amount box and says to send that payment to the office. Statements and balances stay limited to a rep's own customers. Migration `20270504090000_opening_balance_office_only.sql`.
**Viewing (Mason, 2026-12-31: "Yes, view only"):** the own rep may still open the invoice to look at it, as before.
