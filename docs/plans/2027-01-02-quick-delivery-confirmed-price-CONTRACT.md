# Behavior contract: Quick Delivery saves the prices the user confirmed

Date: 2027-01-02. Facts read on `34a9d7eb2f` (Dev). Related: crx-tasks #44, issue #3559 item 5. Status: challenged, re-checked and settled 2027-01-02; database PR built on that day, screen PR not started.

## Outcome and authority

- **The promise:** what is saved is what was confirmed. The order and the draft invoice carry exactly the figures on the confirmation the user pressed Create on, or nothing is saved and the user is shown fresh figures and asked again.
  - "Figures" are, for each line: product, quantity, unit, price level (tier), unit price and amount; then the order total; and, when an invoice is made now, the standing discount's percent and amount and the invoice total.
  - It is not a promise that the catalog has not moved by the moment of commit. A price changed after the save read it, or changed and changed back, does not undo a save that matches what was confirmed.
- **No new pricing policy.** The price is still the customer's tier price (a blank tier 2 or 3 price falls back to tier 1), worked out by the server. The standing discount is still taken by the database, on the invoice only.
- **Who may act:** unchanged. Admin, sales rep and office create quick deliveries, on any active customer; the server checks the role on arrival, and again after the wait on the retry key before it saves or returns a matching receipt. A refusal for a changed or unowned receipt uses the role read on arrival, as settled in `2026-12-22-quick-delivery-roles-CONTRACT.md`.
- **What the screen sends is never used as a price.** It is only compared with what the server works out and writes.

### Facts

Reproduced on this checkout's private Docker stack (649 migrations at the commit above), through the real screen signed in as an admin: 10 gallons at $10.00, invented data. "Shown" is the amount in the confirmation.

| What happened | Shown | Order saved | Draft invoice saved |
|---|---|---|---|
| Nothing changed | 100.00 | 100.00 | 100.00 |
| Price to 12.50 while the form is open | 100.00 | 125.00 | 125.00 |
| Price to 12.50 while the confirmation is open | 100.00 | 125.00 | 125.00 |
| Price to 12.50, no invoice | 100.00 | 125.00 | none |
| Customer tier 1 to tier 2 (8.00) while the form is open | 100.00 | 80.00 | 80.00 |
| Standing discount 5%, set before the form opened | 100.00 | 100.00 | **95.00** |
| Standing discount 0 to 10% while the form is open | 100.00 | 100.00 | **90.00** |
| Standing discount 5%, no invoice | 100.00 | 100.00 | none |
| Price to 0.00 while the form is open | 100.00 | refused (below cost), nothing saved | |

The confirmation never mentioned a discount. So there are two separate faults: a stale price, and a discount that is never shown even when nothing changes.

Also observed, in rolled-back calls to the real functions:
- A request that sent a unit price of 1 cent was saved at the server's price: the sent price is ignored.
- A retry with the same key and request after a price change returns the first order. The same key with a changed price is refused with `IDEMPOTENCY_INTENT_MISMATCH`.
- Admin, sales rep and office can each read the customer's tier and discount, the product prices and the discount switch.
- A delivery saved with "Create draft invoice" unticked **does** get a draft invoice when it is completed: at the saved order price (a later price change did not move it), less the customer's discount rate on that later day.
- **A throwaway prototype of the design below, 240 saves, all rolled back:** the preview, the rows saved after the discount step, and the same rows after the commit-time step were identical every time, and the commit-time step wrote no extra audit row. Covered: the three roles, all three tiers, blank tier prices, 0 to 100% discounts, repeated products, and fractional quantities.
- While a save waited on stock, a second connection turned the product off, and in another run the customer: both saves were refused by the existing guards (`PRODUCT_INACTIVE`, `CUSTOMER_INACTIVE_NEW_WORK`). In a third run the customer moved from tier 1 to tier 2 at the same price: it saved, with the line marked tier 2. The user had confirmed tier 1.
- A sales rep may create for a customer assigned to another rep. If the same key is then sent with a changed request, the answer is `DELIVERY_SCOPE_DENIED`. The identical request returns the first delivery, warnings included, even after the product and customer are turned off and the price is 0.
- A 100% discount saves a $0 invoice today. A discounted draft completed twice on one key stays one invoice with one discount line: $95.00 for 10 of 10 delivered, $76.00 for 8 of 10. An admin's own rate on the draft, then taken off again, returns to $95.00 with one discount line.

Read in code only:
- `QuickDeliveryModal.tsx`: products load once per open (`fetchData`), a line's price is set in `addProduct` (line 337) and again only when a customer is picked (`selectCustomer`). The confirmation prints that stored total.
- `_create_quick_delivery_intent_impl_20260802` (newest body `20270430160000`) reads the customer and the products itself and never reads `price_cents`. It reads products twice, once for the credit check and once to write.
- The discount line is added at commit by `_recompute_standing_discount_20261231` (`20270109100200`); the reply's `total_cents` is the amount before it.
- Standing discounts are behind `billing_m4_switch`. It starts off, and a draft made while it is off records 0%. UNVERIFIED: its value on Dev, staging and live (no hosted database was read). The design does not depend on it.
- A quick delivery's order never has the sales tax box ticked (`orders.sales_tax` defaults to false).

### Design

**Database** (one migration)

1. **New `preview_quick_delivery(p_customer_id, p_items, p_skip_invoice)`.** Read-only. Returns the figures above as one JSON object, by the same rules as the save: the same tier choice, `safe_cents_qty`, the stock unit, and the standing discount's own rounding and switch.
   - Its own body names no cost column. A signed-in user calls it with their own rights, and staff logins have no right to the cost columns. Inside the save it runs with the save's rights instead, so the promise "no cost" rests on its body, not on who calls it: the result is the same either way (D11).
   - It checks for the three roles itself.
   - It is marked STABLE, so every read in it sees the same moment: customer, products and switch cannot mix old and new.
   - An inactive product or customer is refused by name.
   - With no invoice, the invoice part is empty and no discount is worked out.
2. **`create_quick_delivery` gets one optional input, `p_confirmed jsonb DEFAULT NULL`:** the object the preview returned, exactly as shown to the user. For a new save that sends it:
   1. The preview runs again first. Different: refused before any business row is written. (The wrapper may already have cleared an expired receipt of the same key. The refusal rolls that back too.)
   2. The existing private step writes everything, unchanged.
   3. When an invoice was made, the existing `_recompute_standing_discount_20261231` runs at once instead of waiting for commit. The commit-time step then finds nothing to do.
   4. A private helper, `_quick_delivery_saved_figures`, builds the same object **from the rows just saved**. Different: refused, and the whole transaction rolls back.

   These four steps are one private function, `_create_quick_delivery_confirmed`. The public function keeps the receipt rules and calls it in the two places where it called the private step for a new save, with a key and without one. So the receipt rules are not touched, and the recovery file replaces only that one function.

   **Null means not sent.** A missing input, an SQL null and a JSON null are the same thing: no confirmation, today's rules, today's fingerprint. The new screen must never send null; its type does not allow it.

Both checks raise `QUICK_DELIVERY_PRICE_CHANGED`, which carries no amount, cost or row. The first gives the right message when a price has already dropped below cost, and uses no order or invoice number. The second is the guarantee: it catches a change that lands while the save waits.

**Screen:** pressing "Create Quick Delivery" asks for the preview and shows it. Pressing Create sends that same object back.

**Why a server preview and not the browser's own arithmetic.** The browser would need its own copy of the tier rule, the rounding, the discount and its switch, and three separate reads that can mix old and new values. The preview keeps the rules in PostgreSQL, next to the save. It is still a second copy of the tier and discount rules, because the save's own copy sits inside a function this change leaves alone; the check on saved rows means a difference can only refuse, never save a wrong amount. Running the real save and undoing it for each preview was rejected: it takes stock locks and uses up invoice numbers.

No new table, lock, flag, queue or job.

### What is compared

- The two objects must be equal as a whole, null-safe. That covers the number and order of lines, every value on them, both totals, and the discount's percent as well as its amount.
- Lines are matched one to one by position in the request, so a product listed twice is two lines.
- A saved line is reported only if it has exactly one delivery line with the order line's product and quantity, and when an invoice was made exactly one invoice line with the order line's product, place in the order, quantity, unit, unit price and amount. Anything missing or doubled is reported as empty, which never equals a confirmation. So is the whole list when the delivery or the invoice has a line that belongs to no line of this order, even at $0; only the standing discount and sales tax lines may stand alone. Invoice lines store quantity to 4 decimals, as today, so that is how the invoice quantity is checked.
- The invoice total is the saved header, so an unexpected charge or tax line also refuses. Sales tax is part of the object and is always 0 on a quick delivery today.
- A wrong shape, text where a number belongs, a missing value, or an invoice part that does not match the invoice choice is simply not equal, so it is refused. An empty invoice choice means no invoice, as today.

**When `p_confirmed` is not sent** (today's app): each line price that is sent is compared with the saved line at that position, and a difference is refused. Nothing else is checked.

### Every other way in

| Path | Under this rule |
|---|---|
| `QuickDeliveryModal` on the Deliveries page, including the customer deep link | The only app caller. Covered. |
| A call with no retry key | Same checks. Today that branch returns early; it will not. |
| A retry that finds its receipt | Checks the role again, then returns the result it has just read, before any check. It never reaches the step that writes. Today that step looks the receipt up a second time, and if the receipt expired and was cleaned up in between, it saves a second delivery at the price of that moment. That gap is closed (D7). |
| `_create_quick_delivery_intent_impl_20260802`, `_quick_delivery_saved_figures` | No app role may call them. |
| A direct call that sends no confirmation | Still accepted, as today's app needs it. The server still sets the price. A line price sent as null is a sent price that matches nothing, so it is refused. Making the confirmation compulsory once old screens are gone is a follow-up, not this change. |
| Edge Functions, scheduled jobs, offline queue | None calls it. |
| Later edits of the order or draft, the admin's own rate on a sale, cancelling, completing | Deliberate later actions with their own rules. Not changed. |

## State and failure

- **What always holds:** one transaction. A refused save leaves no order, delivery, invoice, stock, commission, notice or receipt. An order or invoice number may be skipped when the second check refuses, as with any refusal at that point today.
- **Automatic changes:** none added. Changed figures always need a new press of Create.
- **Existing rows:** none read or changed by the migration. No backfill.
- **No new pricing limit.** The existing $0 check stays on the order total only, now on the fresh figures. A $0 invoice from a 100% discount is still allowed. Below-cost sales are refused exactly as today.

### The confirmed request is frozen

| State | What the user can do | What is sent |
|---|---|---|
| Editing | everything | |
| Checking prices | form locked | the preview |
| Confirming | Create, or go back and edit, which drops the confirmation | |
| Saving | form and dialog locked | the frozen request: customer, lines, driver, date, notes, invoice choice, confirmed figures, key |
| Saved | | success, with today's stock and credit warnings |
| Refused, and no earlier try of this request ended "not known" | form unlocked; the message may say nothing was saved | |
| Refused after an earlier try ended "not known" | form unlocked; the message gives the reason **and** says an earlier try may have been saved, with a link to the Deliveries list. It never says nothing was saved. | |
| **Not known** (no reply, or one that proves nothing) | form stays locked; "We could not tell whether this delivery was saved" and **Try again** | **the same frozen request and key. No price is read first.** |

- **Try again** returns the first delivery if it was saved, whatever has changed since, with its warnings. If it was not saved, it saves it if the figures still match, or it is refused.
- **Once an outcome was "not known", it stays in doubt until a delivery comes back.** The first request can still arrive after the second was refused (a price moved and moved back), and a refusal can come before the receipt is read (the user was deactivated or lost the role meanwhile). So every later refusal on that key, whatever its code, uses the second wording above. The user may go on to fresh figures with the same key: if the earlier try was saved, its receipt is met and that delivery is opened, not a second one.
- Closing the form while the outcome is not known keeps the frozen request; opening it again shows the same message. Leaving or reloading the page loses it, as today: the key lives only in that page.
- "Proves nothing" is what the app's shared `isDefinitiveRpcRejection` does not recognise as a refusal.
- **The key** is kept until a save is confirmed. A refusal leaves no receipt, so the same key works for the new figures. If a very late first request still gets in, the next one meets its receipt: the screen opens that delivery. If a sales rep gets `DELIVERY_SCOPE_DENIED` there, the screen says an earlier try was saved and to check the Deliveries list. It never says nothing was saved.
- The confirmed figures join the request fingerprint only when sent.
- The screen's older "capability" read before each save, for databases without bound receipts, is removed: the new screen cannot run on one.

### Timing

| Case | Server | Screen |
|---|---|---|
| Something changes before the press | | the confirmation opens on fresh figures |
| A confirmed figure changes while the confirmation is open, or while the save waits | refused, nothing saved | says so, checks again, shows fresh figures, asks again |
| A price drops below cost while the save waits on stock | today's below-cost refusal, not "price changed": the write rule meets it before the second check. Nothing saved. | says in plain words that the price is now below cost, with no cost, and checks again |
| It changes and changes back | refused or saved, whichever the save saw; never anything but the confirmed figures | if the fresh figures equal the old ones, it says a price moved and moved back, and still asks again |
| The discount changes on a no-invoice delivery | not looked at, saves | |
| The product or customer is turned off during the wait | refused by today's guards | says which |
| Double click, two identical requests | one save, both get it | button busy |
| Two users on one customer | each checked on its own | |
| Deadlock, lock timeout or cancelled request | rolled back whole | a refusal, or "not known" |
| An older price check answers late, or after the form was closed | | dropped |
| The price check fails | not saved | no confirmation opens, and it says why. Old prices are never confirmed. |

A retry is protected while its receipt lasts, 24 hours, as today.

**What "changed" is measured against:** the figures the user last saw. At the first check that is the unit prices on the form, since the form shows no discount; the confirmation shows the discount itself. After a refusal it is the previous confirmation, old to new.

- **Undo and history:** going back from the confirmation writes nothing. Cancelling, voiding and editing a saved delivery are not changed. The saved order, invoice and audit rows are the record of what was confirmed, because they are equal to it.

### What the preview does not foresee

The preview works out figures. It does not repeat the save's other rules, so it can answer for a delivery that the save then refuses, with nothing saved. Seen for admin, sales rep and office (2027-01-02, the save sent the preview's own answer):

| Rule | The save's code | The screen says |
|---|---|---|
| No price set for the customer's price level | `ORDER_PRICE_MISSING` | the product has no price for this customer; set one first |
| Price below cost | `BELOW_COST_CONTEXT_REQUIRED` | the price is below cost, with no cost |
| No cost set on the product | `COST_BASIS_REQUIRED` | the product cannot be sold until an admin finishes its setup |
| Part of an item sold whole | `WHOLE_ITEMS_ONLY` | enter a whole number |
| The product's own unit is not its stock unit | `LINE_UNIT_NOT_STOCK_UNIT` | the product's units do not match; an admin must fix the product |
| The customer's commission shares do not add up to 100% | message starts `Customer commission splits must sum to 100%` | the customer's commission shares must be fixed first |

**Each is said plainly, as itself, and never as a changed price.** Only `QUICK_DELIVERY_PRICE_CHANGED` leads to fresh figures and a new confirmation: after one of these, fresh figures would be the same and the user would go round in circles. Any other refusal gets a general message, never the raw text. No pre-check is added to the preview: a second copy of these rules could drift from the real one, and the save refuses either way.

### What the confirmation shows

- The price level, then each line: product, quantity, unit, price, amount.
- **Order total.**
- With an invoice: "Standing discount 5%: −$5.00", then **Draft invoice total**. A rate above 0 that rounds to nothing shows $0.00. No rate, no line.
- With no invoice: the order total and "No invoice now. A draft invoice is made when the delivery is completed, less any standing discount on that day." The help under the unticked box says the same, and the success message says "No invoice yet. A draft is made when the delivery is completed."
  - This is the lead's wording choice, to keep the no-invoice flow as it is and describe it truthfully. Whether completion should respect the unticked box is still open with Mason (To-Do decision 35, KI-204).
- The form's own total is labelled "Order total". After a check the form takes the checked prices **and units**, and the frozen request carries them. So the form never shows an older unit than the one confirmed. The sent unit itself is not used by the server: `a0_lock_quick_delivery_line_unit` (`20270106100000`) puts the product's own unit on a new quick-delivery line whatever was sent, so an old one is not refused (D2). A price the form works out later from the list it loaded is only a guide until the next check.
- A below-cost refusal is said in plain words, with no cost.
- Many lines scroll; the totals and buttons stay in view on a phone. Existing kit parts, labels, focus handling, 44px targets and the widths in `UI_PATTERNS.md`. No restyle.

## Delivery

**Two PRs into Dev, database first.**

1. **Database PR.** The new input changes the function's signature, so the old version is dropped and the new one created in the same transaction; leaving both would make the app's call ambiguous. Nothing in the local database depends on the old one (`pg_depend` is empty). The file refuses to run unless the functions it relies on are the reviewed bodies, and restates and checks owner, security mode, `search_path` and grants.
2. **Screen PR.** Merges only after the migration is applied in that environment **and** three signed-in calls have worked through that environment's API: the preview, an old-style create, and a create that sends `p_confirmed`. The same order at release.

**Recovery that suits both screens.** The recovery file replaces one private function, `_create_quick_delivery_confirmed`, with a simpler one. The public functions, the new input and the receipt rules stay. Old and new screens both keep saving, and receipts made before or after still match. It touches no row. The old signature is not restored while any new screen may be open. The migration can be applied again on top of it.
- **Kept in recovery:** every confirmed or sent line price is still compared with the saved line at that position, and a difference is still refused. No line is silently saved at another price. A confirmation whose lines are not a list is refused the same way.
- **Cannot be fixed by recovery:** the preview. The new screen asks it before every save, so a preview that fails or shows wrong figures needs a new migration of its own. The recovery file runs only on the five reviewed functions, one version of each, so it must be reviewed again after such a migration.
- **Lost in recovery, in plain words:** the order total, price level, product, quantity and unit are not compared, and neither is anything on the invoice. So if the standing discount changes between the confirmation and the save, **the draft invoice can differ from the total the user confirmed, and nobody is told.** A saved line that a fault doubled or changed elsewhere is not caught. Use it only while the full check is refusing good saves, tell the office to check draft totals of quick deliveries meanwhile, and put the migration back as soon as it is fixed.

**Today's app against the new database:**
- Nothing changed: saves as today. Its retries still match their receipts, because the fingerprint is unchanged when no confirmation is sent.
- A line price changed, also because the tier moved: refused instead of silently saved at another price.
- **A tier that moves at the same price is not noticed**: that screen sends no tier. It saves as today, at the price the user saw, marked with the tier of that moment. Watched on screen 2027-01-02: it shows only "Failed to create quick delivery". Closing the form and opening it again loads the new price.
- **Standing discount: still not shown, as today, until that screen is replaced.** Accepted for the time between the two PRs. An open tab checks for a new version every hour and offers Reload.
- A receipt from before this change shows that a delivery exists, not that its prices were confirmed. A receipt with no owner is refused with the saved delivery named, as today.

UNVERIFIED: which bodies and which discount switch value Dev, staging and live have. No hosted database was read. The file's own checks at apply time settle the bodies; the preview follows the switch wherever it stands.

| PR | Files | Sol list |
|---|---|---|
| Database | new migration | yes |
| | recovery file, real-schema prover, migration text test, `src/types/supabase.ts`, `rpcContracts.test.ts`, smoke chain, changelog and migration records (functions are described in the migration record; nothing is added to `rpc-functions.md`) | no |
| Screen | `QuickDeliveryModal.tsx`, new `QuickDeliveryConfirm.tsx` | yes |
| | their tests, two local browser specs, `QUOTE_TO_DELIVERY.md` | no |

The cost-exposure allowlist key is made from the live function body, so it is re-keyed in the release close-out, as for every function change, with an entry for the preview. The reply's `total_cents` stays the order total and is documented as that; no screen reads it. None of the files in PR #4901 is touched.

## Proof cases

Database: a real migrated local database, each call as the signed-in role. Screen: this checkout's Docker stack through the real screen. Invented data only. Each mismatch in the table above is first shown failing on today's version (done).

- D1 When the confirmation matches, with and without an invoice, for each role, then every row equals what the `20270430160000` version writes for the same request. Ids, document numbers, clock times, and the receipt's fingerprint are left out.
- D2 When a price rises or falls, the tier moves (also at the same price), or the discount rate moves (also when it rounds to the same cents), then `QUICK_DELIVERY_PRICE_CHANGED`, every table is unchanged and no receipt is left. Two prices that change but leave the same total are refused too. A product unit that changes is refused the same way, and a stale unit sent with the right confirmation saves. A price below cost at the first check says price changed; one that drops below cost while the save waits on stock gets today's below-cost refusal, with nothing saved.
- D3 When there is no invoice, then a changed discount or switch does not refuse.
- D4 When a second connection commits each of those changes, or turns the product or customer off, while the save waits on the key and on stock, then it is refused, or saved exactly as confirmed. Also with a lock timeout: nothing is left, and the same request then works.
- D5 When the preview runs, then it equals the saved rows before and after commit, over at least 200 mixed saves: roles, tiers, blank tier prices, rates 0, 0.01, 3.01, 33.33 and 100%, the switch on and off, half-cent amounts, repeated products, fractional quantities, and a 200-line order. Also $0 lines of a product an admin marked as a no-cost item, the only kind that can be sold at $0. One discount line at most, and no extra audit row at commit.
- D6 When a saved line is removed, doubled or altered by a test trigger, an invoice line gets another product or place in the order, a charge line is added, or the delivery or invoice gets a line that belongs to no line of this order (also at $0), then refused.
- D7 When the identical request is sent again after the price, product and customer changed, also by a rep for another rep's customer, then the first result returns and nothing is written. An old-style retry of a receipt from before the migration still returns it; an unowned one is refused as today. When the receipt expires and a second connection cleans it up during the retry, then the first result still returns and no second delivery is saved. When the user loses the role or is deactivated while the retry waits, then refused.
- D8 When a refused request is confirmed at the new figures with the same key, then one order is saved.
- D9 When the new create call with `p_confirmed` is made by name through the real API, then it saves, and refuses a changed price. When today's app calls, by name, through the real API after the function was replaced, then unchanged prices save, a changed price is refused, and the discount is not checked. Record what that screen shows.
- D10 When there is no key, then matching saves and mismatching is refused. When the confirmation is malformed, then refused. When it is missing, SQL null or JSON null, then all three are "not sent": same result, same fingerprint. When a driver, an applicator, an inactive user or nobody calls either function, then refused.
- D11 The preview, as each role on a customer assigned to someone else, returns the figures and no cost; neither it nor the new refusal contains a cost or a row. Run with the owner's rights, as inside the save, it returns the same object, and its body names no cost column.
- D12 Exactly one version of each function; grants as written; a drifted body is refused; after the recovery file both an old-style and a new-style save and retry work, both still refuse a changed line price, a changed discount is no longer noticed, a malformed confirmation is refused, and the migration applies again. Recovery refuses a drifted or second version of any of the five functions.
- S1 When a price, tier or discount changes before the press, then the confirmation shows the fresh figures, and the saved order and invoice equal them.
- S2 When it changes with the confirmation open, then nothing is saved, old and new are shown, and only a second press saves. When it has changed back, then it says so and asks again.
- S3 When the save is refused for one of the reasons the preview does not foresee, then the screen says which, plainly, and does not say a price changed. When the product's unit changes while the form is open, then the confirmation shows the new unit and the save works on the first press. When the price falls to $0 or below cost, then nothing is saved and the reason is shown with no cost.
- S4 When the check fails or is slow, or the form is closed or reopened meanwhile, then nothing old is confirmed.
- S5 When the reply is lost, then the form is locked, Try again sends the same request, and one delivery exists, also after the price, product and customer changed, and also after closing and reopening the form. Stock and credit warnings still show. When the retry is refused instead (price changed, or the user was deactivated), the message says an earlier try may have been saved and links to the Deliveries list.
- S6 When saving, then no field can be edited and a double click saves once.
- S7 When "Create draft invoice" is unticked, then the three messages read as above and completion makes the draft as today.
- S8 Many lines at 360px: totals and buttons stay reachable, by keyboard too. Sign out from this tab and from a second tab with the confirmation open and with an unknown outcome.
- S9 **Downstream:** deliveries made each way are completed in full and posted by the real functions. One invoice, one discount line, and the posted total equals the confirmed invoice total. For a part delivery, the total follows the delivered quantity as today. For a no-invoice delivery, the draft made at completion is the order total less that day's rate. An admin's own rate on the draft, and taking it off, work as today.

**Database PR, run 2027-01-02:** D1 to D8 and D10 to D12 pass in `scripts/smoke/prove-quick-delivery-confirmed-price-real-schema.mjs`. D9 was run by hand on this checkout's Docker stack: today's screen and the three named calls behave as written, and while the function was replaced under a running API no old-style call failed. The preview answered about a second later.

## Known limits, not changed here

- The credit-limit warning counts the order total before the discount, and reads prices a moment before the lines are written. If a price moves between those two reads the warning can be worked out from the other price.
- The draft's date, sales tax on quick deliveries and the optional retry key are other items of #3559.
- A request repeated after its 24-hour receipt expires is a separate recorded item (v0.6.0 accepted issues, item 20). Those lines are carried over as they are.
- The app's shared safe-save helper would also remember a save across a reload. Moving Quick Delivery to it is batch F3 of its own rollout, with its own receipt rules, so it is not done here.

## Challenge

`gpt-6.3-astra`, high, 2027-01-02, packet review, 82 findings. Settled the same day: the contract above was corrected, or the counterexample was answered by a run or a code line.

| Findings | Settled |
|---|---|
| 8, 9, 45, 46, 47, 49, 77 | **Design changed** to the server preview. 8 and 9 also cannot happen: `assigned_tier` is NOT NULL and limited to 1, 2, 3, and tier prices are limited to whole cents. 45 and 46: staff logins read every customer but not costs. 47: what "changed" is measured against is now stated. |
| 2, 3, 4, 5, 6, 7, 10, 15, 78 | **Comparison changed** to one whole-object, null-safe comparison by position, with quantity, unit, tier, line amounts and the discount percent. 78: one structured input, yes; a second save function, no, one is enough. |
| 13, 14, 16, 79 | **Order changed:** the existing discount step runs first and the saved rows are compared. 240 saves showed no difference after commit. |
| 12, 19, 29 | The switch file is `20270117140000`: the rate is stored with the invoice, as 0 when the switch is off, and not read again. Tax defaults to off, and any tax line refuses. D4, D5. |
| 17, 18, 60 | 17: $0.00 is shown. 18: saves today and still will. 60: wording aligned, behavior kept. |
| 22, 23, 24, 27, 28 | **Promise defined.** 22 was real: tier is now compared. 23 and 24 disproved by run: existing guards refuse. 27: the first check now runs before the below-cost rule. |
| 25, 26 | Exist today, not made worse. 25 is listed above. 26: the screen sends one line per product. |
| 30, 31 | A failed save rolls back whole. The notice and activity tables have no trigger that sends anything out. Skipped numbers stated. D4. |
| 32, 34, 38, 39, 41, 43, 48, 50, 80, 81 | **Retry changed:** frozen request, locked form, the same request sent again before any price is read. 32 and 38 were reproduced and the identical request recovers both. 34: a reloaded page holds no old key. |
| 33, 35, 36, 37, 42, 44 | Wording corrected. The receipt lines themselves are carried over unchanged. |
| 40 | The no-key branch goes through the same checks. D10. |
| 51, 54, 55, 57 | Specified above. S2, S4, S8. |
| 52, 53 | Exist today and do not change what is confirmed: the confirmation shows the invoice choice and the real quantity. Not changed. |
| 56 | D9. |
| 58, 59 | **Corrected:** with no invoice the discount is neither read nor compared. D3. |
| 61, 62, 21 | Run: one invoice, one discount line, for full, part and repeated completion and for an admin's own rate. S9. |
| 11, 20, 63, 64, 65 | 11: a total too large for the browser to hold exactly would not match, so it is refused. 20: documented, no reader. 63: no existing row is touched. 64: stated. 65: no storage added, the saved rows equal the confirmation. |
| 1, 66, 82 | Today's app keeps its discount omission until its screen is replaced; stated. Making the confirmation compulsory is a follow-up. |
| 67, 68, 69, 70, 71 | **Rollout and recovery changed:** checks at apply, an API check before the screen PR, and a recovery file both screens can use. |
| 72, 73, 74, 75, 76 | 72 and 73: stated. 74 and 75: proof cases corrected. 76: the refusal has its own code; no new monitoring for a screen used by staff. |

**Re-check:** `gpt-6.3-astra`, high, 2027-01-02, on `1cb6947aa6`, 12 findings. Each was checked against the code; 11 stood, and finding 2 stood only in part. This was the contract's one re-check.

| Finding | Settled |
|---|---|
| 1 recovery file brings the silent price back | **Changed:** recovery keeps the line-price comparison. What is lost is stated. D12. |
| 2 a stale unit on the form is refused for ever | The endless refusal cannot happen: the database replaces the sent unit with the product's own (`a0_lock_quick_delivery_line_unit`). **Changed** all the same: the form and the frozen request take the unit from the preview, so the form shows what was confirmed. D2, S3. |
| 3, 4 an invoice line's product or order can differ unseen | **Changed:** both are compared with the order line. D6. |
| 5, 6 a refusal after an unknown outcome can wrongly say nothing was saved | **Changed:** it stays in doubt until a delivery comes back. S5. |
| 7 a drop below cost during a stock wait gives the below-cost refusal | Behavior kept, promise corrected. D2, D4. |
| 8 today's screen misses a tier change at the same price | Wording corrected. D9. |
| 9 an expired receipt is cleared before the first check | Wording corrected: no business row is written before it. |
| 10 rollout gate did not try the new create call | **Changed:** added. D9. |
| 11 inside the save the preview has the owner's rights | Stated: the promise rests on its body. D11. |
| 12 an explicit null was not defined | Stated: null, in either form, means not sent. D10. |

**Database PR review:** two fresh read-only Opus reviews (security, drift) of `4c491488b4`, 2027-01-02: no blocker, no high, one medium (read the ledger at apply time), 11 low. Settled: a found receipt is returned as read; untied lines refuse; recovery refuses any malformed confirmation and checks all five functions; the shared line rules are named in the migration as not pinned, with the reason; the refusals above are listed.

## Open business decisions

None for this change. To-Do decision 35 (should completion respect an unticked "Create draft invoice") stays open and is not decided here.
