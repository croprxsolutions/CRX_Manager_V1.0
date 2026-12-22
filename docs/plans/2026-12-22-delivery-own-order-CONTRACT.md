# Sales reps change deliveries on their own orders — behavior contract

Read at `b4152ceef8` (staging). Live facts read 2026-12-22, read-only.

## Outcome and authority

**Result:** an order's own rep, or an admin, controls that order's deliveries. Other reps can still move the date, so a grower is not stuck when the rep is away.

| Who | Date only (Reschedule) | Edit form, change driver, cancel |
|---|---|---|
| Admin | yes | yes |
| Rep named on the order | yes | yes |
| Any rep, order with no rep named | yes | yes |
| Rep, order named to someone else | yes | **no** |
| Driver | as today | as today (take an open delivery) |

- "The order's rep" is `orders.salesman_id`, read by the server from the delivery's order. The screen sends only the delivery id. Every delivery has an order (`deliveries.order_id` is NOT NULL with a foreign key), so "no rep" always means the order's rep is blank, for whatever reason. A sales rep cannot take over a named order: only an admin can change a named rep (`set_order_salesman`; row policy `orders_update`; trigger `guard_rep_salesman_20261015`).
- A named rep who is inactive or no longer a sales rep is still "someone else": an admin acts.
- The Deliveries page rule (2026-12-21) stays and is checked first for edit, reschedule and change driver. A rep whose Deliveries page is off can therefore not reschedule either. This change adds no page rule to cancel (#3652 stays open).
- **Smallest change:** three internal helpers (is this another rep's order; for edit and driver change, hold the order's rep then check; for cancel, lock then check the whole request), called by the four public functions below. The `_..._replay_impl_` bodies do not change. No new table, column, flag or job.

**Functions that change:** `edit_delivery`, `reassign_delivery` (office path only), `cancel_delivery`, `batch_cancel_deliveries`. All are `SECURITY DEFINER`, so the check is in the body, not in row security.

**The Edit form is refused as a whole on someone else's order, even when only the date differs.** The form can change anything on the delivery; Reschedule is the one date-only path. Its body writes only the date and the edit stamps, which also makes an Edit form that was already open out of date, so it needs no change. "Date only" means the calendar day, not the time or window.

**Every other way in:**

| Path | Rule applies? | Why |
|---|---|---|
| `batch_reschedule_deliveries` | no | date only, open to every rep by decision |
| `void_delivery`, `fix_delivery`, `cancel_order`, `void_order`, closing an order's undelivered rest | no | already admin only |
| `restore_cancelled_delivery` | no | not callable by the app |
| Driver taking an open delivery (`reassign_delivery`, driver path) | no | drivers have no orders; unchanged |
| Start and complete (`confirm_delivery`, `complete_delivery`, `start_and_complete_delivery`), brand picks | no | doing the delivery, not changing the plan; whoever is on the truck must be able to finish |
| New deliveries, quick delivery | no | creates a delivery; not part of the decision (#3637) |
| Follow-up deliveries | no | Mason, 2026-12-22: any rep may still schedule one, whoever the rep is |
| `update_order_items` | no | edits the order, not the delivery plan; its own authority is unchanged |
| Editing the customer's saved address (`save_customer`) | no | customer record, not the delivery: any rep works with any customer (Mason, 2026-10-13). A scheduled delivery shows the customer's current address, so such an edit shows on it |
| Direct row writes | closed | `delivery_items`: the app role has no write grant. `deliveries` updates are switched off by `20270429220200` |

## State and failure

- **Refusal:** `DELIVERY_OTHER_REP` (42501), raised before any business write. Nothing in the request is saved.
- **What cancelling does is unchanged**, including its effects on stock, draft invoices and, for a quick delivery, its order. This change only decides who may start it.
- **Edit and change driver:** the rep is read in a new statement after the delivery lock, so a wait on that lock is followed by a fresh read. For a sales rep the order row is then share-locked without waiting and held until the save ends, so the rep cannot change in between; while the order is being changed the answer is `DELIVERY_ORDER_BUSY_RETRY`. (Added after two reviews: the first version let a later rep change count as happening after the save.) Admins take no order lock here.
- **Cancel:** the wrapper first takes the two locks the body already takes, in the same order and with the same `DELIVERY_ORDER_BUSY_RETRY` answer (delivery, then order without waiting), and reads the rep under them. The rep cannot change between the check and the cancel. Admins take the same locks, so two overlapping bulk cancels queue instead of deadlocking; only the check is for reps.
- **Only what was checked is changed.** Every delivery is locked before its order's rep is checked. One that did not exist then is refused (edit) or left out (cancel), even if it appears a moment later. Answers for missing deliveries are as before.
- **Bulk cancel:** all named deliveries are locked in id order (the body's order), then their orders without waiting, then checked together, before anything is cancelled. If any scheduled or in-progress, not deleted delivery is on another rep's order, the whole request is refused and the message lists those deliveries (number, or id when blank). Completed, cancelled, voided and missing ones do not trigger it. What the body does with each named delivery is unchanged, including refusing the request over a deleted one that is still scheduled or in progress. A busy order is answered first and says to try again, with no list.
- **Caller re-read.** The two cancel functions re-read the caller, `FOR SHARE`, after waiting for the request key, as edit and change driver already do, so a role change made meanwhile is seen. The order is that of change driver: caller, then delivery.
- **Retry.** An exact repeat of a finished office request returns its stored result even if the order's rep changed since: it writes nothing. The answer comes straight from the saved receipt, so it no longer counts against the bulk-cancel rate limit. Role (and, where it applies, page) checks still come first. A driver's repeat keeps its own existing rule.
- **A delivery a rep made on another rep's order** follows the order, not its maker: after making it, that rep can only move its date.
- **Existing rows:** no data changes. Live today: one order and one scheduled delivery, with no rep named, so every rep keeps access to it.
- **Older app during rollout:** it still offers the buttons; the server refuses. The database half is safe to ship first.
- **Undo:** a reviewed migration restoring these four bodies as they stood just before this change (edit and change driver from `20270429220200`, not older ones) and dropping the helpers. It refuses if a body is not the one this change installed. Changes staff made meanwhile stay. A newer screen works with either database, but undoing the database removes the rule at once: the screen hides buttons and does not enforce it.
- **Order of release:** the migration needs `20270429220200` applied first and refuses otherwise. Both go live in the same release, before its screens.

## Delivery

1. Database PR: the migration, prover, decision record.
2. Screen PR. On Delivery Detail, a rep on an order named to someone else does not see Edit, Take Delivery (phone and desktop) or Cancel, and sees one line saying who can change it and that the date can be moved from the Deliveries list. If the order's rep did not load, the buttons stay and the server decides. A form or dialog already open gets the server's refusal and keeps what was typed. On the Deliveries list, selection does not change, because the same selection is used to reschedule; a refused bulk cancel says which deliveries and that none were cancelled. It merges after the database half.

## Proof cases

Database cases run in a disposable local database as real signed-in callers:

1. Rep B on Rep A's order: edit (every field, and date only), change driver (to anyone, themself included), cancel, and bulk cancel are each refused, scheduled and in progress; the delivery, its lines, order, stock, invoices, notifications, activity and request receipts are unchanged.
2. Rep B reschedules Rep A's delivery: only the date and its edit stamps change, and an older open Edit form is then refused as out of date.
3. Rep A on their own order, any rep on an order with no rep, and an admin on any order: all four succeed as before.
4. Bulk cancel of one own and one other-rep delivery cancels neither; own plus an already completed other-rep delivery cancels the own one.
5. (Real concurrent sessions.) The order's rep is changed from A to B while A's edit, driver change, cancel or bulk cancel waits: A is refused. While a rep change is open, A's edit, driver change and cancel get the busy answer; while A's edit or driver change is saving, a rep change waits.
6. A finished edit, driver change, cancel and bulk cancel repeated exactly after the order's rep changed: stored result, no second write.
7. A driver takes an open delivery, and a rep starts and completes a delivery on another rep's order: unchanged.
8. A caller made inactive while a cancel waits on its key is refused; an admin made a sales rep meanwhile is held to the rule. An admin's and a rep's overlapping bulk cancels both finish. A repeat at the rate limit gets its saved answer.
9. The helpers cannot be called by the app; the four functions keep their signatures and grants.
10. A sales rep cannot make themself the rep of a named order.
11. The migration applies on the full chain; the undo restores the four earlier bodies exactly.

Screen cases, component tests plus a browser check: own order, no-rep order, other rep's order, admin and driver on Delivery Detail at phone and desktop width; a mixed bulk cancel; rescheduling another rep's delivery.

## Business decisions

**Settled (Mason, 2026-12-22):** "limit reps to their own orders". When the rep is away, other reps may move the date only. An order with no rep is open to any rep. The rule covers cancelling.

This narrows, for changing a scheduled delivery only, "Sales reps work with ANY customer" (2026-10-13). That decision stands for customers, quotes, bookings and invoices.

## Challenge record

One cold challenge, 2026-12-22 (`gpt-6.3-astra`, high): 106 findings. What changed:

- **Corrected:** bulk cancel now checks everything before cancelling anything, and no longer claims deleted deliveries are skipped; cancel reads the rep under the order lock; the release order, undo boundary, retry wording, screen rules and proof cases above.
- **Settled by evidence:** a delivery always has an order (NOT NULL and foreign key, read live); reps cannot rename a named order's rep (policy and trigger, read live); all office roles and reps can read orders, so the screen can know the rep; the reschedule body writes the date and edit stamps only.
- **Already Mason's answer:** another rep moves the day only, and does not assign the driver; a no-rep order is open to any rep, cancelling included.
- **Kept as today, outside this decision:** starting and completing deliveries, brand picks, what a cancel does to stock, invoices and quick-delivery orders, and existing list wording after a reschedule that skipped a row.

One targeted re-check of the corrected parts, same day: 11 findings.

- **Corrected:** admins take the same locks up front (overlapping bulk cancels could deadlock); repeats return the saved receipt directly; the migration also refuses if direct delivery updates are still open; undo, busy-order and deleted-row wording; two more proof cases.
- **Settled by evidence (read live):** `deliveries.status` is NOT NULL; calls run at read committed, with no role override; a delivery's id is generated by the server and is not known before its creation commits.
