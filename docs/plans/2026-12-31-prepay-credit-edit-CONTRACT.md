# Prepay Credits: an edit never puts an old balance back: behavior contract

Read at `origin/Dev` (2026-12-31). Issue #4309, the two Prepay Credits items. Mason, 2026-12-31: "fix the old balance problem on Prepay Credits next".

## 1. Outcome and authority

- **The problem:** Edit sends the balance shown when the form opened, even when only the note was changed. `edit_prepay_credit` stores what it is sent, so prepay
  applied in the meantime is given back: the credit shows money that was already used.
- **Result:** saving a note, reference or bucket never changes the balance. Changing the balance is refused when the stored balance is no longer the one on the form.
- **Who:** unchanged. Only an active admin can edit (`edit_prepay_credit`, `is_admin()`); Office and sales reps are refused by the database.
- **Smallest change:** the screen only, `PrepaymentManagerPanel.tsx`. The database already treats "no balance sent" as "keep it", for the stored value under the row lock. The
  locked kinds (Prepayment Manager check, overpayment, opening credit) already send none.
- **Other ways to change a credit's balance** (apply, void, refund, returned check, delete): not touched.

## 2. State and failure

- **Only what was changed is sent.** An amount equal to the form's balance in cents is unchanged, however it was typed ("500" for "500.00"). So a note saved from an old
  form also leaves alone a reference or bucket someone else changed since.
- **Changed balance:** right before every send, repeats included, the screen reads the stored balance. It sends only when that is still the form's balance, or already the typed one (an
  earlier send that lost its reply; storing it again changes nothing). Otherwise nothing is sent: the form takes the stored balance as its new start, shows it, keeps the other
  fields typed, and asks for the balance again. Saving then without touching the balance saves only the other fields.
- **Balance cannot be read, or the credit is gone:** nothing is sent and the screen says so. No amount is shown as current.
- **Repeat:** the retry key belongs to the exact request. The same request keeps its key until it succeeds; a changed one gets its own, and the check above still guards it.
- **During a save,** the check included: one save at a time, and the fields and the window are locked.
- **Late reply:** the credits list is reloaded only while it still shows that customer.
- **Emptying a field** is not supported by the database (it keeps the old value) and today still says "Updated". The screen now says it was not cleared.
- **What is left:** a change that lands in the instant between the check and the save is not caught, including two admins saving together. Closing that needs the database to compare the
  balance under its row lock: a separate database change, kept on Mason's findings list. Tabs still on the old screen behave as before until they reload.
- **Undo and history:** unchanged. The audit row of a note-only edit shows the same balance before and after.

## 3. Delivery

One screen PR into `Dev`. Rolling it back restores today's behavior.

## 4. Proof cases

1. When prepay is applied after the form opened and only the note is saved, then the balance stays as applied and the note is saved. (Fails today.)
2. When the balance is retyped to the same amount, then no balance is sent.
3. When the balance is changed and nothing else happened, then the new balance is stored.
4. When the balance is changed but the stored one moved, or cannot be read, then nothing is sent, the current balance is shown and the note typed is kept.
5. When a changed balance is saved but its reply is lost, then saving again sends the same request; when that first request never arrived and prepay was applied since, nothing is sent.
6. When a save is running, then the fields, Cancel and the window's close are locked.
7. When another customer's list was opened meanwhile, then it is not replaced. When Save is pressed twice at once, then one request is sent.
8. Local copy, as an admin: cases 1, 3 and 4 with prepay really applied from a second page, reading the credit, customer and audit rows. Office is refused by the database.

## Challenge

Astra (`gpt-6.3-astra`, high), 2026-12-31: 55 findings.

- **Changed the design:** 3, 18 to 23, 28 (every send is checked, the key belongs to the request); 8, 9 (only changed fields are sent); 11 to 15, 53 (the stored balance becomes the form's
  start); 24, 26, 32 to 34, 54 (one save at a time, locked from the check on, list guarded by the customer shown now); 10 (said plainly); 31 (a note on such a credit no longer carries a balance).
- **Named as left over:** 1, 2, 4, 5, 41, 48, 49, 51, 55 (the instant between check and save; the database comparison is its own change, database first).
- **Not caused or changed here:** 6 (equal dollars are enough: the edit sets an amount); 7, 30, 36 to 40 (database rules and parsing as today); 16 (the last note wins, as today); 17; 25 (reload; nothing is lost); 35 (the
  totals already keep only the newest load); 27, 29 (a per-key lock, proven with the batch-1 receipts migration).
- **Proof:** 42 to 47 are covered by cases 1 to 8 where the screen decides; the database's own refusals are unchanged and proven elsewhere.
