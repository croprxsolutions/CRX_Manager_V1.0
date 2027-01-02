# Posting a split warns about every payer: behavior contract

Read at `origin/Dev` 092a251ac3 (2027-01-02). Both gaps were reproduced first: the credit gap with failing screen tests, the deleted share
on a local database built from every migration (`post_invoice_group` posted INV 1 of 2 after `delete_invoices` removed the other).

## 1. Outcome and authority

Posting one invoice of a split posts all of them. Two things are said before that happens, and neither blocks the post:

1. **Credit limit, on the invoice page.** Every payer this post bills is checked, not only the one on screen. The banner names each payer who
   is over. It comes after the post question is confirmed, as today. Continue Anyway covers exactly the warnings it showed: a new payer, or a
   different amount, warns again. A limit that cannot be read still stops the post (Mason, 2026-10-26), whoever else is over.
   **The amount is counted once.** A saved invoice is already in the customer's open balance (`customer_credit_exposure` counts drafts), and the
   old check added it a second time, so it warned too early and named too large an amount. This corrects single invoices too. A new order is
   not saved yet, so its check still adds the amount.
2. **Deleted share, on every screen that posts a split.** When a payer's invoice in the split was deleted, the post question says whose, which
   invoice and how much, and that they will not be billed. It is said before the post question is answered. Staff can post anyway (**Mason, 2027-01-02: warn, do not refuse**).

Screens only. Who may post, what posts and every amount stay as they are; no migration.

| Way to post a split | Deleted share warning |
|---|---|
| `InvoiceDetail.tsx` | added to the post question |
| `FieldApplicationInvoice.tsx` | added to the post question |
| `Invoices.tsx`, several at once | added to the post question, for every split in the selection |
| `OrderDetail.tsx`, post the drafts | added to the post question |
| `FieldAppSplitInvoiceEditor.tsx` | already refuses; not touched |
| `FieldInvoicesUnpostedPanel.tsx`, `OfficeCockpit.tsx` | leave splits out |
| A sale split by field, one draft deleted | none: the database already refuses to post the rest |
| `post_invoice_group` called directly | unchanged: still posts, by the decision above |

**What counts as a deleted share:** an invoice still in the group, deleted, not `cancelled`, whose customer has no live invoice in that
group (live: not deleted, not voided). Each deleted invoice is listed. `delete_invoices` keeps the group and the status (draft, unposted or voided). A payer taken off a split by a re-save is `cancelled` and leaves the group, so it is no deleted share. Re-saving skips a deleted payer (Mason, 2026-06-24), which stays as it is.

## 2. State and failure

- **The check could not run:** the screen says so and does not open the question, as the license check does.
- **Something changes while it is checked or confirmed:** the post question belongs to the invoices and versions it was opened for. If those
  changed on the screen, Post stops and says to check again. A later delete by someone else changes the group's members, and the server refuses a
  post whose members or versions differ from those loaded. Both warnings are a snapshot: another invoice saved for the same customer in the
  seconds between is not seen, as today.
- **Several invoices for one payer:** their amounts are added and checked once.
- **Permissions:** the read uses the person's own access. A sales rep sees only invoices they created or sell, so a deleted share in another
  rep's name is not shown to them. Every screen that makes a split puts one salesperson on all of it, so this needs a later change of rep.
  Showing it would disclose another rep's customer; admins and office see all.
- **Older open tabs** keep posting without the new warnings until they reload.
- **Double click, retry, undo:** unchanged. Nothing new is stored.

## 3. Delivery

One screen PR into `Dev`. Nothing in the database changes, so any order of release works. Undo by reverting the PR.

## 4. Proof cases

1. When another payer in the split is over their limit, then the banner names them, nothing posts, and Continue Anyway then lets it post.
2. When two payers are over, then both are named.
3. When a payer not named in the overridden banner goes over, then it warns again.
4. When another payer's limit cannot be read, then it stops with no Continue Anyway.
5. When a payer's invoice was deleted, then each of the four screens names the payer, invoice and amount, and still posts on confirm.
6. When the payer has another live invoice in the split, or the deleted row is cancelled, then there is no warning.
7. When the read fails, then no post question opens.
8. When no invoice is in a split, then nothing extra is read and the question is as before.
9. On a migrated database, the exact read returns the deleted member to an admin and to office, and another rep gets nothing.
10. When the page moves to another invoice, then the last one's credit warning and Continue Anyway do not carry over.
11. When the payers are within their limits with this split counted once, then there is no warning.

## Challenge

Astra (`gpt-6.3-astra`, high), cold, 2027-01-02: 49 findings. How they were settled:

- **Changed the contract:** the double count (3 findings); Continue Anyway tied to the exact warnings, and an unreadable limit outranking an
  over-limit one (5); the question tied to the invoices it was opened for (4); when each warning appears (3); what a live invoice and a deleted
  share are (4); a cut-off or failed read stops the question (4); old tabs, undo and the extra proof cases (6).
- **Settled by the database:** customer, number and total can never be blank on an invoice; a new Split Billing set already refuses a plain delete.
- **Narrowed:** the deleted-share promise covers what the signed-in person may read (6).
- **Declined:** the remaining points asked for behavior that is unchanged here, or for a server refusal, which Mason's answer rules out.

An independent review of the code then asked about a **sale split by field**. Deleting one of its drafts also cancels it, so the warning stays
silent. Proven on the local database (2027-01-02): the database refuses to post that split at all
(`SPLIT_INVOICE_GROUP_PROVENANCE_REQUIRED`), so nobody is skipped, and "post anyway" would be untrue. That older refusal is unchanged.

## Business decisions

None open. Settled: a deleted share warns and can still be posted (Mason, 2027-01-02).
