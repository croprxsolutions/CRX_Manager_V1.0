# Behavior contract: safe-save rollout, batch P1 (Inventory page)

Date: 2026-12-22. First rollout batch of `2026-12-22-safe-save-PLAN.md` (step 5). Batch list: `2026-12-22-safe-save-rollout-LEDGER.md`. Builds on `2026-12-22-safe-save-trial-CONTRACT.md`; its words and rules hold here unless this file says otherwise. Code read at staging `1bb8e97e4a`; live database read the same day, read-only.

## Outcome and authority

- **Result:** on the Inventory page, when the reply to **Add Inventory**, **Release** (a hold) or **Delete Item** is lost, the admin is told the truth and can press again without a second effect or a misleading error. A late reply never closes a newer form (#4334).
- **What happens today:** each keeps one key and shows the raw network error.
  - Add: a late reply closes a reopened form. An empty reply leaves the button on "Adding...". After a lost reply, pressing again works, but after a page reload it says "Inventory record already exists", with no word that it was their own save.
  - Release: one key is shared by every hold. After a lost reply on hold A, the first press on hold B is refused as another request.
  - Delete: after a lost reply the window closes with a network error, and the item may or may not be gone.
- **What the database already stops:** a second row for the same product and warehouse, a second release of the same hold, a second delete of the same row. **What it does not stop:** adding stock again after someone deleted the first row. So a repeated Add must stay the same request.
- **Who:** active admins, as today, checked by the database. The lookup answers a person about their own request even after a role change, as in the trial.
- **Not in scope:** receive, adjust and create hold (they have their own strong recovery), the inline reorder points, which warehouses, products or holds each action accepts, what a delete does to stock counts, everything else on the page.
- **Two pull requests.** Database first (part A), then the screen (part B), which needs part A live. Neither merges until the trial is merged and Mason has seen it and says to go on.

### Part A: database

One migration, after the trial's. No table, column, policy, scheduled job or flag. No existing row changes; an old receipt keeps its date. On 2026-12-22 the live database held no receipt at all for these three saves.

1. **`_safe_save_id_field(p_operation text) returns text`**, new, immutable. The one list of saves the lookup covers, with the reply field that names the record: `save_blend_recipe` → `recipe_id`, `create_delivery_with_items` → `delivery_id`, `manual_inventory_add` → `inventory_id`, `release_inventory_hold` → `hold_id`, `retire_inventory_item` → `inventory_id`. Null for anything else. Only the owner and `service_role` (which may insert receipts) can run it. A later save joins by changing this function, after its own check that it qualifies.
2. **`get_request_status`** asks that list instead of naming two operations. Every other rule of the trial stays: own keys only, exact key shape, five roles, the id only, no writes, no waiting.
3. **The 30-day trigger** uses the same list. An empty, past or longer expiry stays as given.
4. **`manual_inventory_add`** stores and returns the new row's `inventory_id`, taken from the insert itself. Nothing else in it changes. The other two already return their id when they do the work.

**Why these three may join.** Each stores its receipt in the same transaction as the finished work, as its last step, and a deferred check refuses to commit a receipt without the person and the exact request. This page is their only caller and makes their keys at random. Apart from the shared replay helpers, only `retire_uncertain_request` reads their receipts, and it treats every operation alike.

**Between the two parts** the page as it is today runs on the new database. It ignores the extra id. Its keys live in the open page only, so a longer receipt changes nothing after a reload. In a tab left open for more than a day after a lost reply, the old page's next identical Add (or first Release) is answered from that older request, where after 24 hours it used to be done afresh: it can report an add that someone has deleted since, or refuse once. Pressing again works, and no stock changes by itself. So the two parts go live close together, and open tabs are asked to refresh.

**Undo.** A reverse script restores the trial's exact lookup and trigger and the old Add body, and drops the new function. It refuses if the list, the lookup, the trigger or the Add body is no longer exactly what this migration wrote. The trial's own reverse refuses until this one is undone. Take the screen back first. The page is then back to today's behaviour, including its one gap: an add nobody confirmed, repeated after someone deleted the row, adds stock again. A tab still open on the new screen says "can't tell yet" after an Add that worked, and its new receipts last 24 hours, so open tabs are asked to refresh. Receipts already stored keep their 30 days. Applying again after an undo is a new migration.

### Part B: the screen

`src/pages/InventoryPage.tsx` and one new component. `useSafeSave` and `SafeSaveNotice` are used as they are.

**Add Inventory** follows the trial's New Recipe window: one slot for a new add (`record: 'new'`, `creates: true`), all inputs and product rows locked while a request is unsettled, the window closable except while sending, **Try again** sends the very same request without re-checking the form, and different content after an unconfirmed add asks first ("Add anyway").
- One addition: when a press ends in `saved`, the page reads that exact row by its id, with the form still locked.
  - There: success, the window closes.
  - Gone: the add did happen, but someone has deleted the row since. The page says so and only then unlocks the form; the next press is a new add, on purpose.
  - The read fails: success and the window closes, since the add did happen. Nothing is left to press by accident.
  - The answer counts only for the window and person it started with. A window closed and opened again before that answer stays locked until it comes (15 seconds at most), so nobody adds again without the news. Leaving the page meanwhile lifts the lock; the news still comes as a message.
- When the page itself learns on opening that the last add went through, it says so and says to check the list first. Pressing the same add then gets the first answer and goes through the same check.

**Release and Delete** no longer live in the row or the confirm window. Pressing Release, or confirming the delete, puts one line in a list near the top of the page ("Releasing hold: product, quantity, customer") that owns the request until it is settled. The list stays when the rows, the holds panel or the filters change. The same hold or item cannot be started twice while its line is there.
- Both use `creates: false`, and each line has its own slot (the record's id plus a new id for the line), so it never picks up what an earlier line left behind. The line sends when it appears; there is no form and nothing typed.
- The delete window names the product and the quantity shown in the list.
- A release answered `already_released` carries no id, so the page adds the hold it asked about before handing the reply to the hook. That answer writes nothing and stores no receipt; if it is lost, **Try again** gets it again.
- **Try again** on a delete first reads the row, under the same lock as the send.
  - Same quantity as the person confirmed, or no row: the same request is sent again, and the database answers with its receipt or its refusal.
  - Another quantity: nothing is sent, a message says so and stays until dismissed, and the line stays until stock has reloaded, so that a new delete shows the new quantity. If a newer reload overtakes that one, the line waits for the newer one. If stock has not reloaded after 15 seconds, **Try again** and **Dismiss** come back.
  - The read fails: nothing is sent and the line stays.

## State and failure

| Outcome | Add Inventory | Release and Delete |
|---|---|---|
| `saved` | "Inventory record added", window closes, stock reloads | "Hold released", "That hold was already released" or "Inventory item deleted"; the line goes; lists reload |
| `saved`, row since deleted | says so; form stays, unlocked | not applicable |
| `refused` | the reason; everything typed stays | the reason, naming the item; the line goes. If an earlier try is unsettled the message says so and stays until dismissed |
| `unknown` | the trial's notice, **Try again**, Cancel works | the line says we can't tell yet, with **Try again** and **Dismiss** |
| left the window or page, then the send itself is answered | message naming the product; a newer form is untouched | the same message as above; a refusal stays until dismissed |
| `stopped` | nothing | nothing |

- A press can take up to 30 seconds to send and about 35 more to check before it says "can't tell yet".
- Closing the Add window while checking gives up that check; opening it again within ten minutes of the last try checks again and shows the trial's notice.
- After a reload, or when only a later check could tell, Release and Delete say nothing: the list is the answer. A hold or item still listed can be pressed again as a new request.
- Two admins: the second release is told it was already released; the second delete is told the row was not found, or that the stock is being changed if both land at once.
- Signing in as someone else empties the list of lines and closes the Add window; nothing of the first person's is shown.
- Every message that sends the person to a list also reads that list again, and so does **Dismiss**. If that read fails, the lists stay as they were, with anything being typed in them, and a note above them says which may be out of date until a read succeeds. When stock is known to have changed, a list that cannot be read is emptied instead. The Inventory page that is open does the reading, also when the save was started on an earlier visit to it.
- The success message is about the request. If the reload that follows fails, the page shows its usual load error.

**Accepted limits**
- Reloading the browser in the few seconds while a repeated add is checked for "deleted since" loses that message; the same add pressed again is then a new one.
- When stock did not reload within those 15 seconds, **Dismiss** frees the item with its old quantity still in the list. The message that the quantity has changed stays until dismissed.
- An open delete window keeps the quantity it was opened with, also when the list behind it reloads.
- The trial's: one remembered add per tab, ten minutes, and an add delayed on the network for longer than that.
- After the page has said that the last add went through, an add with other content is a new add, without another question.
- "Add anyway" is the person's choice: if the first add then lands for the same product, the second is refused with "already exists".
- A delete sent once can still land after the stock changed, as today. Only the server could stop that ("changed since you opened it", plan D4).

## Proof cases

Part A, on a full replay of every migration, as the signed-in caller:

- A1 When an admin runs each of the three for real, then the lookup says `saved` with that record's id only, and the receipt lasts 30 days.
- A2 When the same stored request comes again after 25 hours and after 29 days, then the first answer returns and nothing is written, also when an added row was deleted in between. Changed content under the key is refused.
- A3 When a hold was already released, then the reply is as before, nothing is written or stored, and the lookup says `not_found`.
- A4 When each save is open in another connection past its lock, then `in_progress`; after commit `saved`; after rollback `not_found`, with stock and holds as they were.
- A5 When the operation is not on the list or the key names someone else, then refused. A receipt with no person, another person, another operation, or no usable id is `unclear`; a retired key is `retired`.
- A6 When other operations save, then their expiry is exactly what it was. The trial's two keep 30 days, and the trial's own smoke test still passes.
- A7 Add writes the same stock row and history line as before, and refuses the same things: not an admin, inactive admin, other warehouse, part of a whole item, existing row.
- A8 The migration refuses outside one transaction, twice, or over any changed body or trigger; the reverse restores the exact catalog and refuses over an extended list; it applies again.
- A9 A receipt inserted and committed by `service_role` works, listed or not; no app role can run the new function.

Part B, in the browser against a local database, with the connection cut in the middle. Each case compares the stock rows, quantities, history and activity lines and holds afterwards with what was meant:

- B1 The save commits but its reply is dropped: success by itself, one effect. All three.
- B2 The connection stays down: "can't tell yet"; **Try again** after reconnecting makes one effect with everything typed.
- B3 A double click or repeated Enter: one request.
- B4 The database refuses: the reason shows, and a corrected Add works. A refusal after an unclear try says the earlier one may have gone through.
- B5 #4334: an Add closed while checking and reopened for another product: the earlier answer never closes or clears the new form. When only the row check is late, the new form waits for it.
- B6 The add saves, its reply is lost, the page reloads, another admin deletes the row, and the first presses the same Add: no stock comes back, the page says it was deleted since, and a second press adds it once. The same when someone put the product back under a new row (refused, "already exists"), and when the row check is slow or fails.
- B7 Release on hold A loses its reply, B is released and the list reloads without A, the panel is collapsed: A's line still settles and both are released once.
- B8 Two tabs release the same hold: one releases, the other is told it was already released; one activity line. The same with that second reply dropped once.
- B9 Another person signs in on the tab: no line, no form, no reused key.
- B10 The save takes longer than 30 seconds. It commits while the page is checking: success by itself. It commits after the checks end: "can't tell yet", and **Try again** gets the first answer. One effect either way.
- B11 A delete is unclear. The quantity changed: **Try again** sends nothing and says why. The delete had gone through: **Try again** says so. The read fails: nothing is sent.
- B12 An empty reply, or one without an id (other than `already_released`): the lookup's answer or "can't tell yet", never a stuck button.
- B13 A release is left unclear and dismissed, then pressed again: the new line reports only its own outcome.

## Open business decisions

None.

## Challenge

- **2026-12-22, `gpt-6.3-astra` at high, 134 findings**, on the first version, with this page's code and the function bodies. What they changed:
  - Add repeats the same request (was: a fresh key after returning), says when the row was deleted since, and asks before different content. Findings 1 to 6, 8, 11 to 19, 112, 116, 129.
  - Release and Delete are owned by a list on the page (was: a component in the row, and the confirm window). Findings 22, 30 to 39, 44, 58, 115, 125, 128, 132.
  - The release function is left alone; the page adds the id. Findings 73, 90, 130.
  - A delete is not repeated over changed stock. Finding 59.
  - The reverse checks the list itself, open tabs and old receipts are covered, both parts wait for Mason. Findings 77 to 80, 88 to 93, 96.
  - The proof cases were widened. Findings 99 to 127.
  - Checked and found sound: `is_admin()` requires an active admin (62); live receipts and callers (70, 79, 82, 83); locking and the transaction guard (94).
  - Existing rules left as they are, out of scope: which warehouses, inactive products, job, program and expired holds, count history. Findings 47, 51 to 57, 60, 61.
- **2026-12-22, the one targeted re-check of what changed, same model, 17 findings.** All settled by the text above, none by a new behaviour choice for Mason:
  - The check for a deleted row has a lock, an exact id, an owner, and an answer for a failed read. Findings 1 to 5.
  - Each line has its own slot; a delete is re-read before it is repeated and names its quantity. Findings 7 to 11.
  - Contradictions in the table and in B10 and B12 removed. Findings 12 to 15.
  - Stated as limits, not built: a changed add after a confirmed one (6), and the days around an undo (16, 17).
