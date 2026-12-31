# Opening balances are settled by admin or Office only: behavior contract

Read at `origin/Dev` c8cb64c490 (2026-12-30). Production checked read-only the same day.

## 1. Outcome and authority

**Business result (Mason, Slack #crx-work, 2026-12-08 14:23Z, Taha's question 9):** the question was whether a customer's own rep should
be able to open the opening-balance invoice and record a payment on it; Mason answered that it should be admin or Office only. This is
later than his comment on #3146 (2026-12-08 05:03Z), which `20270424020000_m14_rep_scope_followup.sql` (#3426) was built from. No later
decision was found (Slack, decision log, vault, PR comments).

**Rule:** only an active admin or Office user may change what has been settled on an opening-balance invoice: payment, prepay, credit
memo or write-off, applied or taken back. A sales rep cannot, even on an own customer.

**Not changed:** who may *view* the opening invoice (Mason, 2026-12-31: the own rep still may, view only); the rep's statement and AR scope (own customers only); how an
opening balance is recorded; a rep's payments on every other invoice; a rep applying an opening *credit* (money the customer has with
us, kept as prepay) to a normal invoice.

**Every way to settle an invoice** (live `pg_proc`, every function that updates the four settled columns):

| Path | Roles today | After |
|---|---|---|
| `allocate_payment` | admin, Office, sales rep (own invoices) | rep refused when an allocation is an opening balance; the whole payment rolls back |
| `apply_prepay_to_invoice` (and its batch forms) | admin, Office; the single form also takes a sales rep | rep refused on an opening balance |
| `apply_credit_memo_to_invoice` | admin, sales rep (own invoices) | rep refused on an opening balance |
| `reverse_credit_memo_application` | admin, sales rep (own invoices) | rep refused on an opening balance |
| `unapply_credit_memo` (the whole memo), `void_payment`, `record_returned_check`, write-off and its reversal, void | admin | unchanged |
| Direct `UPDATE` of the columns | none granted to app roles | still covered by the guard |

**Design:** one `BEFORE UPDATE` row trigger on `invoices`, firing only when `invoice_type = 'opening_balance'` and `paid_amount_cents`,
`prepay_applied_cents`, `credit_applied_cents` or `write_off_cents` changes. It refuses with `OPENING_BALANCE_OFFICE_ONLY` unless the
caller is an active admin or Office user. A call with no signed-in user (database owner, scheduled job) passes:
every path above requires a signed-in user first. One trigger covers all paths, present and future, and no
payment function body is replaced.

**Screens:** Record Payments keeps the opening balance visible to a rep (the server compares the full open-invoice list) but shows
"Send this payment to the office" in place of the amount box, Auto-Allocate skips it, and a notice names the opening balance owed
and says that money left over becomes prepay. Invoice Detail hides Apply Credit from a rep on it
(Record Payment there is already admin and Office only).

## 2. State and failure

- **Existing rows:** production has 0 opening-balance invoices, so nothing already settled changes. No data is rewritten.
- **Old app during rollout:** a rep's open tab still offers the amount box; the save is refused and nothing is saved.
- **Waiting on a lock:** every path locks the invoice row before its update, and the trigger runs on that update, after the wait.
- **Retry:** a receipt already saved is answered as each function answers it today; a refused call saves nothing, its retry key included.
- **Undo:** a reviewed forward migration drops the trigger and its function.

## 3. Delivery

One PR into `Dev`. The database guard is what enforces the rule; the screen only stops offering it. A screen rollback leaves the
guard in place.

## 4. Proof cases (real migrated schema, each user signed in as `authenticated`)

1. When the customer's own rep records a payment on the opening balance, then it is refused and the balance, payments and retry key are unchanged (before the change it succeeds).
2. When the own rep splits one check between a normal invoice and the opening balance, then nothing is saved; the same check on the normal invoice alone succeeds, sending the full open list.
3. When the own rep applies prepay or a credit memo to it, or takes a credit back, then each is refused.
4. When admin or Office records a payment, or admin applies prepay and a credit and voids the payment, then each works as before.
5. When a driver or applicator tries, then they are refused as before.
6. The own rep still reads the invoice and an own customer's statement; another customer's statement stays refused.
7. Screen: the rep's Record Payments shows the row without an amount box and Auto-Allocate leaves it at zero; admin and Office are unchanged.

## Challenge

Astra `gpt-6.3-astra` high, 2026-12-30: 24 findings.
- **Fixed:** 2, 3, 4, 23 (a rep's check for the opening balance would quietly become prepay or pay a newer invoice: notice and row text
  added; a warning, not a block); 15, 19, 20 (wording above).
- **To Mason:** 1 (viewing: answered 2026-12-31, below).
- **Settled by evidence:** 5 (`canPayFullBalance` is admin only); 7 (the prepay screens are admin and Office pages; the only credit
  target picker is Invoice Detail); 10 (Office keeps exactly today's actions; the table lists them); 12 (`is_admin()` and `is_office()`
  read the active profile at the update, after the invoice lock; the payment functions keep their own checks); 13 (no path without a
  signed-in user settles an invoice; the exception matches the other opening-balance guards); 14, 16, 21 (one refused update rolls back
  the whole transaction; the prover compares invoices, receipts, applications, prepay, audit and retry keys); 17 (unchanged list check;
  the screen still sends the full list); 18 (0 rows live; the guard reads no history); 22 (live read 2026-12-30 shows both migrations' bodies).
- **Decided earlier, unchanged:** 8, 9 (the invoice keeps its recorded rep: Taha, 2026-12-10).
- **Scope note:** 11: prepay and credits are treated as payments, because either would let a rep settle the balance another way.

## Business decisions

1. **May the customer's own rep still open (view only) the opening-balance invoice?** Mason, 2026-12-31: "Yes, view only". That is
   how it is built.

## Settled for Luna

- A user whose role changes from Office to sales rep while a payment or credit form is open can still press the button; the database refuses
  the whole request with nothing changed. Accepted: no screen in the app follows a role change mid-form.
- A client that keeps running after the preflight's error can still create the objects. Same as every migration here; the apply script wraps
  the file and its ledger row in one transaction.
