# A sales rep applies prepay only to their own invoices: behavior contract

Read at `origin/Dev` f1bbe173a2 (2026-12-31); production read-only the same day.

## 1. Outcome and authority

- **Rule (Mason, in chat, 2026-12-31: "Yes, own only"):** a sales rep applies prepay only to an invoice under their own name. Admin and
  Office are unchanged. "Own" is the rule `apply_credit_memo_to_invoice` uses since `20270430010200`: the rep is the invoice's salesperson,
  or it has none and the rep created it. The prepay credit has no salesperson; it belongs to the customer, and the same-customer check stays.
- **Every way to apply prepay:** `_apply_prepay_to_invoice_replay_impl_20261015` is the only function that inserts `prepay_applications`
  (live `pg_proc`, 2026-12-31). `apply_prepay_to_invoice` (admin, Office, sales rep) calls it with a retry key;
  `batch_apply_prepayments` (admin and Office) reaches it without one. `batch_apply_all_prepayments` and
  `apply_remaining_prepayments` are switched off. App roles cannot write the table or call the inner function.
- **Screens:** none change. The prepay workspace is for admin and Office; no screen calls `apply_prepay_to_invoice`.
- **Smallest change:** re-emit that one inner function with the check. No table, column, policy, grant or flag.

## 2. State and failure

- **When it is decided:** after the prepay credit and the invoice are locked. The caller's profile row is then locked `FOR SHARE` and the
  role read again, so an owner or role change saved during the wait counts. Lock order: retry key, credit, invoice, profile.
- **Batch:** a caller who became a sales rep while a batch waited is refused, and the whole batch rolls back.
- **Retry:** the same key and request returns the first result only after the role and owner checks pass on the current rows. A result
  the inner function found before the wait still counts if its key was purged during it. A key used with another request is refused, as today.
  So a retry now waits for the credit and invoice like a first call, for admin and Office too, and can time out while another save holds
  them; nothing is lost, and the next try returns the result. A batch retry returns its saved result as today (role checked before its key).
- **Refusal:** the call rolls back: no application, balance, audit or retry row.
- **Existing rows:** production has 0 invoices and 0 prepay applications (2026-12-31). Nothing is rewritten.
- **Not changed:** amounts, status, customer and period checks, audit, signature, owner, `search_path`, grants, and who may undo.

## 3. Delivery

One database PR into `Dev`. `scripts/smoke/prepay-own-invoices-reverse.sql` restores the earlier body.

## 4. Proof cases (real migrated schema, signed in as `authenticated`; each refusal also shows that nothing changed)

1. When a rep applies prepay to an invoice they are the salesperson on, or created with no salesperson, then balances move exactly once.
2. When the invoice is another rep's (even if this rep typed it), or an admin's with no salesperson, then it is refused; before the change it succeeds.
3. When admin or Office applies to any of these, singly or in a batch, then it works as before.
4. When a driver, applicator or deactivated rep tries, then they are refused as before; a rep's batch stays refused.
5. When a request is retried, then the first result returns and nothing is written twice; after the invoice moved to another rep, the retry is refused.
6. When the invoice moves to another rep, or the caller is made a sales rep or deactivated, while the call waits, then the new facts decide, for a single call and for a batch.
7. The earlier limits still refuse: over the credit, over the balance, another customer, an unposted invoice.
8. When a batch holds one bad line, then none of it is saved.

## Challenge

Astra `gpt-6.3-astra` high, 2026-12-31, on the draft: 91 points.

- **Fixed in the design:** 13, 88 (batch caller who loses the Office role); 19 (the early return moved); 24 (result kept across the wait);
  16 (the message names Office); 9, 89 (only the ownership test is shared; Office stays).
- **Answered by Mason:** 1, 59, 91. The own-name reading, 4 and 7, is his rule for credit memos.
- **Settled by reading live and the code:** 5 (`salesman_id` references `profiles`; `created_by` has no such link, and the app's functions fill it with the signed-in user, the id compared here); 10, 18, 55 (one writer, no app grants); 11 (both are
  switched off); 12, 85 (the batch has no exception handler, so one refusal rolls back all of it); 17, 71, 72 (preflight pins the exact body); 58.
- **Covered by proof cases:** 29, 38, 54, 73, 75, 78, 81, 82, 84, 85.
- **As today, not part of this change:** 2, 3 (any open invoice of the customer may use its prepay); 14, 20 to 22 (the shared retry helpers);
  26 to 28, 65 to 70 (undo); 40, 46 to 52 (dates, deleted records and arithmetic). 87 asks for exactly this separation.

## Settled for Sol

- Sol (advisory) at cba9c38e17: 0 BLOCKER, 0 HIGH, 2 MED, 4 LOW. Fixed: reuse limited to this proof's own database, activity rows compared
  and cleaned up, smoke wording. Accepted and written above: a retry that waits, and the batch retry (unchanged by this work).

## Business decisions

1. **Limit a sales rep's prepay to their own invoices?** Mason, 2026-12-31: "Yes, own only". This replaces, for prepay, the line "payments
   and prepay credits keep today's rules" of `2026-12-21-reps-apply-credits-own-invoices.md`.
