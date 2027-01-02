# Behavior contract: Cancel draft on a saved split invoice (#4430, server rule #4461)

First version (screen only) read at d4b20cc9eb. This version adds the database change Mason approved on 2026-12-22 and was read at 9e3dc95c2a.

## Outcome and authority
- An admin cancels every open invoice of one saved, unposted split from `/split-billing/:id`, with a reason and a confirmation. Sales reps can open the page but get no button; office users cannot open it. The server refuses both.
- Not offered on `/split-billing/new`, on a posted split, or when any member is posted.
- While an invoice of a split is cancelled, deleted, voided or posted, that split can't be saved again, from any page or any direct call. An unposted one can. No screen or function in the app brings a deleted invoice back.
- One new migration, no new table, lock, flag or job. Two functions the app calls, one policy, and one trigger with its function:

| What | Change |
|---|---|
| `cancel_field_app_split_draft(p_billing_set_id, p_expected_versions, p_reason, p_performed_by, p_idempotency_key)` | New. The only thing the button calls. |
| `save_field_app_split_invoice` (outer function only) | Its re-save check is replaced. The large internal save function is unchanged. |
| Policy `activity_insert` on `activity_feed` | Event kind `field_app_split_draft_cancelled` is written only by the database, also with other capitals, spaces or punctuation. In `Dev` the field billing migrations (`20270507023000`, `20270507090000`) already reserve it, so there this migration checks the policy and does not change it. |
| Trigger `trg_refuse_split_draft_removal` on `invoices` (function `_refuse_split_draft_removal`, no app role can run it) | New. See "No other way out". |

"Member" below means an invoice with this split's `field_app_billing_set_id` and a non-null `invoice_group_id`, deleted ones included. That is the set the page reads. The group post is not changed here (#4458).

## The save rule
Checked after the replay check and the split's group lock, with every member locked:
1. **Ownership.** Someone who is not an admin must own every member, deleted ones included (`SPLIT_SET_NOT_OWNED`). It runs before rule 2, so another rep learns nothing about the split's state.
2. **State.** There must be at least one member, and every member must be undeleted and `draft` or `unposted`. Otherwise `SPLIT_DRAFT_CLOSED`, and nothing is saved. A posted, undeleted invoice of the split without a group id closes it too.

**What the earlier rule protected.** It allowed a re-save after a member was voided or cancelled, because blocking would have left the rest of the split uneditable and that customer's share unbilled. That reason no longer holds, because the split can now be cleared: an admin cancels what is left, then the work is billed on a new split (no job) or as a regular field invoice (with a job). No screen offers the old path except a New page left open, and that page already refuses it. This is not a new business choice.

**Ordinary re-saves keep working.** A payer dropped in a re-save is detached from the split (both ids set to null), and invoices replaced by an earlier rebuild have a null `invoice_group_id`, so neither is a member and neither blocks. Unposted splits can still be saved. A repeat of a finished save (same key, same request) still returns its first answer and writes nothing, whatever happened since.

## The cancel
One transaction:
1. Active admin (`require_admin`), actor is the caller, a key and a reason with at least one letter or number are required (spaces and invisible characters are not a reason), versions are a non-empty `{invoice id: version}` map (same rules as `post_invoice_group`).
2. Claim the key (existing bound helpers). The binding covers the actor, split and versions. **It leaves the reason out on purpose:** a retry after a lost reply returns the first answer with the first reason, even if the admin typed another one.
3. Take the split's group lock, then lock every member by id, then their lines and inputs, in the order `post_invoice_group` uses. Check the admin again, for access removed during the wait.
4. Refuse unless the split is exactly what the admin saw:
   - a member posted: `SPLIT_CANCEL_POSTED`;
   - no open draft left: `SPLIT_CANCEL_NOTHING_LEFT`;
   - the open drafts are not exactly the ids sent, or a version differs: `INVOICE_CHANGED_SINCE_LOADED`.
5. Write one Timeline entry per invoice, under that invoice's customer, naming only that invoice, with the reason.
6. Call the existing `delete_invoices` for all of them. If it does not return the full count, raise and roll back.
7. Return the split, the invoice ids and the recorded reason.

What the delete does is unchanged: `deleted_at` is set and the status stays `draft` or `unposted`; the billing set and lines stay; the job goes back to `completed`; pending commissions are cancelled at $0; it refuses when one is in an active payout batch or has an active credit applied; commissions already paid stay, and admins get today's review notice; one `invoice_deleted` audit row per invoice; five calls a minute per person. It also refuses when an invoice's date is in a closed month, so the cancel does too, and nothing changes.

## No other way out
A trigger on `invoices` (`trg_refuse_split_draft_removal`) refuses to delete, cancel or void an open invoice of a split unless the same transaction wrote its cancellation entry (`SPLIT_DRAFT_USE_CANCEL`). Only the cancel writes that entry. So no other function can skip the version check or the reason, or take one customer's share out of a split. It does not touch posted invoices, invoices that are not in a split, or a payer dropped by a re-save (that update takes the invoice off the split). No screen loses anything: the invoice lists offer no delete or void for a split draft, and opening one goes to Split Billing.

**A split with one invoice posted and another still open** can only be cleared by voiding the posted one first, then Cancel draft. Group post and unpost take the whole split, so no current function leaves a split like that.

## Every other way to change a split's invoices

| Path | Effect of this change |
|---|---|
| `delete_invoices` (admin; direct call) | Function unchanged. The trigger refuses an open invoice of a split, and with it the whole call. Every other invoice as before. |
| `void_invoice`, `batch_void_invoices`, `void_invoice_group` | Functions unchanged. A batch void skips drafts, as today; otherwise the trigger refuses an open invoice of a split. A posted one can be voided as before, and then the split can't be saved again. |
| `post_invoice_group`, unpost | Unchanged. An unposted split can be saved or cancelled. |
| `save_invoice` | Unchanged; the split line guard already refuses it. |
| `transfer_invoice_to_job` (return to scheduling) | Unchanged. It refuses while another invoice of the split is live, and the split line guard refuses the last one. |
| `_save_field_app_split_invoice_impl` | No app role can run it. Its only caller is the outer save. |
| Direct table writes | No app role may insert, update or delete `invoices`. Signed-in users may insert into `activity_feed`, now without this event kind. |
| `service_role` | Keeps its grant on the save, which needs a signed-in user. Not granted the cancel. |
| The split billing switch | Turning it off stops saves and closes the page, so the button is gone too. The database still accepts a cancel from an admin. While it is off, or until this screen is released, no screen can remove a split draft, as before this change. |

## State, failure and timing
- **All or none.** A posted invoice is never cancelled, and a split changed since the page read it is left alone.
- **Two at once.** Cancel, save and group post all take the same group lock. Whoever is second sees the finished result: a save after a cancel is refused, a cancel after a save or post is refused, a second cancel finds nothing left.
- **A single-invoice write at the same moment** (delete, void) holds its row, not the group lock. The cancel waits for the row and then re-reads it. A delete or void of an open invoice of the split is refused. A delete that waited behind a cancel finds nothing left. An admin's void of an invoice that is already deleted still goes through, as it does today for any deleted draft: it marks that invoice cancelled and adds its own audit and Timeline entry. No amount or job changes, and the split stays closed.
- **Double click:** one request. **Lost reply:** the dialog stays open and says we don't know yet. Pressing again sends the same key and versions: the server returns the first answer, or does the work if it never arrived. The three refusals in step 4 come after the key was checked, so they also settle it: this request cancelled nothing. Any other refusal on a retry leaves "we don't know yet" on screen.
- **Leaving the page meanwhile:** the message names the split's invoices and points at the Field Invoices list. After a lost reply it stays until dismissed.
- **After a lost reply, leaving and coming back:** the page shows what is there. The reason is on the Timeline, because it was written with the cancel. Closing the dialog does not repeat the warning: the admin has already seen it twice, and reloading shows the truth.
- **Pressing again more than a day later:** the saved answer has expired, so the server says the split has no open draft left. The message says it was already cancelled, deleted or voided; it does not say who did it.
- **Another reason on a retry:** the message says that the first reason is the one saved.
- **Signed out before the answer:** no message, because the messages name invoices.
- **A New split page left open:** Re-save is refused by the server. The page then reads the split to name the invoices and say what to do next, and keeps the typed lines. If that read fails it shows the server's own message.
- **Moving from one saved split to another:** each split gets its own page state, so a late answer for one never shows on the other.
- **Undo:** none on screen. To bill the work, start a new invoice.

## The source job
After the cancel the job is `completed`. It can be billed as a regular field invoice. It can never go on another split (`SPLIT_JOB_ALREADY_BILLED`). The confirmation says so.

## Existing rows
None are changed. A split with an invoice removed before this migration can still be cancelled: Cancel draft takes the rest. A split saved before this migration with a voided, cancelled or deleted member can no longer be re-saved, which only an open New page or a direct call could do. No event of this kind exists on live: the button was never released.

## Delivery
One PR into `staging` with the migration and the screen, as Mason approved. The release applies its migrations before the code reaches `main`, so the database is first there. On staging the function arrives shortly after the merge: until then the button says nothing was cancelled, and nothing is. The app that is live today works with the new database: it never calls the cancel, and a refused save shows the server's message.

Rollback: `scripts/smoke/split-draft-cancel-reverse.sql` puts back the save function and the policy and drops the cancel and the trigger. Timeline entries stay. Roll the screen back first. It also brings back the old save rule, so a cancelled split can be saved again until this change is put back: accepted for an emergency.

## Proof
`scripts/smoke/prove-split-draft-cancel-real-schema.mjs`, on the full migrated schema with real sessions:
- When a rep, office user, deactivated admin or signed-out caller calls the cancel, then it is refused and nothing changes.
- When an admin cancels a split with and without a job, then every invoice, the job, commissions, audit and Timeline change together, once.
- When one invoice can't be deleted (a commission in a payout batch), then nothing at all is cancelled.
- When a member was edited, added, posted, removed or voided after the page read it, then the cancel is refused.
- When the same key is sent again, with the same or another reason, then the first answer comes back and nothing is written twice.
- When a cancelled split is re-saved by its rep, by another rep or by an admin, then it is refused; the other rep gets the ownership refusal.
- When a split with a voided, cancelled, deleted or posted member is re-saved, then it is refused.
- When an open invoice of a split is deleted or voided any other way, alone, all together or after an unpost, then it is refused and nothing is written; other drafts and posted split invoices are deleted and voided as before.
- When an ordinary re-save changes an amount, drops a payer or follows an unpost, then it works, and the split can be posted.
- When cancel meets save, post or a second cancel, in both orders, then exactly one wins.
- When a rep or an admin inserts the Timeline event directly, then it is refused; an ordinary event still works.
- The reverse file restores the old function and policy exactly.

`scripts/local-app/e2e/cancel-split-draft.spec.ts`, through the real page: two and three payers, with and without a job, both roles, double click, lost reply, a request that never arrived, posted or changed while the dialog is open, a half-removed split, phone width, a re-save from a page left open, a late Post answer after moving to another split.

## Accepted limits
- One reason is written on every customer's Timeline, where sales reps and office users can read it. With two or more customers the dialog asks the admin to leave out anything private about another one.
- The five-a-minute limit is shared with other invoice deletes by the same person.
- A split that was posted, emailed and then unposted can be cancelled with no warning about the email. Deleting a single field invoice gives none either.

## Cold challenge (Astra, gpt-6.3-astra, 2026-12-22, before the migration was written)
It read this contract, the screen-only code and the current functions, and returned 44 items. Settled above, by subject:
- **Corrected:** what counts as a member and what closes a split (2-7), one transaction instead of the page's own steps (9, 18, 44), the job, paid commissions and closed months (11, 13, 14), the key, retries and expiry (23-26), access removed during a wait (29), the shared reason (39), old splits with a removed invoice (40), what the rollback gives up (41), the proof list (43).
- **Kept as it was:** a repeat of a finished save still gets its first answer, even after a cancel (27); the shared delete limit (17).
- **Older problems, not changed here:** a partial split can still be posted by a direct call (1, #4458). The page blocks it.

## Decided (Mason, 2026-12-22)
1. **Drafts with a job keep the button, with the warning** that the job can't go on a split again. It can still be billed as a regular invoice.
2. **Cancelled drafts leave the invoice lists**, as Delete on a single field invoice does.
3. **Only admins cancel**, and the server rules above go in the database.

Recorded in `docs/manual/decision-log.d/2026-12-22-issue4430-cancel-split-draft.md`.

## Settled for Luna
- The reason has no length limit in the database: only an active admin can send one, like every other reason in the app.
- The saved answer of a finished save (same key, same request) is returned before the re-save check: it writes nothing, and this is how a lost reply is answered.
- The regular invoice functions (`delete_invoices`, `void_invoice`, `post_invoice_group`) are unchanged on purpose; the trigger covers an open invoice of a split. The server can still post a split that lost an invoice before this change (#4458).
- `src/types/supabase.ts` and the schema registry lack the new function until it is applied; the screen calls it through `supabaseUntyped`, as other waiting migrations do.
- The `save_field_app_split_invoice` entry in the live-sweep allowlist is re-keyed by the release that applies this, not here. The new `cancel_field_app_split_draft` gets its own entry there if the sweep reports it. The same step adds a standing check that the split draft trigger exists and is enabled.
- Closing the reason dialog is off while its action runs, in all its uses: a closed dialog could not show the answer.
