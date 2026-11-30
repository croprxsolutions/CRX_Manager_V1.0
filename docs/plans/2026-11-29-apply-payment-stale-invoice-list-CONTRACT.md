# Apply Payment refuses a stale invoice list — behavior contract

Read at `992efa46e` (PR #2661 head, branch `claude/prepay-customer-box-followups`), staging `97926486d`.

## 1. Outcome and authority

**Business result.** On Record Payments (`/payments`), a check is never posted against an invoice list that changed after the clerk allocated it. Paths that make a list stale: the page left open, a re-pick of the same farm, or another user posting, paying, writing off, voiding or deleting an invoice for that customer.

**Decisions this rests on.** Mason 2026-11-27 (#2661): a re-pick that finds the list changed clears the amounts and says so. Mason 2026-11-29 (`docs/manual/decision-log.d/2026-11-29-pr2661-sol-rerun.md`): the stale-list check belongs at Apply Payment and covers every path. AGENTS.md: money invariants live in PostgreSQL.

**Smallest change.** `allocate_payment` gains one optional input, `p_expected_open_invoices jsonb DEFAULT NULL`: the open invoices the screen showed, each `{invoice_id, balance_cents}`. When it is sent, the function locks the customer's open invoices, then compares the ones the caller may read (`invoices_select`, mirrored) with it; any difference refuses the whole call with `STALE_INVOICE_LIST` and nothing is written. The block sits after the idempotency replay, the role check, the amount and date checks and `check_period_open`, before the first write. When it is not sent (NULL), the function behaves exactly as today. No new table, lock type, timer or flag.

"Open invoice" means exactly the screen's list query (`PaymentAllocation.tsx` `fetchInvoices`): same customer, status `posted` or `overdue`, `balance_cents > 0`, `deleted_at IS NULL`.

**Files.** New migration `supabase/migrations/<stamp>_allocate_payment_stale_invoice_list.sql` (drop the 10-argument function, create the 11-argument one with the same body plus one block, same owner, `SECURITY DEFINER`, `search_path`, grants), its `migrations.d` record and changelog line, `src/types/supabase.ts` Args, contract tests; later `src/pages/PaymentAllocation.tsx`, `src/lib/errorSanitizer.ts` or `db.ts` error code, and the page test.

**Authority.** Unchanged: an active admin or sales rep, as today. The new input is only a locator plus the clerk's view: the server reads the real list and balances itself and only compares. A forged or wrong list can only cause a refusal, never a write.

## 2. State and failure

**Rules that always hold.**
- With the list sent, a payment commits only if the customer's open invoices the caller may read, as committed when the comparison runs (after every open invoice is locked), equal the sent list: same ids, same balances. A duplicate id, a malformed entry, or an allocation to an invoice not on the list refuses the call (`STALE_INVOICE_LIST_INVALID`).
- The check runs inside the same transaction as the writes, after the open-invoice rows are locked (`FOR UPDATE`, id order), so a payment, write-off or void that commits first is seen, and one that starts later waits for this payment.
- The check runs after the idempotency replay. A retry of a payment that already saved returns its saved result, whatever list it sends now. The list is not part of the idempotency fingerprint (a refreshed list must never block a replay of a saved payment).

**Automatic record changes.** None. The refusal changes nothing; the screen clears only its own unsaved allocations (the #2661 decision already covers that).

**Existing rows.** No data changes. Other callers (`InvoiceDetail.tsx` record-payment) do not send the list and keep today's behavior. Old deployed screens during rollout send no list: unchanged.

**Timing.**
- Page left open, another user pays an invoice: balance differs → refused; screen warns, reloads the list, clears the amounts, keeps check amount, number, method, date and notes.
- Same farm re-picked: #2661's screen check still runs; the server check backs it up.
- An invoice posted for the customer while the page was open (including when the screen showed none and the check would go fully to prepay): set differs → refused.
- Two clerks applying checks to the same customer at once: the second waits for the first's locks, then sees the new balances → refused, allocates again.
- Double click / lost reply: same key, same arguments → replay of the saved result (before any check). A refused call wrote nothing and claimed no key (the exception rolls the claim back).
- An invoice that becomes open after the comparison (its transaction commits later) is ordered after this payment: the payment matched the list that was true when it compared and does not touch that invoice. Named in the PR.

**Undo.** Unchanged (void payment).

## 3. Delivery

Two PRs, database first (plan-contract and the split-DB-first rule):
1. **DB PR** off `origin/staging`: the migration and its records. Compatible with the deployed app (the input is optional). Merges to staging; the `Database` workflow applies it.
2. **Screen PR** stacked on #2661 (same file): sends the list and handles the refusal. Merges only after the DB PR is on staging and #2661 has merged.

Recovery: a forward migration re-creating the 10-argument function from this one's pinned old body.

## 4. Proof cases (local migrated database / local Docker app, test data only)

1. When the sent list matches, then the payment posts exactly as today (SQL as an admin caller).
2. When another payment lowered one invoice's balance after the screen loaded, then the call is refused with `STALE_INVOICE_LIST`, and no allocation set, allocation, prepay credit, activity or audit row is written (SQL).
3. When an invoice was posted after the screen loaded, including when the screen showed none, then refused (SQL).
4. When the sent list has an extra invoice that is no longer open (paid, voided, deleted), then refused (SQL).
5. When the list is NULL (InvoiceDetail, old screens), then today's behavior (SQL).
6. When a key's first call saved and the retry sends a different list, then the saved result is returned, no second payment (SQL).
7. When a duplicate id or a malformed entry is sent, then refused, nothing written (SQL).
8. When a driver or an inactive user sends a list, then refused as today before any lock or check (SQL, denied case).
9. Screen: with the page open, pay one of the invoices from a second tab, then Apply Payment in the first: a plain warning shows, the amounts clear, the list shows the new balance, check amount and number stay; Apply again posts (Docker browser walkthrough).

## Cold challenge (Astra `gpt-6.2-astra` high, 2026-11-29: 49 findings) and how each was settled

Corrected in the contract and build:
- **Concurrency (1, 2, 3, 5, 8, 42).** The comparison is a separate statement after the lock statement. In READ COMMITTED it reads everything committed before it (an invoice posted while Apply waited on a lock is seen; the mixed state of finding 2 is seen whole), and a change to a locked invoice waits for the payment. An invoice that becomes open after the comparison is ordered after the payment and is not touched by it. Proof 10a–10d run real concurrent sessions.
- **Sales-rep visibility (32, 33).** `invoices_select` lets a rep read only invoices they created or sell, so the screen shows a rep fewer invoices than the farm has. Comparing with all of them would refuse every rep payment. The comparison mirrors `invoices_select` exactly (an admin all, a rep their own), and the preflight pins that policy text. This keeps today's rep behavior; no business change. Proof 9.
- **Allocation must be on the list (13).** A positive allocation to an invoice not on the sent list is refused (`STALE_INVOICE_LIST_INVALID`).
- **Screen carries the allocated list (15).** `PaymentEntry.openInvoices` is captured with the allocations in `handleSubmit` and carried through every confirmation to the call.
- **Late refusal (16).** The refusal reloads the list only if that customer is still on screen.
- **Error contract (25).** `STALE_INVOICE_LIST` (P0001, definitive: the key is released and a lost-reply retry is untouched) vs `STALE_INVOICE_LIST_INVALID` (22023); `hasRpcCode` matches `TOKEN:` exactly, so one is never read as the other. The stale refusal is kept out of Sentry.
- **Malformed input (35).** Proof 7 covers non-array, missing or text balance, null entry, duplicates (uuid-normalised), allocation off the list.

Step 3 reviewers (rls-security, migration-drift, compliance; opus, 2026-11-29): 0 BLOCKER, 0 HIGH. Fixed: a bad id or a fractional, huge or negative balance is `STALE_INVOICE_LIST_INVALID` (not a raw cast error); an open invoice the lock did not take counts as a change; the lock is `FOR NO KEY UPDATE` (child-row inserts do not wait); the postflight strips carriage returns from its own copy of the block; the screen's "amounts were cleared" warning shows only when that customer is still on screen. Named, not changed: wider lock set (rare deadlock, rolled back), the old allowlist key, delivery order (DB first).

Disproved or declined, with reason:
- **4 (A changed then changed back), 14 (date-only changes), 17, 18:** the money question is whether the check is allocated against the invoices and balances that are true now; an invoice back at the balance the clerk saw is still correctly paid. Not a business decision.
- **6:** two distinct full-prepay checks are two real checks; the existing duplicate-check warning covers a repeat.
- **7, 26–31 (version race, idempotency ordering, legacy receipts, key expiry, claim-lost wording):** pre-existing behavior of `allocate_payment`, unchanged here.
- **11, 39–41 (old tabs, PostgREST cache, rollback):** the app is not in real use (Mason, 2026-11-24); Supabase reloads the schema cache on DDL; rollback is a forward migration, screen first.
- **12 (Invoice Detail):** out of this change's scope (Record Payments); listed as a follow-up.
- **19, 20, 21, 22, 23, 24, 36, 46:** a list assembled across pages that changed mid-read is refused and reloads (self-healing); a failed reload keeps Apply off (existing `invoicesFailed`); after clearing, a check with no allocations still gets the existing 100%-to-prepay confirmation; balances are far below 2^53; a farm's open invoices are tens, not thousands.
- **47, 48, 49:** a second RPC name would run the check before the replay (a lost-reply retry would then be refused); a table lock blocks every farm's invoice writes; a revision counter serves the rule rejected in 4.

## Open business decisions

None. The refusal-and-reallocate behavior is Mason's 2026-11-27 rule, applied at the server.
