# Behavior contract: new direct orders and bulk imports take the below-cost reason outside the notes (#2742)

Read at origin/staging 9e0d0411d (2026-11-29); staging function bodies checked read-only the same day (they match the files).
Builds on the settled #2617 contract (`2026-11-26-below-cost-retry-binding-CONTRACT.md`, Mason 2026-11-26: "Yes, refuse if
changed"); only what is new here is challenged.

## 1. Outcome and authority

**Business result.** When an admin approves a below-cost new direct order or bulk import, the approval is tied to the list
of lines the prompt showed, like every other save path: if a price, cost or quantity changed while the prompt was open, the
save is refused and the prompt shows the new list. The approval reason and its list fingerprint are never saved in the
order notes, which sales reps can read.

**Facts (source).**
- `create_direct_order` (public body: `20261016140000` §6) checks the actor, fingerprints the request (its notes included),
  checks the retry key (`check_idempotency_intent`), then calls `_create_direct_order_replay_impl_20261015` (the
  `20260812115237` wrapper): `_begin_below_cost_money_write('create_direct_order', p_performed_by, to_jsonb(p_notes))`,
  `check_idempotency`, then `_create_direct_order_below_cost_impl_20260810`, which saves `p_notes` into `orders.notes`.
- `bulk_import_order` (public body: `20260812115237`): `_begin_below_cost_money_write('bulk_import_order', NULL,
  to_jsonb(p_notes))`, `check_idempotency`, then `_bulk_import_order_below_cost_impl_20260810`. No request fingerprint.
- `create_direct_order_with_credit_notice` (`20270315150000`) calls `create_direct_order` with the same 8 arguments; no
  screen calls it yet.
- `_begin_below_cost_money_write` puts the reason found in its payload into `app.crx_below_cost_reason`; the row trigger
  `_enforce_below_cost_line` strips a trailing ` [shown:<32 hex>]` and binds the approval to that list at commit
  (`20270315073100`). With a top-level string payload the reason is the notes' "Below-cost approved:" line; with
  `{"below_cost_reason": ...}` it is that value. Both shapes are kept by #2755's helper rewrite (`20270317120000`, open).
- Precedent for the new parameter: `duplicate_quote` (`20261110160000`) takes `p_below_cost_reason text DEFAULT NULL`,
  passes `jsonb_build_object('below_cost_reason', p_below_cost_reason)` and leaves it out of its request fingerprint
  ("transport metadata, not a different copy request").
- The deployed screen (`src/lib/belowCostApproval.ts`) sends these two operations' reason as a notes line; #2741 (open)
  sends it there with no marker.

**Smallest change.** One migration; no table, column, trigger or helper change.
1. `create_direct_order`, `create_direct_order_with_credit_notice` and `bulk_import_order` are dropped and re-created with
   one more argument, `p_below_cost_reason text DEFAULT NULL`, same owner, grants, `SECURITY DEFINER` and
   `SET search_path = public, pg_temp`. One overload each (checked).
2. `create_direct_order`'s new body is its `20261016140000` body with the inner `20260812115237` wrapper's three steps
   written in (so the reason is set once, not overwritten from the notes): begin the below-cost write, `check_idempotency`,
   call `_create_direct_order_below_cost_impl_20260810`. `bulk_import_order` keeps its body. In both, the below-cost
   payload is `{"below_cost_reason": p_below_cost_reason}` when that is not blank, else `to_jsonb(p_notes)` as today.
3. `p_below_cost_reason` is left out of `create_direct_order`'s request fingerprint (the notes stay in it, as today).
4. Both still read a "Below-cost approved:" line in the notes as the reason when no `p_below_cost_reason` is sent (older
   screens), but remove such lines from the notes before they are saved (Astra 2, 4, 40), so no approval reason or
   fingerprint lands in saved order notes through these saves, whatever screen sent them. Notes without such a line are
   saved exactly as sent. `create_direct_order`'s request fingerprint still hashes the notes as sent.
5. The credit-notice wrapper passes the new argument through.
6. The now-unused `_create_direct_order_replay_impl_20261015` is left in place (EXECUTE only postgres); the reverse uses it.

**Who may act.** Unchanged: the inner implementations still check the role; only an active admin's reason counts
(`_enforce_below_cost_line`). The new argument is a reason string, not an authority.

**Files.** The migration, its reverse script and real-schema prover under `scripts/smoke/`, its `docs/reference/migrations.d/`
record and `docs/changelog.d/` note, test lists that name these signatures (`src/lib/rpcContracts.test.ts` and similar).
PR 2 (after #2741 merges): `src/lib/belowCostApproval.ts`, generated types, tests.

## 2. State and failure

- **Automatic record changes.** None.
- **Rules that always hold.** A reason sent in `p_below_cost_reason` reaches only `app.crx_below_cost_reason` (and, cut and
  without the marker, `below_cost_approvals.reason`); `orders.notes` is `p_notes` minus any "Below-cost approved:" line
  (with no such line, exactly `p_notes`). One transaction, as today.
- **Existing rows.** None change. Old orders whose notes hold a "Below-cost approved:" line keep them (customer documents
  already strip that line).
- **Rollout.** The deployed app and #2741 call with 8 (or 10) named arguments and no `p_below_cost_reason`: PostgREST
  resolves them to the new functions with the default, and the behavior is today's (notes path, no marker). The schema
  cache is reloaded in the migration (`NOTIFY pgrst`). A call sent during the apply waits on the lock or sees the old or new
  function, never none (one transaction).
- **Timing.**
  - Retry after a timeout, same key and same order, reason sent again: same fingerprint, the committed result replays.
  - Same key, same order, a different reason: same fingerprint (reason left out), replays the committed order; no second
    approval. A refused attempt committed no receipt, so the approved retry is a fresh attempt under the same key.
  - Cost/price/quantity changes while the prompt is open: the marked retry is refused at commit with the new list (the
    `20270315073100` rule, unchanged).
  - Both a notes line and `p_below_cost_reason`: the parameter wins; the notes line is removed before saving.
  - Bulk import's inner body fingerprints the notes it saves (`_bulk_import_order_below_cost_impl_20260810`, staging read
    2026-11-29). An approved import whose response was lost BEFORE the apply and is retried AFTER it sends the approval
    line again; the stripped notes no longer match the old receipt, so the retry is refused with
    `IDEMPOTENCY_INTENT_MISMATCH` (nothing duplicated; the order exists). Accepted: a one-time window at the apply.
- **Undo.** The reverse drops the three 9/12-argument functions and re-creates the old ones with their old bodies and
  grants (`create_direct_order` from `20261016140000`, `bulk_import_order` from `20260812115237`, the credit-notice wrapper
  from `20270315150000`). Roll back PR 2 first: after the reverse, a call naming `p_below_cost_reason` fails (no such
  function) instead of saving.

## 3. Delivery

- PR 1 (this): database only, compatible with the deployed app (rollout above).
- PR 2: after #2741 merges into staging and PR 1 is applied on staging, `withBelowCostReason` sends these two operations'
  reason (with the marker) as `p_below_cost_reason` and strips old approval lines from the notes.
- #2691 (require the marker) can then cover these two. The issue stays open until both PRs are verified on staging.

## 4. Proof cases (local real-schema prover, test data, Docker)

1. Before the candidate, `create_direct_order` with a `p_below_cost_reason` argument does not exist (fails on the old code).
2. Admin, new direct order with 2 below-cost lines, no reason: refused at commit with the list and `shown`; nothing saved.
3. Retry with `p_below_cost_reason = 'price match [shown:<that>]'`, notes "Deliver Monday": saves; 2 approvals with reason
   `price match`; `orders.notes` is exactly "Deliver Monday".
4. Cost of a listed product changes before that retry: refused at commit, new list, new `shown`; nothing saved.
5. Old screen: reason only as a notes line ("Deliver Monday" + approval line), no new argument: saves and logs the
   approvals as today; the saved notes are "Deliver Monday" (no approval line).
6. A notes approval line with a marker (no new argument) is still bound to the list (changed cost refused) and the saved
   notes hold no `[shown:`.
7. Same key, approved order committed; the same call again (reason sent again) replays the same order id, no new
   approval; the same call with a different `p_below_cost_reason` also replays.
8. Bulk import, the same: refused without reason; marked `p_below_cost_reason` saves with notes untouched; a changed cost
   is refused; the old notes path still saves.
9. Sales rep sending `p_below_cost_reason`: `BELOW_COST_ADMIN_REQUIRED`, no cost.
10. `create_direct_order_with_credit_notice` with a marked `p_below_cost_reason` saves and its notes hold no marker.
11. Grants, owner, `SECURITY DEFINER` and search_path of the three functions equal the old ones; one overload each.
12. Over real PostgREST: the 8-named-argument call (deployed app) and the 9-argument call both reach the new function.
13. Reverse: restores the three old functions (bodies, grants); the old notes path works; the candidate re-applies.

## Challenge (Astra gpt-6.2-astra, high, 2026-11-29: FINDINGS 41) and how each was settled

Corrected: 2, 4, 9, 40 (approval lines are removed from saved notes on the server instead of refusing marker text, so an
older screen no longer leaves the reason where reps read it, and ordinary notes are never refused); 27 (bulk's own notes
fingerprint, the timing note above); 11 (carried from #2617: if no line is below cost at the retry, it saves with no
approval, settled there, case 7).

Disproved or not a change of this PR (evidence):
- 1, 3, 5, 18, 36, 39 (unmarked reasons still accepted): deliberate rollout. The task and the #2617 contract (findings 24,
  42, 43) keep unmarked reasons working until the screen is live; requiring the marker is #2691, which waits for this.
- 6, 8, 12, 13, 14, 16: the settled #2617 marker grammar, fingerprint and 200-line cap (Mason 2026-11-25, 2026-11-26),
  unchanged here and proven by its prover. A blank or whitespace-only `p_below_cost_reason` falls back to the notes (the
  old path); PR 2 strips old notes lines.
- 7: `_below_cost_reason_from_text` is #2755's area; this PR removes only the approval line, so no secret moves.
- 15, 17: cost is locked and written by the row trigger (`_enforce_below_cost_line` locks `products` FOR SHARE and, for
  these two operations, overwrites the line's cost, `20270315073100` lines 291-333). Bulk's header totals are its own,
  unchanged.
- 19, 20, 21, 10: screen behavior, PR 2 (and #2741). No screen calls the credit-notice wrapper yet.
- 22-25, 29, 30: unchanged permissions and receipt logic (cost admin-only since 2026-10-15); the inner bodies are called
  exactly as before. Rep and replay cases are in the prover.
- 26: a new tab has its own retry key; a lost-response retry comes from the same tab and the same code.
- 28: the full newest bodies were read (`20261016140000` §6 and staging `prosrc`).
- 33, 35: the screens call with named arguments (11 for bulk, 8 for direct); one overload each is asserted; the
  credit-notice wrapper keeps `authenticated` only. The historical `20270315150000` preflight ran before this file.
- 34, 37: the file reloads PostgREST's schema (as `20270302160000`); PR 2 ships only after the apply is verified on staging;
  the reverse is for before PR 2 or after rolling it back.
- 38: the prover commits each transaction (the deferred check fires at COMMIT) and reads the rows afterwards.

## Settled for Luna

- Deferred, not this PR: an unmarked reason (no ` [shown:]` marker, from the deployed screen or any older caller) still approves without binding to the shown list. Deliberate rollout settled in the #2617 contract (findings 24, 42, 43; Mason 2026-11-26): unmarked reasons keep working until the screen sends the marker (PR 2 of #2742); requiring the marker is #2691. This migration does not widen it: the same unmarked reason was accepted before it.
- Refuted (Luna MED, round 3): a direct order first sent by the older screen, response lost, then retried by the new screen under the same key with cleaned notes. A retry key lives only in the open tab's memory; the new screen needs a reload, which starts a fresh key, so the same key never crosses screen versions (Astra 26). Even if it did, the intent refusal carries the committed order and NewOrder opens it (`getCommittedOrderIdFromMismatch`); nothing is duplicated.
- Refuted (Luna LOW, rounds 2-3): removing an approval line also trims whitespace around the remaining notes. Deliberate: it matches the screen's own `stripBelowCostApprovalNote` (which trims), applies only when an approval line was present, and changes no visible note text.

## Open business decisions

None blocking. Follow-up for Mason (not needed for this PR): older orders saved before this change may still carry an
admin's approval line in their notes, which reps can read. Cleaning them would change saved data, so it is not done here.
