# Behavior contract: a sales rep undoes credits only on their own invoices

Date: 2026-12-22. Read against `origin/staging` at `933a37a6f8` and the live definitions (read-only). Migration `20270430150000_credit_undo_own_invoices_only`. Companion of `docs/plans/2026-12-21-credit-apply-own-invoices-CONTRACT.md`.

## Outcome and authority

- **Rule (Mason, 2026-12-22):** "Limit reps to their own invoices when undoing credits too." Admins keep today's access. Office, drivers, applicators and deactivated users stay refused.
- **Undoing a credit** means taking back one recorded credit application (`reverse_credit_memo_application`): the credit goes back to the credit memo and the invoice owes that amount again.
- **"Own" is the rule applying a credit uses** (2026-12-21, from the 2026-10-13 own-name rule): the rep is the salesperson, or there is none and the rep created it. Undoing changes the invoice and the credit memo, so both must be under the rep's name (`INVOICE_SCOPE_DENIED`, `CREDIT_MEMO_SCOPE_DENIED`), exactly as for applying. Who applied the credit does not matter: a rep may undo an admin's application on their own records, and may not undo their own once either record belongs to another rep. An admin does those. It is whoever owns both records now, as for applying.
- **Smallest change:** re-emit `reverse_credit_memo_application(uuid, text, uuid, text)` with the check. No table, column, policy, flag or job. The caller sends only the application id, a reason and a retry key; the server derives the actor, role, both invoices and the amount.
- **Other undo paths stay as they are:** `unapply_credit_memo` and voiding an invoice are admin-only already and use the internal helper, which does not change.
- **Screen:** none. No page undoes a single credit application, so nothing in `src/` changes.

## State and failure

- **When it is decided:** the function finds the two invoices from the application (those columns cannot change: `_guard_credit_memo_application_immutable`), locks both by id, then the application, then the caller's profile row (`FOR SHARE`), and reads the role and both owners again. The caller must be an active admin or rep both when the call starts and after the locks; a change committed while the call waits counts.
- **Lock order** is retry key, invoices by id, application, profile. The application row is locked after the invoices rather than before them, the order voiding an invoice and applying a credit already use. The internal helper takes the same locks again, which cannot wait. An undo that meets an admin voiding the invoice or unapplying the credit memo can still be stopped by the database's deadlock check when the other record's id sorts first, as applying a credit can today; then one of the two is cancelled whole and can be sent again.
- **Retry:** the same key with the same application returns the first result and undoes once while the saved key exists (24 hours, as today), provided the caller still passes the role and own-name checks. A retry now waits for the locks like a first call. A key reused for another application is refused while the saved key exists. As today, a retry still needs a reason, a different one is ignored and the first stays.
- **Undo twice:** a second undo of the same application under another key is refused as today (`CREDIT_APPLICATION_ALREADY_REVERSED`), after the own-name check.
- **History:** the application row keeps who applied it and gains who undid it, when and why, and the audit row is written, all as today.
- **Existing rows:** none rewritten. Live had no recorded application on 2026-12-22 (read-only count).
- **Not changed:** required reason, period check on the application's own Chicago day, balances and status, ledger and audit rows, grants, owner, `search_path`.

## Delivery

Database only, so one PR. It does not depend on `20270430010200`, but applies after it (its number is higher), so a rep is never able to apply a credit they may not undo. The rule is complete once both are live. Recovery: `scripts/smoke/credit-undo-own-invoices-reverse.sql` restores the previous body and touches no recorded application; it also takes the rule away, so prefer a forward fix.

## Proof cases

On a full-chain local replay as the signed-in `authenticated` caller: `scripts/smoke/prove-credit-undo-own-invoices-real-schema.mjs`. Every refusal outside the races also asserts that no invoice, application, audit or retry row changed.

- P1 When a rep undoes a credit on their own invoice and credit memo, then both balances move back by exactly that amount, the application records who, when and why, and an invoice that owes money again reopens (overdue when past due). Another credit on the same invoice stays applied.
- P2 When the rep is the salesperson, or created it and it has no salesperson, then it is undone, also when an admin applied it.
- P3 When the invoice is under another rep, or is an admin's with no salesperson, then it is refused, also if the rep typed it or applied the credit.
- P4 The same for the credit memo.
- P5 When an admin undoes any of these, then it is undone.
- P6 Office, driver, applicator, a deactivated rep and a caller who names someone else as the actor are refused.
- P7 The existing limits still refuse: no reason, unknown application, already undone, closed period.
- P8 When a request is retried, then the first result returns and nothing is written twice, also after the month was closed.
- P9 When the key is reused for another application, by a rep who does not own both records, after either record went to another rep, or by an admin who is now a sales rep without both records, then it is refused; an admin's retry still returns the first result.
- P10 When the invoice or the credit memo goes to another rep while the rep's undo waits, then it is refused.
- P11 When an admin becomes a sales rep while their undo waits, then the sales rep rule applies; a rep deactivated during the wait is refused.
- P12 When the same undo is sent twice at once with one key, then both get one result and it is undone once, also when the saved key, already read, is removed as expired during a retry's wait; with two keys, the second is refused as already undone.
- P13 When an admin voids the invoice, or unapplies the credit memo, then its credit application is still undone.
- P14 When an undo waits for an admin's void of the same invoice, then it is refused as already undone; when the void waits for the undo, both finish; when each blocks the other, the database cancels one whole. The credit goes back once every way.
- Catalog: attributes and grants are unchanged, the file stops when it is not run as one transaction, the reverse restores the previous body, and the candidate applies again.

## Challenge (gpt-6.3-astra, high, 2026-12-22; packet review, 61 findings)

- Corrected: the promises above about waiting, retries, expired keys, reopening, voiding at the same time and recovery were wider than the function; two proof cases were added (a second credit on the invoice, a retry after the month closed).
- Answered by evidence: `check_idempotency` takes a lock per key; the live functions that undo an application are this one, `void_invoice` and `unapply_credit_memo`, both admin-only; no code in `src/` or `supabase/functions/` calls this one; an invoice or credit memo with a credit still applied cannot be deleted; the reverse script and body fingerprints are run by the proof.
- Settled already: whoever owns both records now may act, as for applying.
- Left alone, unchanged by this rule: who can read credit history, blank-looking reasons made of tabs, the day used when an undo waits past midnight, and the internal helper.

## Open business decisions

None. The credit-memo half follows the rule already used for applying.
