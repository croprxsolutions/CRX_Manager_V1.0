# A sales rep unposts and sends back only their own invoices: behavior contract

Read at `origin/Dev` 158880396c (2027-01-01), on a local database built from every migration in it.

## 1. Outcome and authority

- **Rule (Mason, 2026-10-13, `DECISION_LOG.md`):** a sales rep posts, unposts or sends back only an existing invoice under their own
  name: they are its salesperson, or it has none and they created it. Whose job it is does not matter. Admins are unchanged, and do it for
  an invoice no current rep owns. `post_invoice` and `post_invoice_group` already ask for it;
  the same test, word for word, now also guards these three (the open part of KI-03):

| Action | App function | Where the test goes |
|---|---|---|
| Unpost one invoice | `unpost_invoice` | `_unpost_invoice_replay_impl_20261015`, after it locks the invoice |
| Unpost a set of split invoices | `unpost_invoice_group` | the same function, once per invoice, in one transaction: every invoice must pass or none changes |
| Send a job's invoice back to scheduling | `transfer_invoice_to_job` | `_transfer_invoice_to_job_replay_impl_20261015`, after it locks the invoice |

- **Quotes:** `season` and `created_at` decide which quote price counts. Both become read-only for the app roles, as `expires_at` and
  `salesman_id` already are. The four functions that add a quote run with owner rights and still set them. The only direct quote writes in
  the screens are a status change and a delete; neither names these columns.
- **Other ways to undo an invoice:** voiding and deleting are admin only. Cancelling a delivery also cancels its unpaid drafts, whoever they
  belong to, and tells the admins (`20270509150000`, Mason 2027-01-01). A tank job's set (`return_field_job_invoices`) already has the
  rule. App roles cannot call the two private functions or write `invoices`.
- **Left as they are, by a recorded decision:** billing and spray details on any draft field invoice stay open to every rep (Mason,
  2026-11-21 "Drop the fix", kept 2026-12-25), and so do payments (2026-10-13 and 2026-12-21). `consolidate_draft_invoices` and the
  direct insert on `invoice_shares` stay listed under KI-03.
- **Screens:** only the wording of a failed row in "Unpost All" changes: it shows the app's plain sentence, as the other pages do. A rep sees only invoices they created or are the salesperson on. One who created an invoice that now has
  another salesperson still sees the button and is told the invoice is not theirs, as when posting.

## 2. State and failure

- **When it is decided:** on the locked invoice. The caller's profile row is then locked `FOR SHARE` and the role read again, so a new
  salesperson or role saved during the wait counts. Lock order: invoice, profile, job; the same as applying credits and prepay.
- **Retry:** the same person, still an active admin or rep, with the same key and request gets the saved result while it is kept, and
  nothing is written. That holds after the invoice went to another rep too, as posting does: it repeats what they were already told. Any new
  request is checked.
- **Refusal:** the call rolls back: no status, line, job, audit, activity or retry row changes.
- **Existing rows:** nothing is rewritten.
- **Not changed:** status, money, period and split-set checks, audit rows, signatures, owner, `search_path`, function grants.

## 3. Delivery

One database PR into `Dev`; the deployed screens work before and after it. `scripts/smoke/rep-undoes-own-invoices-reverse.sql` restores the
earlier bodies and grants.

## 4. Proof cases (real migrated schema, signed in as `authenticated`; each refusal also shows that nothing changed)

1. When a rep is the salesperson, or created an invoice that has none, then unposting it (a posted order or field invoice) and sending it
   back (an unposted invoice of an ordinary job) work.
2. When the same kinds of invoice are another rep's, or were handed to another rep, or are an admin's with no salesperson, then each is
   refused; before the change each went through. The rep it was handed to can do them.
3. When every invoice of a set is the rep's, then the set is unposted; when one is not, then none is.
4. When an admin does any of these, then it works as before.
5. When Office, a driver, an applicator or a deactivated rep tries, or the actor is someone else, then they are refused as before.
6. When a request is retried, then the first result returns and nothing is written twice; another person cannot use the key.
7. When the invoice moves to another rep, or the caller is made a sales rep or deactivated, while the call waits, then the new facts decide.
8. When anyone signed in writes a quote's season or creation date directly, then it is refused; the direct writes the screens make, saving a
   quote and rolling one over still work.
9. The reverse file restores the earlier bodies and grants, and the migration applies again.

## Challenge

Astra `gpt-6.3-astra` high, 2027-01-01, on the draft and the current function bodies, without the migration: 69 points.

- **Wording fixed above:** 1 and 66 (the rule names the three actions), 4, 24, 28, 32, 59, 60. **Proof widened:** 61 (shares, spray records, commissions
  and restricted-product rows are compared too).
- **Answered by the migration and its proof, which the reader did not have:** 2, 21, 29, 46, 50, 54, 64. Each private function runs the check right
  after its lock; the four quote functions run as owner; the preflight pins what is replaced.
- **Settled by recorded decisions:** 3, 6, 7 (shared draft edits, payments); 4, 32 (the own-name rule goes by the invoice). A rep cannot name another
  salesperson when saving, so an edit cannot hand an invoice over.
- **As today, not part of this change:** 5, 11, 13 to 20, 22, 23, 25 to 27, 30, 31, 33 to 43 and 62 (what undoing does, stale screens, retry helpers,
  set locks, periods, commissions, stock). In a set each invoice is checked on its own locked row, so one that joins late is checked too.
- **Screens:** 8 to 10, 63: the refusal says the invoice is not under the rep's own name, as for posting, and nothing was changed on screen before it.
- **Quotes:** 44, 45, 47 to 49, 53, 65: the columns are closed the way `expires_at` and `salesman_id` were; no app code writes them, and deleting a quote is a
  write to `deleted_at`, which stays open. One file, because both are about who may write what, and its undo is one file too.
- **Delivery:** 51, 52, 55 to 58: run with `psql -1` and stop on error, as every undo file here; the `Dev database` run and the release steps cover the rest.

## Business decisions

None open. The rule is Mason's of 2026-10-13.
