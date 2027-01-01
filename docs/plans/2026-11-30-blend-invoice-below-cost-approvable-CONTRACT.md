# Behavior contract: blend-ticket invoice lines priced below cost are approvable (#2743)

Read at `cb4dc7249` (origin/staging). Mason, 2026-11-30, in this session: "Yes, approvable".

## Facts (with sources)

- F1. `create_invoice_from_blend_ticket` (newest body: `supabase/migrations/20270314180000_blend_invoice_kept_epa.sql`;
  no later migration redefines it) declares the below-cost operation (`app.crx_below_cost_operation`) and reason only
  around **$0 lines** (grower-share line ~L1000, $0 quoted line ~L1094). Every other product line and the application-fee
  line (~L1140) are written with no operation.
- F2. `_enforce_below_cost_line` (newest: `20270315073100_below_cost_retry_bound_to_shown_list.sql`) refuses an
  unlabelled below-cost line with `BELOW_COST_CONTEXT_REQUIRED` before any admin or reason check. With a label: a
  non-admin gets `BELOW_COST_ADMIN_REQUIRED` (no cost in the detail). An admin with no reason, or with a reason ending
  `[shown:<fp>]`, has the line noted. `_raise_below_cost_reason_list` (deferred, at commit) then either logs one approval
  per noted line (every note carries the same fp as the noted list) or refuses with `BELOW_COST_REASON_REQUIRED` listing
  every noted line plus a new `shown`. An unmarked reason logs the approval at once (pre-#2617 behavior).
- F3. The $0 pre-check (~L800-848) asks for $0 lines **before** the invoice number is drawn and binds the approval to
  `p_approved_zero_lines` (line, product, kind, cost, basis). When no line is $0, any reason or line list is refused
  `BELOW_COST_APPROVAL_STALE` (~L836).
- F4. Screen `src/pages/BlendTicketDetail.tsx` `handleCreateInvoice` sends `p_approved_zero_lines` from the **latest**
  prompt's `zero_lines` (empty for a list prompt). `BelowCostApprovalContext` adds the `[shown:]` marker whenever the
  prompt carried `shown`, shows a prompt for `reason`, and dead-ends on `context`.
- F5. Reproduced locally (rev cb4dc72, admin, invented data): cost $10, list $8, approved and completed ticket. Refused with
  `BELOW_COST_CONTEXT_REQUIRED`, no prompt, 0 invoices. At $12 it bills. See the comment on #2743.
- F6. Invoice numbers come from `next_invoice_number()` (a sequence; a number is never given back). A refusal at commit
  after the number is drawn skips that number. This is already true for field-app invoice saves (KNOWN_ISSUES, #2068
  item 6).

## 1. Outcome and authority

- **Result:** billing a blend ticket whose product or application-fee line is priced above $0 but below cost shows the
  normal below-cost approval window listing every below-cost line. An active admin approves it with a reason and the
  invoice saves; the approval is logged per line. Anyone else is told an admin must do it. $0 lines behave as today.
- **Smallest change:** one new migration that re-emits `create_invoice_from_blend_ticket` from the 20270314180000 body
  with these edits. It reuses the #2617 list-and-bind machinery unchanged. No trigger, table, column, grant or signature
  change. Terms: a reason is **absent** when it is NULL or empty after trimming spaces, tabs and newlines. It is
  **marked** when it ends with `[shown:<32 lowercase hex>]` (the trigger's own pattern) and text remains after the
  marker is removed. It is **unmarked** when text is present and there is no marker. It is **marker-only** when only a
  marker is left: the $0 branch treats it as absent (item 4) and the no-$0 branch refuses it (item 3).
  1. Every priced product line insert and the fee-line insert (not only the $0 ones) set operation
     `create_invoice_from_blend_ticket` and clear it right after. Each insert sets and clears its own context, so nothing
     leaks to the next line or the next grower.
  2. Reason given to each insert (the value passed; an insert at or above cost, or a zero-cost charge, is never noted
     or logged whatever it carries):

     | Reason sent | $0 lines (already bound by `p_approved_zero_lines`) | Every other line |
     |---|---|---|
     | absent | none (the pre-check already refused) | none: noted, then listed at commit |
     | unmarked (the $0 window's approval) | the reason: logged at once, as today | none: noted, then listed at commit |
     | marked (the list window's approval) | the reason **with its marker**: noted and fingerprinted with the rest | the reason with its marker: noted and fingerprinted |

     So on a ticket with both kinds, the final approval's reason is typed while a window lists **every** below-cost line,
     $0 included (Astra 1).
  3. Pre-check, no $0 line now (replaces ~L836). Refuse `BELOW_COST_APPROVAL_STALE` when `p_approved_zero_lines` is not
     SQL NULL and is anything other than an empty array, or when the reason is unmarked or is only a marker. Pass when
     the reason is absent and the list is NULL or `[]` (an ordinary first click), or when the reason is marked and the
     list is NULL or `[]`.
  4. Pre-check, $0 lines exist (unchanged rule, sharper reason test). A marker-only reason is refused
     `BELOW_COST_REASON_REQUIRED` like no reason. (The screen never sends one: the $0 window carries no `shown`.)
  5. A $0 line is told apart from a priced line of the same ticket product by the insert's own price, as today
     (`v_zero_quoted` needs a quoted $0 price; the included line is always $0), never by the remembered list alone.
  Booked cost is unchanged: a priced line books the ticket's cost copy, else the catalog cost, as every priced blend line
  does today; the approval row records the catalog cost the trigger judged (re-check 15: switching cost at the price
  threshold would let a one-cent price change move booked cost by the cost gap).
- **Screen:** `BlendTicketDetail.tsx` keeps the last non-empty `zero_lines` it was shown during one Create Invoice click
  and sends that as `p_approved_zero_lines` on later retries. This covers a ticket with both $0 and below-cost lines,
  where the second prompt carries no `zero_lines`.
- **Who:** unchanged. Signed-in admin or sales rep, actor = `auth.uid()`, a rep only on tickets in their scope (all
  checked before pricing). An in-scope rep who reaches a below-cost line gets `BELOW_COST_ADMIN_REQUIRED` with no cost.
  Only an active admin (`profiles.role = 'admin'` and `is_active`, read by the trigger) can approve. The screen sends only locators (ticket id, actor = `auth.uid()` checked) and the approval. Price, cost and
  quantity are derived by the server.
- Files: new `supabase/migrations/20270409200000_blend_invoice_below_cost_lines_approvable.sql`, its migrations.d doc,
  changelog.d record, reverse script and real-schema prover; `src/pages/BlendTicketDetail.tsx`; local spec
  `scripts/local-app/e2e/blend-belowcost-2743.spec.ts`. On the Sol list (migration).

## 2. State and failure

- **Rules that always hold:** no below-cost line commits without an active admin's reason, and that reason is bound
  either to the $0 list shown (`p_approved_zero_lines`) or to the shown fingerprint of every other below-cost line.
  The whole call is one transaction: a refusal rolls back the invoices, the ticket's billed mark, commissions and
  approval rows. No email or file is sent.
- **Skipped numbers (F6, Astra 27):** numbers are drawn per grower inside the billing loop. A refusal at commit skips
  one number per grower invoice drawn so far: on a two-grower ticket with a below-cost line, the first click skips two.
  The $0 window is asked before any number is drawn, so it skips none. The mixed flow is refused twice at commit, so a
  two-grower mixed ticket skips up to four numbers (re-check 2). A rep's refusal stops at the first below-cost
  line, so it skips the numbers drawn up to that grower. Field-app invoice saves already behave this way
  (KNOWN_ISSUES, #2068 item 6).
- **Existing rows:** none change. `below_cost_approvals` gains rows with operation `create_invoice_from_blend_ticket`,
  which $0 lines already use. Readers are unchanged. No invoice written before this change carries a priced below-cost
  line, because every such save was refused with `BELOW_COST_CONTEXT_REQUIRED`.
- **Rollout:**
  - The database ships first, in the same PR as the screen.
  - New database, old screen (open tabs): a ticket with only priced below-cost lines works, because the old screen
    sends `[]` and a marked reason. A mixed ticket gets `BELOW_COST_APPROVAL_STALE` ("changed while the approval was
    open"); refreshing the page loads the new screen.
  - Old database, new screen: unchanged from today (dead end).
  - Rollback (re-emit the old body) restores today's refusal for new attempts. Invoices and approvals already saved stay
    valid.
- **Timing:**
  - Double click: the shared idempotency key plus the ticket row lock (`FOR UPDATE`). A second call waits, then replays
    a committed receipt or sees the ticket billed. If the first call was refused at commit, a second call is a fresh
    attempt and may skip more numbers. The screen's critical-action wrapper runs one action at a time.
  - Retry after a timeout: the same key replays the committed receipt.
  - Cost, price, quantity or grower split changed while a window was open: the fingerprint differs, so the save is
    refused with the new list and shown again (#2617).
  - Every listed line stops being below cost before the retry: the save commits with no approval (#2617 item 4, "No
    surviving line below cost").
  - $0 lines changed: STALE, as today.
- **Mixed ticket ($0 line plus priced below-cost line):** this is rare: a ticket that bills one product at $0 and another
  below cost.
  1. Window 1 lists the $0 lines (pre-check, no number drawn).
  2. Retry 1 logs the $0 lines under that reason and is refused with the priced lines (window 2).
  3. Retry 2 carries a marked reason and the remembered $0 list. Every below-cost line is now noted, so the save is
     refused with the full list (window 3).
  4. Retry 3 saves. Every line is logged with the window-3 reason, typed while all of them were listed.

  Before windows 2 and 3 the shared approval screen shows its "Prices, costs or quantities changed since you approved"
  warning toast, though nothing changed (re-check 3). That text belongs to the shared screen and is not changed here; a
  mixed ticket is rare.
  - Old tab, after window 2, and someone reprices the $0 product above cost: the old tab sends `[]` and the marked
    reason, which match the remaining lines, so the save commits (re-check 1). The lines that were $0 now bill at or
    above cost, which needs no approval, and every below-cost line saved is the one approved. Accepted; the new screen
    sends the remembered list and gets STALE.
- **Undo:** unchanged. Voiding or cancelling the invoice keeps the approval rows as history.

## 3. Delivery

One PR: the migration plus the one-file screen change. The screen calls no new function and sends no new argument. A
new screen on the old database is no worse than today, so neither half deadlocks the other. Staging-first per
`ship.md`; Sol required (migration).

## 4. Proof cases (local migrated database, invented data; browser unless stated)

1. When an admin bills a ticket with one product at $8 against a $10 catalog cost, a window lists that line. After
   approving, one invoice saves with the line at $8 and today's booked cost. `below_cost_approvals` has one row: operation
   `create_invoice_from_blend_ticket`, the typed reason (marker removed), 800/1000, the quantity and the shortfall.
2. When an in-scope sales rep does the same, they are told an admin is needed. No invoice exists and the response
   carries no cost.
3. When the cost changes from $10 to $11 while the window is open, the approved retry is refused and the new list is
   shown. Approving it saves, and the log holds only the second reason.
4. When the price is raised to cover cost while the window is open, the approved retry saves with no approval row.
5. When a ticket has a $0 quoted line and an $8-below-$10 line, three windows lead to one invoice. Both lines are logged
   with the third reason.
6. When a ticket is split between two growers and each grower's share bills the product below cost, both lines are listed
   in one window. One approval saves both invoices, and the log has one row per line.
7. When an application-fee rate is below its cost per acre (whole acres), the fee line is listed and approvable.
8. When every line is at or above cost, the ticket bills on the first click with no window and no approval rows.
9. When the ticket has only a $0 quoted line, it gives one window and saves as today. (SQL, existing blend provers,
   rerun on the new body.)
10. Direct RPC as admin with no $0 line (SQL prover): an unmarked reason, a marker-only reason, and a non-empty or
    non-array `p_approved_zero_lines` are each refused `BELOW_COST_APPROVAL_STALE`. An absent reason with NULL or `[]`
    behaves as an ordinary first click; a marked reason with SQL NULL or `[]` passes to the trigger. Whitespace: tabs
    or newlines alone count as absent; a marker wrapped in whitespace is marker-only; a real reason plus marker plus a
    newline is marked. A remembered non-empty `$0` list after the $0 product is repriced is refused STALE even when the
    marked reason matches the remaining lines.
10b. One ticket product, two growers: one bills it at $0 from the job's sent quote, the other at $8 against $10
    (SQL prover). (The included-in-a-grower-share $0 path makes no lines since per-acre pricing was retired,
    20270224110000, so the prover cannot reach it; it shares the quoted line's reason rule.) With an unmarked reason the $0 line is logged at once and the $8 line is listed, not logged.
11. Migration (SQL prover): the preflight pins the 20270314180000 body md5. The postflight pins the new body, owner,
    `SECURITY DEFINER`, `search_path`, signature and ACL. The reverse script restores the old body and refuses any other.

## Challenge findings settled (Astra gpt-6.2-astra high, 2026-11-30, 51 findings)

- **Fixed in this contract:**
  - 1 mixed-ticket reason (a marked reason reaches $0 lines, so the final reason covers every line);
  - 5 booked cost: withdrawn after re-check 15 (booked cost unchanged);
  - 18-20 reason and list shapes (terms and item 3);
  - 23 who is refused, and how;
  - 27 skipped-number count;
  - 45 rollout statement;
  - 22, 38 and 48 (proof cases 4, 6 and 10).
- **Settled by #2617 (Mason, 2026-11-26: "Yes, refuse if changed") and shared by every below-cost path; not changed
  here:**
  - 2 (no surviving below-cost line commits with no approval);
  - 4 and 7 (fee lines are judged on their totals);
  - 8 (the window shows the per-line shortfall);
  - 9-11 (200-row listing and parser limits);
  - 12-13 (what the fingerprint covers);
  - 15 (the shared "changed" note);
  - 17 (STALE ends the click, as on every blend refusal);
  - 21 (reason length and marker format, shared helper).
- **3 (an equal loss moving between two growers):** the fingerprint has no customer, a #2617-wide design. Exploiting it
  needs two growers' below-cost quantities to swap exactly while the window is open. Each approval row still names the
  real invoice and line, so the history stays true. Accepted residual, recorded here and in the PR.
- **Already true today, outside this change:**
  - 29-31 (idempotency and activity logging);
  - 32-33 (fee-rate and share timing);
  - 36 and 40-42 (void, rebill and draft edits);
  - 46 (number gaps are never given back);
  - 50 (the screen opens the first invoice of a group).
  Proof cases 1-10 inspect the state after each step.
- **Evidence-only:**
  - 24-25: the trigger's own admin read decides approval and strips cost for non-admins; proof case 2 runs as the
    real rep role.
  - 43: the migrations.d record shows 20270314180000 applied live on 2026-11-28; the preflight md5 pin refuses any other
    body.
  - 44: reverse script and prover (proof case 11).
  - 49: shared size limits, unchanged.
- **6 and 28 (decisions):**
  - 6: booked cost stays as today for priced lines (see item 5 note); not a new business choice.
  - 28: skipped numbers. The field-app save has the same accepted behavior; Mason is told and may object.
- **51 (rebuild the bill as one server-side list before drawing numbers):** declined. It rewrites the pricing loop of a
  live money function; the edits above meet the outcome with the existing, reviewed list-and-bind code.

## Targeted re-check (Astra gpt-6.2-astra high, 2026-11-30, 20 findings)

- **Fixed in this contract:** 2 (skipped numbers on a mixed ticket), 7 and 8 (marker-only), 11 and 14 (proof case 10),
  12 (reason table wording), 13 (item 5 and proof case 10b), 15-19 (booked-cost edit withdrawn).
- **Accepted, recorded above:** 1 (old tab after the $0 lines vanish), 3 (two warning toasts on a mixed ticket).
- **Settled #2617 design, unchanged:** 4 (200-row listing cap; a ticket would need 200 $0 rows), 5 (the list shows
  product, price, cost and quantity, not the $0 kind; window 1 showed the kind), 9 and 10 (an admin typing marker-shaped
  text into a reason: the admin is the approver either way, and every logged row is a line that was really billed).
- **Out of scope:** 6 (an admin's own SQL session forcing the deferred check immediate is not a supported caller).
- **20 (screen memory lifetime):** the remembered list lives inside one click's action; walkthrough checks a cancel and a
  fresh click.

## Sol round 1 (gpt-6.2-sol high, 2026-11-30, head 32c2bd9a8, CLEAN, 0 BLOCKER/HIGH, 5 MED, 5 LOW)

- **Fixed:** MED 4 (preflight now also requires both below-cost triggers on `invoice_items` installed and enabled),
  LOW 9 (prover reuses one key across a refusal and the approved retry; case 10b wording), LOW 10 (contract migration
  name), MED 2 wording (the changelog now says a change that leaves a line below cost re-asks; a price raised to cost
  saves with nothing to approve, proof case 4, by design).
- **Deferred:** MED 1 (grower split swapped mid-window; shared #2617 fingerprint), MED 3 (draft re-save re-asks),
  LOW 6 (one-cent log rounding): `docs/manual/known-issues.d/2026-11-30-blend-belowcost-2743-deferrals.md` (removed 2026-12-23, now issue #4535, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/manual/known-issues.d/2026-11-30-blend-belowcost-2743-deferrals.md)).
- **Refuted:** MED 5 (statement-by-statement apply): the apply gate runs each migration file in one transaction and
  every migration of this family uses the same xid postflight; a split apply is not a supported path. LOW 7 (two
  "changed" toasts on a mixed ticket): accepted above (re-check 3). LOW 8 (200-row cap): settled #2617 design (re-check
  4); the window states the hidden count.

## Sol round 2 (gpt-6.2-sol high, 2026-11-30, head 639b0bf50, CLEAN, 0 BLOCKER/HIGH, 4 MED, 5 LOW)

- **Already deferred (known-issues.d):** grower split swapped mid-window, notes-only draft edit re-asks, one-cent log
  rounding.
- **Already settled:** two "changed" toasts on a mixed ticket, 200-row cap.
- **Refuted:** an old tab after deploy on a mixed ticket is refused and must refresh: before this change that ticket
  could not be billed at all, so nothing that worked stops working. Trigger drift to update-only: the 20270315073100
  apply pinned the trigger; this preflight is a sanity check that the approval machinery is present and on, not a full
  schema audit, and such drift would break every below-cost screen equally. Rollback run outside one transaction: same
  as round 1 MED 5; the script states its single-transaction requirement. Same-key case stops before replay: this
  change does not touch the idempotency receipt path (unchanged from 20270314180000); the case proves a refusal stores
  nothing.

## Sol round 3 (gpt-6.2-sol high, 2026-11-30, head b88b2dc8a, CLEAN, 0 BLOCKER/HIGH, 4 MED, 5 LOW)

- **Fixed:** LOW "at-cost case is above cost": proof case 8 now also bills a line exactly at cost ($10 against $10).
- **Already deferred or settled (rounds 1-2, re-check, Luna r2):** grower swap, notes-only re-ask, trigger event drift,
  mixed-ticket restart after a $0 reprice or an old tab, two "changed" toasts, 200-row cap, one-cent log rounding,
  skipped invoice numbers on a refused attempt (told to Mason; contract "Open business decisions").

## Settled for Luna

- Grower split swapped mid-window, draft re-save re-asks, one-cent shortfall log rounding: deferred, known-issues.d
  `2026-11-30-blend-belowcost-2743-deferrals.md` (removed 2026-12-23, now issue #4535, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/manual/known-issues.d/2026-11-30-blend-belowcost-2743-deferrals.md)).
- Statement-by-statement apply detected after the replace: not a supported apply path (one transaction per file).
- Two "changed" toasts on a mixed ticket; 200-row listing cap: accepted / settled #2617 design (re-check 3 and 4).
- A $0 line repriced above cost mid-click while another line stays below cost: the remembered $0 list is refused
  STALE and the admin starts a fresh click (accepted, re-check 1). The screen cannot tell "no $0 lines now" from a
  list window that carries no $0 list, and nothing is billed. (Luna r2 MED, refuted.)

## Open business decisions

None blocking. Mason chose "approvable" (2026-11-30). Mason is told about skipped invoice numbers on a refused attempt;
if he wants gap-free numbers here, that is a separate change covering field-app invoices too.
