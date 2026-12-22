# Plan: one safe way to save, used by the whole app

Written 2026-12-22 for Mason. Status: **proposal, waiting for Mason's go-ahead. Nothing has been built or changed.**
Based on staging at `64ed2d6afd` (Dec 22) and the 622 issues open that day.

---

## Part 1: The plan in plain English

### The problem

When someone presses Save, the app sends a request to the database and waits for the reply. On a slow connection the reply can arrive late or never. The save may have worked, but the screen doesn't know.

Each screen handles that in its own way. We found about 380 places where the app saves something, and more than 20 homemade ways of protecting them. A few screens are excellent. Many have gaps.

**211 of the 622 open issues are this one problem**, and 67 of those can affect money or stock. We have been fixing them one screen at a time.

### What goes wrong today

I checked each of these in the code. I have not reproduced them in the running app.

| Where | What can happen |
|---|---|
| Invoice page: Record Payment | The reply is lost and the page is reopened. Entering the payment again can record it twice if it has no check or reference number. With a number, the database warns. (Issue 4264) |
| Quotes: Schedule Job | A lost reply on one section can block scheduling the next section until the page is reloaded. |
| Invoice page: typing | The boxes stay open during a save, so typing at that moment can be lost. |
| Vendor bills and purchase orders | Two people edit the same one. The second save replaces the first with no warning. |
| Settings: sales tax, fuel surcharge | Same: the last save wins with no warning. |
| Loader worksheets | Two people mark different loads done. The second save erases the first. |
| Legal application records | Two people edit the same record. The last save wins with no warning. |
| New delivery | If you leave while it is saving, the late reply pulls you back to the new delivery. |

### The fix

Build **one shared "safe save" piece** and move the screens onto it in small batches. Every screen that uses it will behave the same way:

1. A double click sends one save.
2. If the database says no, you see why, and you can fix it and try again.
3. If the reply is lost, the app says so and **asks the database whether the save happened**. It doesn't guess, and it doesn't invite you to enter it again.
4. That still works after you leave the page or reload it.
5. A late reply never moves you to another page or changes a different record.
6. If a different person has signed in, they never see the first person's result.
7. What you type during a save is never silently lost.
8. If someone else changed the record since you opened it, you are told before you overwrite it.

### The order of work

| Step | What | Roughly how many pull requests |
|---|---|---|
| 1 | Two small database changes: a "did my save happen?" lookup, and keeping save receipts for 30 days instead of 24 hours | 2 |
| 2 | Build the shared piece and prove it on **two screens: Blend Recipes and New Delivery** | 1 or 2 |
| **Stop** | **I show you both screens working on a bad connection. We continue only if the piece held up.** | |
| 3 | An automatic check that stops new screens from skipping it | 1 |
| 4 | Invoices, payments and vendor bills | 3 or 4 |
| 5 | Purchase orders, stock and receiving | 3 |
| 6 | Quotes, orders, customers and returns | 4 |
| 7 | Field work and deliveries | 4 |
| 8 | Settings, products, vendors and team notes | 3 |

A *pull request* is one reviewed package of changes. The total is about 20, each small enough to undo by itself.

**Why not start with payments?** I first suggested that. I changed it because a brand-new piece should prove itself where a mistake is cheap. Payments then come first after the pilot.

**Timing:** steps 1 to 3 can start now. I recommend holding step 4 until the December close and the year-end release are finished, so invoice screens don't change in the middle of them.

### What you should expect

- **91 issues** look fixable by the shared piece alone.
- **106 more** need it plus a database change or a fix to how the screen loads.
- **14** need their own separate fix.

These are estimates from reading the issues, mostly not in full. An issue is closed only after its own steps are tested, never because its screen was moved.

### What it won't fix

- Wrong math, missing features or layout problems.
- Screens that *load* old information. About 33 of the 211 are that. They need the shared loading piece you already have.
- Working with no signal. The field app's offline queue stays as it is.

### Choices you already made that stay as they are

- Mass editing jobs sends a new request on every click.
- The applicator's phone entry doesn't remember an unfinished save after a reload. This can record a pass twice, and the office gets a warning. It stays that way unless you change it.
- Before re-entering an unconfirmed payment, staff check it and confirm.
- When two people edit the same quote or customer, the second person is stopped and told. I'll use the same rule everywhere else.

### What could go wrong

| Risk | How the plan handles it |
|---|---|
| One faulty shared piece breaks many screens | Two-screen proof first, small batches, each one can be undone |
| It grows into something too complicated | Written limits (Part 2). If reviews find a new serious problem three times in a row, we stop and rethink |
| It collides with the overnight fixers and other sessions | One session owns a screen at a time. Before each batch I check open work and list the screens it will touch |
| Taha's areas | He reviews anything in his areas, as today |

### What I need from you

One decision: **go ahead with steps 1 and 2?** Those end at the stop point, where you see it working before anything wider happens.

---

## Part 2: Technical detail for the builder

### 2.1 What exists and what we do with it

| Piece | Today | Plan |
|---|---|---|
| `useIdempotencyKey` | 107 non-test files; in memory; optional 10-minute `persist` in two places | Keep. The new hook uses it underneath |
| `isDefinitiveRpcRejection`, `getIdempotencyBindingRejection`, `getIdempotencyMismatchResult` (`src/lib/idempotency.ts`) | Tell a refusal from an unknown outcome | Reuse. Add one "record changed" class |
| `runCriticalAction` | 33 files; loading flag, toast, Sentry only | The new hook takes over its job on migrated screens |
| `useUncertainMutationIntent` (1,407 lines) | About 10 stock and purchasing screens | Leave alone. Do not extend it or move its screens in this plan |
| `usePaymentRecovery` | Payments page | Leave alone. Reuse its confirm-before-re-entry wording and rule |
| `useUnresolvedIntent` | Two screens | Blend Recipes leaves it in the pilot |
| `useLoad` | About 21 files | Used for the late-*read* issues, not part of this hook |
| Offline queue | One operation, `complete_job` | Stays separate. Shares only the reply classifier |

### 2.2 The contract for `useSafeSave`

Each line becomes at least one test.

1. **One press, one send.** The claim is a synchronous ref, taken before any await, per operation and record.
2. **The key belongs to operation + person + record + exact content.** An outcome on record A can never block or answer record B.
3. **Three outcomes only:** `saved`, `refused`, `unknown`. A missing or malformed reply is `unknown`, never `refused`.
4. **Refused:** drop the key, unlock the form, show the reason. `record changed` is its own refusal with a Reload action.
5. **Unknown:** keep the key and block an *edited* resend of the same record until the outcome is known. An identical retry is always allowed.
6. **Settle by asking.** Call the lookup (2.3). `saved` shows the normal success and result. `not found` is not proof of failure while the request could still arrive, so it offers only the identical retry.
7. **Survives leaving and reloading.** Store the key, operation, record, content fingerprint and time. Do not store customer names or amounts. Default window 10 minutes in the tab. Money and stock use 23 hours, matching `SAFE_RETRY_WINDOW_MS`.
8. **After a reload, a create is never sent silently under the old key.** Staff are first shown that an earlier save is unconfirmed. Otherwise a genuine second, identical payment would be swallowed.
9. **Late reply:** if the record or visit changed, change nothing on screen and do not navigate. Show one message naming the record that saved.
10. **Right person:** compare the signed-in person at send and at reply. If different, show nothing and leave the record for its owner.
11. **Typing:** the form is locked while saving by default. Autosave opts out and tracks edits made during the save.
12. **The full reply goes back to the caller.** Screens need new ids and `row_version` values.
13. **Storage unavailable:** still works in memory. A money screen may choose to refuse instead, as Payments does.

**Limits.** Allowed options: record scope, window, lock or autosave, a reply validator and a caller-supplied "did it land?" check. Multi-step saves, loops with partial success, uploads and the below-cost approval box stay in the screen, which calls the hook once per send. If a screen needs another option, that screen keeps its own code and is recorded as an exception.

**Lesson to carry in:** the earlier attempt to fix the recipe editor (issue 3136) kept one key per open editor and produced four new serious findings. That is why rule 2 ties the key to the exact content.

### 2.3 Database work

**D1. Read-only lookup, `get_request_status(p_key)`.** New function, no table change.
- Returns `saved` with operation and result, `in_progress`, `retired` or `not_found`.
- `SECURITY DEFINER`, fixed `search_path`, execute for signed-in staff only.
- Answers only for the caller's own requests: receipt actor equals `auth.uid()`. For receipts with no actor, return the state only when the key's person part matches, and never the result.
- `retire_uncertain_request` is not a substitute. It writes, and it can permanently retire the key.

**D2. Receipt lifetime (issue 2793, still true).** Receipts expire after 24 hours, and a retry after that runs as new.
- Raise the default and every explicit 24-hour writer to 30 days. `split_product_stock` already never expires; leave it.
- Add a daily purge job. None exists today.
- Size: 170 live rows over about 5 days, and 9.5 MB including indexes. 30 days is about 1,000 rows, estimated at 55 MB. The sample is short, so re-measure after two weeks.
- Red-first proof: retry after expiry writes a second row today, and does not afterwards.

**D3. Bind the remaining key-only functions, in the batch that needs them.** About 160 app-called functions bind the key to the person and exact request. About 100 check mostly the key alone. A live catalog check on Dec 22 confirmed:

| Bound to the request | Not on the shared binding |
|---|---|
| `save_blend_recipe`, `create_delivery_with_items`, `create_job_from_quote_section`, `save_field_app_invoice`, `update_vendor_bill` | `save_quote`, `save_customer`, `save_purchase_order`, `save_invoice`, `post_invoice`, `void_invoice` |

Some in the second column have their own partial check. `post_invoice` compares the invoice, person and version, and `allocate_payment` stores its request. Read each body before changing it. A screen cannot use content-based recovery until its function is bound. Both pilot functions already are.

**D4. "Changed since you opened it" checks, in the batch that needs them.**
- Database functions: `save_invoice` (today it checks line prices only), `save_field_app_invoice`, `save_purchase_order`, `update_vendor_bill`, `save_job_applied_record`, `update_field_app_invoice_billing`, `set_order_sales_tax`, `edit_prepay_credit`, `save_vendor`.
- Direct table writes: money settings, loader worksheet loads, inline product and stock edits, customer discount and crops, quote decline and cancel.
- New arguments default to null so an older open tab still works. Null means unchecked, so make it required one release later.
- Use one error naming pattern for all new ones, so one classifier reads them.
- A live catalog search on Dec 22 found no version check in any of these functions, apart from the `save_invoice` price check. It was a text search, so read each body before building.

### 2.4 The pilot

| | Blend Recipes | New Delivery |
|---|---|---|
| Why | Edit form, contained, no direct money or stock write | Create, then moves to a new page; has the reload and leave problems |
| Function | `save_blend_recipe` (bound) | `create_delivery_with_items` (bound) |
| Issues | 3136, 3139, 3143, 4357 | 4369 |
| Beyond the hook | Concurrent edits, unit outage and unreadable price are separate parts of 3143 and 4357 | Items 4 and 5 of 4369 are read problems |

**Pass:** all contract tests pass; both screens lose more homemade guard code than they gain; no new option was needed beyond 2.2; the final review has no serious finding.
**Fail:** the same part gets a new serious finding in three reviews, or the hook needs a special case per screen. Then stop and report to Mason. The database changes are useful either way.

### 2.5 Batches after the pilot

- **Invoices, payments, bills.** `InvoiceDetail` (Record Payment 4264, typing during a save, then Post and Void), `FieldApplicationInvoice`, `VendorBillDetail` edit, `PaymentHistory` void and return (4075, 4076, 4079, 4080, 4084). Pull request 4312 changed `InvoiceDetail` and landed on staging after this read-through, so re-read that page first. Field invoices save in several steps and go last.
- **Purchasing and stock.** PO edit version check; `NewPurchaseOrder` durability (re-read it first: pull request 4412 landed after this read-through); add stock; release hold (key not tied to the hold); PO actions. Screens on `useUncertainMutationIntent` are not touched.
- **Quotes, orders, customers, returns.** `QuoteBuilder` (8,368 lines) gets its own pull requests, one group of actions each: create and template, schedule job, close and reopen. Draw-down and New Order are already strong and stay. Returns: Receive and Issue Credit have no busy state. The database accepts a credit only while the return is `received`, so this is a confusing-screen fix, not a proven double credit.
- **Field and deliveries.** Loader worksheets, applied records, Field Setup's four-step save, delivery actions and photos. Dispatch, Field View and the mixer's confirm are strong and stay. The dispatch database fixes (4327) have landed; wait for the dispatch screens (4421).
- **Settings, products, vendors, team.** Money settings first. Preview-then-commit product screens include the preview version in the record scope.

### 2.6 The automatic check

A lint rule (a check that runs on every change) that flags a changing `.rpc()` call made outside the hook. It starts with today's files listed as exceptions, and the list may only shrink. The repo already uses this pattern in `eslint.config.js`. Direct table writes get a second rule once the first is settled.

The "catch repeat mistakes" session is already building `stale-reply-guard` and `busy-flag-reset-in-finally` in `C:\CRX_wt\repeat-bug-checks`. Land those first, then teach them that `useSafeSave` satisfies them. Do not write a competing rule.

### 2.7 How each batch is proven

1. Write failing tests first for every gap the batch claims to fix.
2. Run the real screen against a local copy of the database with an invented farm: slow connection; reply dropped after the save; reply dropped before it; double click; leave during the save; reload; two tabs; another person signs in; two people edit one record.
3. Count the rows afterwards. The right number is the proof, not the message on screen.
4. Re-run each linked issue's own steps before closing it.
5. Reviews follow `ship.md`: Sol for database, money and inventory files, 4-hour hold where it applies, Taha's approval in his areas, `/security-review` for money, permissions and customer data. Use `plan-contract` before each money or stock batch.
6. Undo: screens revert by pull request. Database changes ship with a reverse script. Move screens off the lookup before removing it.

### 2.8 How sure we are

- **Checked directly in code or the live database's definitions:** the table in Part 1, the 24-hour expiry with no purge job, the pilot functions' binding, and the November upgrade of `save_blend_recipe`.
- **Checked and found milder or wrong:** payer shares are capped at 100% by the database; invoice Post and Void, Vendors, Supplier Pricing and batch reschedule clear their retry key when the form is reopened or changed; scheduling a second section after a lost reply is refused, not mixed up.
- **Not checked:** nothing was reproduced in a running app. About 100 of the roughly 150 stock, product and settings saves were classified by pattern. The save totals are approximate and may double-count saves shared by two areas. Right-person handling was mostly not traced.
- **Old comments mislead.** The note in `useUnresolvedIntent.ts` says `save_blend_recipe` replays on the key alone. That stopped being true in November. Builders must read the newest function, not the comment.
