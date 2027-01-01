# Behavior contract: safe-save trial (Blend Recipes and New Delivery)

Date: 2026-12-22, revised the same day after the challenge below. Covers steps 1 and 2 of `2026-12-22-safe-save-PLAN.md`. Code read at `85eda980bd`; live database read the same day, read-only.

Words used here: a **request key** is the random ID a screen sends with a save. A **receipt** is the row in `idempotency_keys` the server writes, in the same transaction as the save, so a repeat of the same request returns the first answer.

## Outcome and authority

- **Result:** when a save's reply is lost, the person is told the truth (saved, refused, or "we can't tell yet"), can press again without making a second record, and is told before an edit could be lost.
- **How far that reaches:** the open form, however long it stays open; and the same browser tab, when the form is opened again within 10 minutes of the save. A closed tab, another device, blocked storage after a reload, or a longer absence starts fresh. The notices say "check the list", never "nothing saved".
- **Two pull requests.** Database first (part A). The screens (part B) merge only after part A is live.
- **Trial scope:** the recipe editor's Save, and New Delivery's Schedule Delivery. Not in scope: recipe Duplicate and Delete, "save as recipe" on a job, every other screen.

### Part A: database

One migration, three objects: `20270502130000_safe_save_request_status.sql`. No table, column, policy, scheduled job or flag. No existing function changes.

1. **`get_request_status(p_request_key text) returns jsonb`**, new. It answers "did my recipe or delivery save?" and writes nothing.
   - Who: a signed-in, active staff account (the same five roles as `retire_uncertain_request`), about their own keys only.
   - Which: only `save_blend_recipe` and `create_delivery_with_items`. Any other operation, another person's key, or a key that is not exactly `<operation>:<the caller's id>:<random id>` is refused with `REQUEST_KEY_NOT_OWNED`. Other operations store receipts that do not prove finished work (a pending notice, an empty lifecycle claim), so each needs its own check before it is added.
   - `saved`, with the recipe's or delivery's id: the receipt is for this operation, names this person and holds a valid id. An expired one that is still stored counts: the save did happen. Nothing else in the receipt is returned.
   - `in_progress`: another transaction holds this key's lock.
   - `unclear`: a receipt exists but does not prove this person's save.
   - `retired`: nothing can save under the key any more. **Not proof that nothing did.**
   - `not_found`: no receipt. **Not proof of failure:** the request may still be travelling, or its receipt expired and was removed.
   - It is `VOLATILE` on purpose: after it gets the lock it must read with a fresh view, or it could miss a save that just committed. It takes the lock shared and without waiting, so a lookup never hangs behind a save.
2. **`_keep_safe_save_receipt_30_days()`** and its `BEFORE INSERT` trigger on `idempotency_keys`, for those same two operations. A receipt that would expire within 30 days expires in 30 days. An empty, past or longer expiry stays.

**Why only two operations keep 30 days.** The first draft extended every key made for a signed-in person. That was wrong: a receiving receipt is also proof for its damage alert, whose own memory is 24 hours, so a longer life could send the alert twice. Besides the two trial saves, only `retire_uncertain_request` reads their receipts, and for longer than before it now says "recorded" at once, which is the truth. Payments (#2793) and every other save wait for the step that moves their screen.

**No purge job** (the plan had one). `allocate_payment` already deletes every expired receipt when a payment is recorded. Until payments are recorded in the app, expired receipts of every operation stay, as today; that changes no answer.

`idempotency_keys` has no direct browser write access, so the trigger sees every receipt. Recipe Duplicate and "save as recipe" use the same operation, so their receipts also last 30 days. Both keep one key in the open page until a save succeeds. If such a reply is lost and the page then stays open for more than a day, changed content under that key is refused for 30 days instead of one, until the page is reloaded.

### Part B: the shared piece and two screens

`src/hooks/useSafeSave.ts` with its notice `src/components/SafeSaveNotice.tsx`, reusing `idempotency.ts`. Then `src/pages/BlendRecipes.tsx`, `src/pages/NewDelivery.tsx`, and tests.

The server stays the authority. The screen sends a key and content; the server decides the person, the role, the quantity cap and whether the content matches the key.

## State and failure

| Outcome | When | Key | Screen |
|---|---|---|---|
| `saved` | The reply holds the record's id, or the lookup says `saved` | dropped; after "Save anyway" an earlier new record that is still unconfirmed is remembered again | Success. Recipe: close the editor and reload the list. Delivery: open the delivery. |
| `refused` | A definite database error on the first and only send | dropped; an earlier unconfirmed save that this one followed is remembered again | The error; the form unlocks with everything typed still there. |
| `refused`, earlier send unclear | A definite error on a repeat, and one more lookup does not confirm the first send | kept | The error and a notice that the earlier save may have gone through; different content asks first. |
| `unknown` | No reply, a network or gateway error, 30 seconds, or a reply without the record's id | kept | The form stays locked with one message and **Try again**. Cancel or Back still works. |

**On an unclear reply** the hook asks `get_request_status` at once, then after 2 and 5 seconds. Only `saved` changes anything. **Try again** sends the frozen content with the same key: the server returns the first answer or runs it once. It skips the duplicate-delivery check, which would find the delivery it made itself.

**Rules that always hold**
- One press sends one request. The lock is taken before anything is awaited.
- A key belongs to one operation, person, record and exact content (a digest of the exact arguments sent).
- If the server says a key belongs to other content, that is never reported as saved, and the lookup is not asked.
- A reply that arrives after the person left, changed record or signed in as someone else changes no form and opens no page. A delivery saved that way still gets its activity line, once however many tries are answered. A refusal is still reported to Sentry and shown in a note that stays until dismissed and names the order or recipe, because the person may believe it saved; when an earlier try of it may have saved, the note says so; no note if they came back and sent the same save again, because that later try has the last word. Once that person has signed out, nothing is logged or shown. A change of person while a save is being prepared sends nothing.

**Leaving and coming back.** The hook keeps the key, the digest and the time in this tab's `sessionStorage`, under operation, person and record (the recipe id, or `new`; the order id for a delivery). No name, amount or content is stored. On return the hook runs the lookup and shows a notice; it never resends, closes or overwrites the form:
- `saved`: the notice says so. New Delivery offers "Open it"; Blend Recipes reloads the list. For a new record the key stays for its 10 minutes, so the same content makes no second one. For an existing recipe it is dropped, because the recipe may have changed since.
- otherwise: the notice says the earlier save may have gone through. For a new record the same content reuses the key. Different content asks first, after one more lookup so the question says what the server knows now; yes takes a new key. An existing recipe never reuses the key on return: the same content is saved again under a new one, because a replayed answer could say "updated" while a colleague's later change is what is stored.

**Accepted limits**
- A reload loses what was typed, as today. The notice says what became of the save.
- An earlier recipe save that is still travelling after the person chose "Save anyway" could land last. The question says so before they choose.
- Two people, one recipe: the later save replaces the earlier one, as today (#3143 item 2).
- `saved` means it did save. If someone deletes a new recipe within the 10 minutes and types exactly the same one again in that tab, the first answer comes back and no second recipe is made; a fresh tab or any change makes one.
- A lookup and a "clear this request" on the same key at the same moment: the clear can say "in progress"; pressing again works. The trial screens have no such button.
- The activity line is written by the browser after the save, as today; a save confirmed by lookup gets one without the delivery number. A save confirmed only after coming back gets none: the delivery itself shows who made it and when.
- The same goes for a delivery cancelled within the 10 minutes: exactly the same one again in that tab returns the cancelled delivery. The screen opens it, so its status shows.
- Closing the recipe editor while a save is unclear asks nothing, as today; opening it again says what became of the save. New Delivery warns from the moment Schedule is pressed, and says the delivery may or may not be saved.
- This tab remembers one unconfirmed save per form. If "Save anyway" is itself left unconfirmed, the save before it is no longer remembered.
- Someone who signs out mid-save and back in as the same person in the same tab before the answer lands still gets its activity line or its refusal note. Both are true and are theirs; a different person gets neither.
- Someone who leaves mid-save and is already back on the form when the answer lands keeps seeing "may have gone through" until they save or reopen it. That errs on the safe side.

**Existing rows** are not touched. The app already deployed never calls the lookup.

**Undo.** `scripts/smoke/safe-save-request-status-reverse.sql` drops the three objects. Receipts already extended keep their date; only an exact repeat of the same save reads them. Reverse part B first; if the lookup is missing anyway, the hook treats that as "can't confirm" and Try again still works.

## Proof cases

Part A, on a full replay of every migration, as the signed-in `authenticated` caller: `scripts/smoke/prove-safe-save-request-status-real-schema.mjs`.

- A1 When any of the five roles looks up their own saved key, then `saved` with the record's id only; names, quantities, amounts and other ids in the receipt are not returned.
- A2 When someone looks up another person's key, another operation's key, or a malformed or empty key, then refused; signed out or deactivated, then refused; `anon` and `service_role` cannot call it.
- A3 When a real `save_blend_recipe` is open in another connection, then `in_progress` at once. When it commits, then `saved`; when it rolls back, then `not_found`.
- A4 When a receipt has no person, another person, another operation, or no valid id, then `unclear`. Retired: `retired`. Retired but recorded, or expired but stored: `saved`.
- A5 When the lookup runs, then no table changes, also in a read-only transaction.
- A6 When either trial save runs, then its receipt lasts 30 days, and the same request 25 hours and 29 days later returns the first answer and writes nothing. On the database before this migration the same repeat after 25 hours made a second record. Changed content under the key is refused.
- A7 When any other operation saves (`auto_draft_job`, `receive_po_items`, `allocate_payment`, `create_planned_holds`), then 24 hours as before. An empty, past or infinite expiry is unchanged.
- A8 The migration refuses outside one transaction, twice, or over a changed trial save or receipt helper; the reverse refuses once a later migration has extended the trigger, and otherwise restores the exact catalog; the migration applies again.

Part B, in the browser against a local database, with the connection cut in the middle, on both screens. Each case compares the saved record and its lines with what was typed, not only the count:

- B1 The save commits but its reply is dropped: the screen reports success by itself and there is one record.
- B2 The request never arrives: locked form, then Try again after reconnecting makes one record with everything typed.
- B3 A double click: one request.
- B4 The server refuses: the reason shows, the form unlocks, and a corrected save works.
- B5 The reply is lost and the page reloads: the notice appears, the same content makes no second record, and different content asks first.
- B6 A reply that lands after leaving, or after opening another recipe, changes nothing on screen.
- B7 A different person on the same tab: no notice and no reused key.
- B8 A save slower than 30 seconds: `unknown`; once it has committed, Try again returns that same record.
- B9 With `sessionStorage` blocked, an open form still recovers.

## Open business decisions

None.

## Challenge

`gpt-6.3-astra`, high effort, 2026-12-22, one cold round on the first draft: 73 findings. The draft was unsafe in five ways and was changed:

- A receipt was treated as proof of the current edit. Now only a receipt for this operation, this person and a valid id is `saved`, only for the exact content that was sent, and a content mismatch is never `saved` (findings 1, 6 to 10, 12, 26, 53, 69).
- `retired` was treated as "nothing saved". It no longer is (2, 38).
- A refused repeat was treated as proof that the first send failed. It is now checked, and stays unclear (3, 4).
- The 30-day rule reached every save made for a signed-in person. Now two (13 to 22, 58, 62, 66, 68, 73).
- Try again could be stopped by its own duplicate warning, and the editor could not be closed while unknown (43, 46, 51).

Also taken: the frozen request (70), the new-record key kept after a confirmed save (34), checks for a change of person before sending (30), one token per open form (47), comparing saved content in the browser proof (63). Findings 31, 32, 33, 35, 37, 42, 45, 48 and 72 are the stated reach and accepted limits above. Finding 5 (an expired key on a form left open) needs a form left open for 30 days. Finding 25: someone who lost the role can still learn the id of a record they saved; opening it stays under its own rules. Findings 11, 23, 24, 27, 39 to 41, 44, 54 to 57, 60, 61, 64 and 65 are answered by the code, the live bodies pinned in the migration, or the proof cases. Finding 67 (watching the trial): the screens report every refused save to Sentry as today; unknown saves are reviewed with Mason at the stop point.
