# Prepay workspace: a save belongs to its customer and is finished once: behavior contract

Read at `origin/Dev` 03b255cb6f (2026-12-31). Issues #4309 (workspace items) and #4796 (first item). Mason, 2026-12-31: "fix the two
prepay screen problems next", "finish the prepay fix here".

## 1. Outcome and authority

- **Late reply:** a reply to customer A's save never changes what the workspace shows for customer B, nor a newer visit to A.
- **Lost reply:** a batch whose reply was lost is finished with the same request, after a tab change, a reload, or in another tab of the same
  browser. It is never sent as a new one by accident.
- **During a save:** the customer list, Apply, Reset and Save are locked, so nothing staged is dropped and Reset cannot look like a cancel.
  Another tab can still change customer, so that it can reach the one whose save is unconfirmed; it cannot stage or save.
- **Who:** unchanged. Admin and Office use the workspace; `batch_apply_prepayments` enforces it, the amounts and each line's customer.
- **Reuses, builds nothing new:** `useUncertainMutationIntent` with `ClearExpiredIntentButton`, as vendor payments, receiving, stock adjustments
  and new orders do. Screen only: `PrepayWorkspacePanel.tsx`, split into the save, the Apply window and the
  unconfirmed-save card because of the file-size limit. No database change.

## 2. State and failure

- **One view per customer:** the panels are a separate view for each person and customer. Changing customer, by any route, closes the Apply window and
  drops staged lines; a reply or a list that arrives later belongs to the closed view and changes nothing.
- **What is kept:** before sending, this browser keeps the key, the exact lines in order, the names to show and the expected early-pay
  discounts, under the signed-in person. If it cannot be kept, nothing is sent and the screen says so.
- **One at a time:** a person has at most one unconfirmed batch in a browser. While it stands no prepay can be staged for any customer there; every
  customer's page, and the page with none chosen, says whose it is and opens that customer. So it is found even when the customer has no prepay
  left or the list fails to load.
- **No clock decides whether money moves.** Before the first send the prepay records already on the batch's credits are noted. "Finish this save" reads them again:
  if every line now has its own new record by this person, the batch is confirmed and nothing is sent. If they cannot be read, nothing is sent.
- **Otherwise "Finish this save"** sends the same key and lines. The database holds a lock per key, answers a finished batch from its saved result and moves nothing.
  If the batch never arrived, it is applied now, once, under today's checks.
- **Dropped when:** it succeeds; the first send is refused for certain (the lines stay staged); or a repeat is refused for a reason the database gives only
  after it looked for this key's result and found none (amount, status, customer, missing record, closed month), or because the key was
  retired. A refusal made before that look-up (sign-in, role) proves nothing and keeps it, as does any lost reply.
- **After 23 hours** Finish is off (the database keeps a result for 24). "I checked the records, clear this" asks the database: it clears
  only a batch that was saved, or that two checks 15 minutes apart by the database's clock did not find, and retires the key so a late copy is refused.
- **Two tabs:** when another tab starts or settles a prepay save, lines staged here are dropped and the balances reloaded: they may be the same work.
  A tab that still shows a batch another tab settled stops offering it. A batch dropped after a refusal is never sent by any tab
  of this browser again: the person was told to enter it anew.
- **Unreadable entry:** nothing is sent or cleared; the screen says to check the invoices and report it. Same as the other screens.
- **Two tabs at once:** one tab of the browser sends at a time, from its check to its answer; the other is told to wait. So a refusal in one tab cannot cross a repeat the other has on its way.
- **No answer at all:** after 15 seconds the screen says to reload if a save hangs; the batch is kept, so it can be finished then.
- **Leaving during a save:** the view that replaces it shows that the save is still running, and reloads itself when it ends. The closing message names the customer, and is shown only to the person who saved.
- **Other person or browser:** as today. The database checks balances under locks.
- **Undo:** unchanged. A finished batch whose payment was later voided still answers "applied"; the balances are reloaded and are what counts.

## 3. Delivery

One screen PR into `Dev`. Rolling it back restores today's behavior; a kept batch is then ignored, so before a
rollback staff finish the saves that still ask for it.

## 4. Proof cases

1. When customer A's save answers after B was opened, then B's credits, invoices and staged lines are unchanged. (Fails today.)
2. When a batch is saved but its reply is lost and the person changes tab or reloads, then Finish sees that it is recorded, sends nothing, and prepay moved once. (Today: a new key.)
3. When the batch never reached the database, then finishing it applies it once.
4. When a save is running, then the customer list, Apply, Reset and Save are disabled, also after the page is reopened.
5. When the first send is refused, then nothing is kept and the lines stay staged. When a repeat is refused for its role, it is kept; for an amount, it is dropped and the balances are reloaded.
6. When a batch for A is unconfirmed, then B's page and the page with no customer cannot stage prepay and lead to A.
7. When the kept batch is past its window, then Finish is off and the checked clear is offered.
8. When the browser cannot keep the batch, then nothing is sent.
9. When the customer changes by the address while Apply is open, then the window closes and nothing can be staged under the other customer.
10. Local copy, as Office and as admin: cases 2 and 3 with the reply really dropped and enough prepay left for a second one; the prepay records and
    balances are read back; and two real tabs: one finishes what the other lost, and the same lines staged in both are saved once. A sales rep has no Prepay page.

## Not in this change

The Prepay Credits items of #4309, including the stale balance on a note-only edit; the database items of #4796.

## Challenge

Astra (`gpt-6.3-astra`, high), 2026-12-31: 43 findings on the first design, which kept its own record in the tab.

- **Changed the design:** 41, 42 led to the shared hook and the database's own clear check, which settle 2 to 5, 7, 10, 11, 16 to 18, 20, 21, 28, 31, 40. The per-customer view
  settles 12 to 15. 32: the expected discounts are kept too.
- **Accepted, as on the other screens that use the hook:** 1 (a first request that arrives after its own repeat was refused: both go
  over the same connection seconds apart, and holding every refused repeat would stop all prepay work for a day); 6; 8, 9, 43 (one browser, one person);
  33 (Finish is a deliberate click inside 23 hours, under today's checks); 34; 35 (invoice page and Payment History, then the existing reversals); 36, 37 (today's behavior until the new screen loads).
- **Settled by evidence:** 22, 26, 30 (case 10 runs the real functions as Office and reads the balances); 27 (every current key is bound to its request); 29 (the
  result is stored by the function itself); 38, 39 (cases above; 1 and 2 are first shown failing).
- **Targeted re-check of the changed design** (same day): 4 findings. Fixed: lines staged in two tabs (dropped when the other tab saves), a refused batch still
  held by another open tab (the message says to close it), a stale tab (told to close it). Accepted: the shared clear button does not say whether
  the old batch was saved; staff check the invoices first, and it is offered only after 23 hours.
- **Sol advisory at 22411cb654** (same day): 0 BLOCKER, 0 HIGH. Fixed: a wrong clock, two tabs finishing together, wording that claimed another save, a refusal held by
  another tab, a settled batch reopened, a message after sign-out, deeper reading checks, a paid-off discount warning, a hanging reply, a real two-tab walkthrough. Accepted: when a
  browser loses one of its two copies the card appears only when Save is pressed, and then nothing is sent; the shared hook does this on every screen.
- **Sol advisory at a2cbd5b783** (same day): 0 BLOCKER, 0 HIGH. Fixed: a first refusal or a hand-cleared batch another tab still held a copy of, the sign-out check, long credit lists, a
  full browser store during a refusal, the discount warning's amount, the card's wording. Accepted: the same person applying the same amount to the same invoice from another
  computer in between reads as this batch (the message says what was found, and nothing is applied); a repeat still in transit after another was refused, and a wrong clock together with a
  void after 24 hours (each needs several rare events at once); a browser copy damaged into a valid shape; the shared clear button's late reload, which is the same on every screen.
- **Sol advisory at faa693fd55** (same day): 0 BLOCKER, 0 HIGH. Fixed: a first refusal that arrives after another tab finished the same save, a save in another tab while this one's check
  fails, the reload advice before anything is kept, the discount warning on a partly paid invoice, old notes of dropped batches, two proof wordings and a race in the walkthrough. Refuted:
  "Office cannot save" (the walkthrough saves as Office). Accepted, besides the ones above: an old tab copy hiding a newer unconfirmed save after a void, and a hung save still locking the page for the next person in the same tab.
- **Sol advisory at d695e11487** (same day): 0 BLOCKER, 0 HIGH. The two-tab race came back in a new form each round, so its cause is gone: one tab sends at a time (this replaced the
  checks added for it after faa693fd55). Also fixed: a late clean-up on another customer's page, the reload advice in a reopened view, messages after sign-out, the customer in a late discount
  warning, lines lost when the look after a refusal failed. Kept on purpose: the same amount recorded meanwhile by the same person counts as this batch. Entering a lost save again on another
  computer is far likelier than meaning it twice, the message says what was found, and nothing is applied.
- **Not changed here:** 19 (Reset and stage again, as today); 23, 24 (database checks: recorded in #4796); 25 (nothing links to an invoice page).
