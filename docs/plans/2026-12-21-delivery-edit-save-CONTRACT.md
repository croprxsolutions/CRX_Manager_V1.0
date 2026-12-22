# Delivery edit save: behavior contract (#2921, #2922, #2923)

Read at `origin/staging` `0f9546ec40`; live checked read-only 2026-12-21. Continues `ki/gh-2921-delivery-edit` (2026-12-03, never merged).

## 1. Outcome and authority

A dispatcher who edits a delivery changes only what they changed. Tote numbers and line notes survive, an emptied field is really emptied, and a form opened before another change cannot put the old load back.

- **Smallest change:** two optional arguments on the existing `edit_delivery` RPC, plus the Delivery screen sending them, and one page check on the other ways to edit a delivery. No new table, queue or flag: the RPC already locks the delivery row, and `updated_at` already marks every change.
- **Who may act:** an active admin, or an active sales rep with the Deliveries page on, checked by the server on every edit (see Business decision).
- **Server-derived:** actor, tote numbers and line notes (copied from the saved lines under the row lock, never sent by the screen). The screen's `updated_at` is only compared. A deleted delivery is refused on every edit.
- **Files:** migration `20270429220200`, its record and prover, `src/types/supabase.ts`, then `src/pages/DeliveryDetail.tsx`, `src/lib/errorSanitizer.ts` and tests.

Facts:
- Live `edit_delivery` body md5 `985edb5684b67e1a4b7b03e36d700770`, inner body `942011a2bf15b83269e74830fa057377`: what the migration pins.
- The live functions that update an open `deliveries` row for a user action set `updated_at = now()` (edit, reschedule, reassign, confirm, cancel, void, restore, order cancel and close). `edit_delivery`'s own driver clear runs after its body has set it. Completing a delivery does not set it; a form open on a delivery completed since is refused by status instead ("Cannot edit a completed delivery"), and the screen treats that refusal as out of date too.
- One delivery is live. No live line has a tote number or note, and no delivery has a one-ended window. No data is repaired.

## 2. State and failure

- **Lines.** On a scheduled delivery the save deletes and re-creates the lines (unchanged). A re-created line takes the old tote number and note when exactly one old and one new line share order item and product, whatever its new quantity. A removed line loses them and a line added in a later save starts empty; taking a line off and putting it back within one form is the same order line, so it keeps them. An ambiguous match is left empty, never guessed (live triggers already refuse two lines for one order line, a product other than the order line's, and more than the order has left).
- **Unchanged load.** The screen compares the final list with the one the form opened with, by order line and quantity, and sends it only when a line was added, removed or given another quantity. Changing a date or a note leaves the lines, their ids and their brand picks untouched, and says "Delivery updated", not "items updated".
- **Clearing.** `p_clear_fields` takes any of `address`, `time`, `window`, `notes`. An unknown name (`CLEAR_FIELDS_INVALID`) or a field both set and cleared (`CLEAR_FIELDS_CONFLICT`) refuses the whole save. A field neither sent nor cleared keeps its value, as today. An empty address means the farm address to every reader (screen, driver view, PDF), as on a delivery created that way.
- **Window.** A changed window needs both times or neither: the delivery screen already hides a window with one time. An untouched old one-ended window does not block other edits (none exists live).
- **Notes.** Notes edited down to only spaces count as empty; untouched notes are left alone.
- **Whole-item check.** Runs only when the line list is sent.
- **Stale form.** `p_expected_updated_at` is compared under the row lock. A different value refuses the whole save with `DELIVERY_CHANGED`; nothing is written. The screen says so, closes the form and reloads. The screen refuses to save without a version.
- **One snapshot.** Edit opens only when the newest load has finished. The delivery row is read before its lines and shown first, so without this an old line list could carry a new version during a reload.
- **Timing.** Two dispatchers: the second save is refused. A driver starts or takes the delivery while the form is open: refused. Double click or a retry of the same save: the idempotency key replays the first result before the version check. Two copies of one request at once: the key lock in `check_idempotency_intent` makes the second wait and replay. A changed save after a lost reply: refused if the first one had saved, saved normally if it never arrived; the message says the latest changes were not saved and allows for both causes. Cancel after any tried save reloads the page. Two clicks on Edit: only the newest opening fills the form.
- **Old app during rollout.** Both arguments default to NULL, so an open old tab saves as today, now keeping tote numbers and notes. It is not protected against a stale save until it reloads (known issue, follow-up makes the argument required).
- **Undo and history.** Unchanged: the `delivery_edited` feed line, `last_edited_by/at` and the brand-pick event.

## 3. Delivery

1. Database PR: migration, record, prover, types. Works with the app already deployed.
2. Screen PR after the database is on staging.

A tab still running the new screen after a database rollback gets an error and saves nothing.

Rollback: revert the screen, then a reviewed migration that re-creates the 14-argument wrapper from `20270226163000`; the two sibling functions and the direct-update grant go back as the migration header says.

## 4. Proof cases

Database (prover, real migrated schema, signed-in caller):
1. Before the migration, a save that re-sends the lines erases the tote number and note; after it, both survive a quantity change.
2. A removed line's tote number does not move to another line; a line added back in a later save starts empty; a save without lines leaves them alone.
3. Clearing all four fields empties them; clearing one leaves the rest.
4. An unknown clear, or set and clear together, is refused.
5. A save on the current version succeeds; after another save, reschedule, reassign or driver start, the older version is refused and nothing changes; an exact retry replays.
6. Two sessions at once on one version: one saves, the other is refused.
7. One signature; `anon` cannot run it; a driver is refused; a rep with the page off is refused, a replay included; a rep with it on and an admin can save.
8. With the page off, a rep can reschedule, change the driver and update the row before the migration; after it all are refused, repeats included, and no row is written. Nobody signed in can update a delivery row directly. A deleted delivery cannot be rescheduled or given a driver. A reschedule or driver change still waiting when the page is turned off is refused. Admins, reps with the page on, and a driver taking a delivery are unchanged.
9. A completed delivery's invoice line carries the kept tote number (the downstream reader in #2921).

Screen (component tests and the running app): a date-only save sends no lines; Edit does not open during a reload; the version sent is the one the form opened with; "Use farm address" and an emptied note reach the server as clears and show empty after a reload; a second tab's older save is refused with a plain message.

## Business decision

**Settled (Mason, 2026-12-21: "Yes, refuse"):** every edit needs the Deliveries page. A sales rep whose page is off is refused (`PAGE_ACCESS_DENIED`), a repeat of an earlier save included. Admins are never limited. The check repeats after every wait, for a repeat of a finished save too. The rule covers every way to edit a delivery: the Edit form, reschedule and change driver. Direct updates of a `deliveries` row are switched off for every signed-in user (nothing uses them, and one would skip these rules and the version check), as they already are for `delivery_items`. A driver taking an open delivery keeps their own check. Creating, cancelling, voiding and completing a delivery are not edits and are not changed here (#3637, #3652). `decision-log.d/2026-12-21-delivery-edit-needs-deliveries-page.md`.

## Challenge record

Astra (`gpt-6.3-astra`, high), 2026-12-21: 62 items. Taken: send lines only when the load changed; refuse a save with no version; one snapshot for header and lines; blank notes; old one-ended windows; whole-item check only when lines are sent; retry wording. Disproved from live function bodies: duplicate lines and over-scheduling (`_delivery_line_matches_order_line`, `_delivery_line_within_order`), same-key race (advisory lock in `check_idempotency_intent`), empty address (screen, delivery list, PDF and driver stop all fall back to the farm address). Declined: updating lines in place instead of re-creating them (rewrites the inner function that brand picks depend on, for no added outcome). Not part of this change: an undo for edits, start/end order of a window, a server check that a delivery keeps at least one line.

Recheck of the changed rules (same model, same day): 42 items. Taken: compare final values with opening values, tolerate a decimal step up and back, newest Edit click wins, reload on Cancel after a tried save, leave untouched notes alone, message wording. Accepted: a line list newer than its header is refused as changed, never saved over.
