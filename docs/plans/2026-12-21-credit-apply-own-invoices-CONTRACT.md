# Behavior contract: a sales rep applies credits only on their own invoices

Date: 2026-12-21. Read against `origin/staging` at `7c3efa7501` and the live definitions (read-only). Migration `20270430010200_credit_apply_own_invoices_only`.

## Outcome and authority

- **Rule (Mason, 2026-12-21, "Only their own"):** a sales rep applies credits only on their own invoices. Admins keep today's access. Office, drivers, applicators and deactivated users stay refused.
- **"Own" is the recorded rule for a rep changing an invoice** (DECISION_LOG 2026-10-13, "own name only"): the rep is its salesperson, or it has none and the rep created it. `post_invoice`, `post_invoice_group` and `save_invoice` enforce it as `INVOICE_SCOPE_DENIED`, and this change uses the same code. The wider *read* rule (created it **or** is its salesperson) is not used: it would leave an invoice with the person who typed it after it went to another rep.
- **The credit memo follows the same rule.** Applying a credit also changes the credit memo, which is itself an invoice record, so the 2026-10-13 rule covers it (`CREDIT_MEMO_SCOPE_DENIED`). Credit memos are issued by admins and carry the order's salesperson. One with another salesperson, or an admin's with none, is already missing from the rep's list on the screen, so a rep loses nothing they can do there today; an admin applies those.
- **Smallest change:** re-emit `apply_credit_memo_to_invoice(uuid, uuid, bigint, uuid, text)` with the check. No table, column, policy, flag or job. The screen sends only record ids, an amount and a retry key; the server derives the actor, role and ownership.
- **Screen:** `InvoiceDetail` offers Apply credit to a rep only where the server allows it, lists only credit memos under their own name, and explains a refusal in plain words.

## State and failure

- **When it is decided:** after both invoices are locked. The caller's profile row is then locked too and the role read again, so an owner or role change that lands during the wait counts. Lock order: retry key, both invoices by id, profile (the same tail as `create_quote_version`). The profile lock stays `FOR SHARE`, because `void_payment` and others take it before the invoices.
- **Retry:** the same key with the same credit, invoice and amount returns the first result and writes once while the saved key exists (24 hours, as today), provided the caller still passes the role and own-name checks. Whoever owns both records now is who counts, not who sent it first: if either has since gone to another rep, the first rep is refused; the credit already applied stays, and an admin's retry returns the first result. A key reused with other values is refused. A retry now waits for the invoice locks like a first call.
- **Existing rows:** none rewritten. Applications already recorded stay.
- **Scope:** applying a credit memo. Prepay credits and other credit actions keep today's rules.
- **Not changed:** amount limits, same-customer rule, period check, ledger and audit rows, grants, owner, `search_path`.

## Delivery

The database change and the screen are independent, so they share one PR: the deployed screen already explains `INVOICE_SCOPE_DENIED`, and the new screen only offers less. Recovery: `scripts/smoke/credit-apply-own-invoices-reverse.sql` restores the previous body and touches no recorded application.

## Proof cases

Database cases run on a full-chain local replay as the signed-in `authenticated` caller: `scripts/smoke/prove-credit-apply-own-invoices-real-schema.mjs`. Every refusal in P3, P4, P6 and P7 also asserts that no invoice, ledger, audit or retry row changed.

- P1 When a rep applies their credit to their own invoice, then both balances move by exactly that amount, with one ledger row; paying it off marks it paid.
- P2 When the rep is the salesperson, or created it and it has no salesperson, then it is applied.
- P3 When the invoice is under another rep, or is an admin's with no salesperson, then it is refused, also if the rep typed it.
- P4 The same for the credit memo.
- P5 When an admin applies any of these, then it is applied.
- P6 Office, driver, applicator and a deactivated rep are refused.
- P7 The existing limits still refuse: over the credit, over the balance, another customer, credit onto credit, unknown records.
- P8 When a request is retried, then the first result returns and nothing is written twice, also after the credit paid the invoice off.
- P9 When the key is reused with another amount, by a rep who does not own both records, after the invoice or only the credit memo went to another rep, or by an admin who is now a sales rep, then it is refused; an admin's retry still returns the first result.
- P10 When the invoice or the credit memo goes to another rep while the rep's credit waits, then it is refused.
- P11 When an admin becomes a sales rep while their credit waits, then the sales rep rule applies; a rep deactivated during the wait is refused.
- P12 When the same request is sent twice at once, then both get one result and one ledger row exists; also when the saved key is removed as expired during a retry's wait (the proof removes the row).
- Catalog: attributes and grants are unchanged, the file refuses to run outside one transaction, the reverse restores the previous body, and the candidate applies again.
- Screen (`InvoiceDetail.test.tsx`, and `scripts/local-app/e2e/credit-apply-own-invoices.spec.ts` in the running app): Apply credit is offered or not for each owner combination, the credit list is filtered, and the empty list is explained.

## Challenge (gpt-6.3-astra, high, 2026-12-21; packet review, 95 items)

- Corrected: "own" was the read rule, now the recorded own-name rule; role and ownership are read after the wait; the retry promise is qualified; races, refusals that change nothing, more roles and the untouched limits became proof cases; the rep's empty-list message.
- Answered by evidence: owner columns load with the invoice row and only the server can change them; retry keys are unique and serialized by `check_idempotency`; the page is the only app caller.
- Left alone: older behavior of the credit window (recovery after a lost response, refresh, error reporting) that this rule does not change.

## Open business decisions

None block the build. The credit-memo half is read from the 2026-10-13 rule, not from Mason's own words on 2026-12-21, so it is named to him with the PR. Its one practical effect: when an order's rep and an invoice's rep differ, the return's credit memo carries the order's rep, so an admin applies it. The invoice's rep already does not see that credit memo unless they typed it themselves.
