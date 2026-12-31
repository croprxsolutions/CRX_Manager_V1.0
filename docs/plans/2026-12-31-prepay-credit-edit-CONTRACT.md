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

- **Every save first reads the stored credit** and brings the form up to it. A field left alone follows the stored value; a typed one stays; only what then differs is sent. An amount
  equal to the balance in cents is unchanged, however it was typed. So a note saved from an old form leaves alone a balance, reference or bucket changed since.
- **A changed balance** is sent only while the stored one is still the form's. Otherwise nothing is sent: the form shows the stored
  balance, keeps the other fields typed, and asks for the balance again. Saving then without touching the balance saves only the other fields.
- **Credit cannot be read, or is not found:** nothing is sent and the screen says so.
- **Lost reply:** the form is held on that very save, says it may or may not be saved, and Save sends the same request under the same key: it counts once. A changed balance is repeated only
  while the stored one is still the form's or already the one sent; otherwise nothing is sent, as above. A refused repeat keeps it held, since that says
  nothing about the first send; an answer that cannot be read counts as none. Cancel leaves it and reads the list again, and a newly opened form is a new edit.
- **One retry key per credit until a save under it is settled,** also after Cancel or a moved balance. The database takes only one of two different saves under one key, so a lost save that arrives
  late cannot replace a newer edit. When the lost save got there first, the new edit is not stored: the screen says so, keeps what was typed, and the next Save has a new key.
  An answer that may belong to an earlier save asking for the same is never shown as "Updated". The 23 hours count from the first send; a new edit after that has a new key. When nothing was changed while an earlier save
  has no answer, the screen says that one may still go through.
- **Another customer opened while the balance is read:** nothing is sent, now or on a second press. The read stops after 15 seconds; a save without an answer after 30 counts as a lost reply. A balance too large to show exactly is not edited here.
- **During a save,** the check included: one save at a time, and the fields and the window are locked.
- **Late reply:** the credits list is reloaded only while it still shows that customer.
- **Emptying a field** is not sent by this screen, today either, and today it still says "Updated". The screen now says it was not cleared. The database would store an empty text; letting the
  screen send it is a separate change, since an emptied check number also weakens the duplicate-check warning.
- **What is left:** a change that lands in the instant between the check and the save is not caught, including two admins saving together. Closing that needs the database to compare the
  balance under its row lock: a separate database change, kept on Mason's findings list. The same goes for a lost save still on its way after the Prepay Credits tab was left or reloaded, and for one that arrives after
  prepay was applied, voided, refunded or deleted rather than edited (as today).
  Tabs still on the old screen behave as before until they reload.
- **Undo and history:** unchanged. The audit row of a note-only edit shows the same balance before and after.

## 3. Delivery

One screen PR into `Dev`. Rolling it back restores today's behavior.

## 4. Proof cases

1. When prepay is applied after the form opened and only the note is saved, then the balance stays as applied and the note is saved. (Fails today.)
2. When the balance is retyped to the same amount, then no balance is sent.
3. When the balance is changed and nothing else happened, then the new balance is stored.
4. When the balance is changed but the stored one moved, then nothing is sent, the current balance is shown and the note typed is kept; when it cannot be read, then nothing is sent and the screen says so.
5. When a save's reply is lost, then the fields stay locked and saving again settles that same save once, whether it was saved or never arrived; when prepay was applied since, then nothing is
   sent, and the same balance typed again is really stored; when the repeat is refused, then the form stays held; when the form is opened again, then it is a new edit, and
   the lost save, arriving late, cannot replace it.
6. When a save is running, then the fields, Cancel and the window's close are locked.
7. When another customer's list was opened meanwhile, then it is not replaced. When Save is pressed twice at once, then one request is sent.
8. Local copy, as an admin: cases 1, 3 and 4 with prepay really applied from a second page, reading the credit, customer and audit rows. Office is refused by the database.

## Challenge

Astra (`gpt-6.3-astra`, high), 2026-12-31: 55 findings.

- **Changed the design:** 3, 18 to 23, 28 (every send is checked, the key belongs to the request); 8, 9 (only changed fields are sent); 11 to 15, 53 (the stored balance becomes the form's
  start); 24, 26, 32 to 34, 54 (one save at a time, locked from the check on, list guarded by the customer shown now); 10 (said plainly); 31 (a note on such a credit no longer carries a balance).
- **Named as left over:** 1, 2, 4, 5, 41, 48, 49, 51, 55 (the instant between check and save; the database comparison is its own change, database first).
- **Not caused or changed here:** 6 (equal dollars are enough: the edit sets an amount); 7, 30, 36 to 40 (database rules and parsing as today); 16 (the last note wins, as today); 17; 25 (now ended by a time limit); 35 (the
  totals already keep only the newest load); 27, 29 (a per-key lock, proven with the batch-1 receipts migration).
- **Proof:** 42 to 47 are covered by cases 1 to 8 where the screen decides; the database's own refusals are unchanged and proven elsewhere.

**Security review** (dd2c796e50): 0 BLOCKER, 1 HIGH, 2 MED, 6 LOW. The HIGH and both MEDs were about a save after a lost reply (an old answer taken for the new edit, a late send
overwriting a newer one, the first values not put back) and changed the design to a read before every save.
Its second look (ed528226dc): 0 BLOCKER, 0 HIGH, 2 MED, 5 LOW, all from guessing afterwards whether a lost save had landed. The guess is gone: the form is held on the lost save instead.
Its third look (1d09a3b534): 0 BLOCKER, 0 HIGH, 1 MED, 6 LOW, all fixed (untouched fields on a held form, a refused repeat, an unreadable answer, when the list is read again).
Its last look (5c3cd82ef4): 0 BLOCKER, 0 HIGH, 0 MED, 1 LOW, fixed (the customer totals are read again too).
The first LOWs are fixed or named above, except a
bucket that is no longer in Settings showing as "No bucket" in the form, which was there before (findings list).

**Luna** (1d09a3b534): 0 BLOCKER, 0 HIGH, 1 MED, 1 LOW. The MED, a refused repeat that frees the form, was already gone (5c3cd82ef4). The LOW was this contract's wording about an unread balance.

**Sol advisory** (92f5b6897e): 0 BLOCKER, 0 HIGH, 5 MED, 6 LOW. Fixed: no save starts after the page was left; a refused retry key frees the form to plan again; a balance others brought to the
typed amount also counts as moved; exact dollars for very large amounts; no repeat after a day; three test gaps. Accepted: a field typed to a value someone else stored, then changed again, follows
the stored one; the balance shown on a held note-only save can be older (nothing is sent from it). An unread balance stays on the form next to the message that it could not be read.

**Sol advisory** (be9be93e3d): 0 BLOCKER, 0 HIGH, 8 MED, 6 LOW. Fixed: only a clear "saved" answer counts, the list is read again when nothing was changed, and two wordings here. Accepted: a save
still on its way after its form was closed (named above); balances past $90 trillion; a device clock set back after a day; a refused retry key, which frees the form to plan again from what is
stored; a field typed to what someone else had stored; a balance read that never ends (named above); test data left on the local copy.

**Sol advisory** (f8554d1f58): 0 BLOCKER, 0 HIGH, 8 MED, 7 LOW. Fixed: a lost save arriving late could replace a newer edit, because reopening the form started a new key (accepted before; it was worse
than the old screen, so the key now stays); a balance too large to show; a read that never ends; a save starting after another customer was opened; the changelog's wording. Refuted: a refused retry key means a save
under it is stored, so the late one is refused too. Accepted: a reference typed to what someone else stored, then changed again by a third edit, follows the stored one; a device clock set back after a
day; one-cent display above $70 trillion; the balance shown on a held note-only save; reading the bucket names again during a save; a customer whose last credit was used leaving the list while open; the
old reference in the success message; the walkthrough applying prepay through the database function; its invented rows on the local copy.

**On 86677fe878:** security review 0 BLOCKER, 0 HIGH, 2 MED, 4 LOW; Sol advisory 0 BLOCKER, 0 HIGH, 6 MED, 4 LOW. Fixed: an answer to an earlier save shown as "Updated" (both found it), the day counted from the
reopened form, "Nothing was changed" while an earlier save may still arrive, a second press after another customer was opened, a stuck save locking the window, and tests for both time limits. Named above: a lost save
arriving after prepay was applied or deleted. Accepted as before: a reference typed to what someone else stored, the balance shown on a held note-only save, one-cent display above $70 trillion, the old reference in
the success message. Accepted: an unusable receipt keeps the credit's edit refused until a reload (no database path makes one).

**On d278c45846:** security review 0 BLOCKER, 0 HIGH, 0 MED, 4 LOW; Sol advisory (fifth and last round) 0 BLOCKER, 0 HIGH, 5 MED, 5 LOW. The screen was not changed after it. Fixed, tests only: a test that passed without a real save, and
the two time limits are now asserted. Accepted: a save still on its way when the device clock jumps a day ahead, or at the 23-hour mark itself (closed by the database comparison named above); a sign-in renewal that
stalls keeps the window locked until it ends or the page is reloaded, and nothing is lost; the bucket names can be read again during a save; a refused save can reload the list after the page was left; a balance too
large to show opens as 0.00 but is never sent; two warnings that do not say the moved balance may be the person's own earlier save. The rest as accepted before.
