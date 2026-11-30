# Behavior contract: an invoiced job keeps its blend tickets

Read at `origin/staging` 089cbb471 (2026-11-29) and PR #2679 head c5f1f8dc4. Replaces the Undo Filing billing patches of #2679 rounds 9–11 with one rule at the table.

## Facts
- The only thing that stops a spray being billed twice is the ticket's job link:
  - `create_invoice_from_blend_ticket` (newest body 20270314180000, lines 294–351) refuses a ticket whose job has a live invoice: `invoices.job_id`, the job's own `jobs.invoice_id`, or another ticket on the same job with a live blend invoice (`JOB_ALREADY_INVOICED`).
  - `transfer_job_to_invoice` (newest body 20270303100000, line 199) refuses a job with a linked ticket that has a live blend invoice (`BLEND_TICKET_ALREADY_BILLED`), soft-deleted tickets included.
  - "Live" everywhere = status not `voided`/`cancelled` and `deleted_at IS NULL` (`invoices.status` is NOT NULL).
- `_blend_ticket_billed_keeps_job_20270129` (trigger `BEFORE UPDATE OF job_id`, body 20270129190000) refuses a job change only when the ticket ITSELF is billed or has a live invoice. Nothing stops a ticket leaving a job that is billed by the job's invoice or a sibling's invoice. That is the hole all three Sol rounds found:
  - r10 / r11 gap 2: an unfiled ticket (never filed, or filed then undone) on an invoiced job is unlinked and saved; it now looks unbilled and `create_invoice_from_blend_ticket` bills it again. This already works on staging today, without #2679: Undo Filing only makes it reachable for filed tickets.
  - r11 gap 1: the sibling-invoice and `jobs.invoice_id` cases of the same move.
- A filed ticket's job is already frozen by `trg_linked_blend_ticket_header_lock` (20260714230100); Undo Filing (#2679) deletes the filing, which unfreezes it.
- The ticket screen changes the link only through `save_blend_ticket` (sends `job_id` every save; `BlendTicketDetail.tsx` ~557; `selectedJobId` is hydrated from the stored `job_id` even when the job is not visible, line 348). No trigger or function writes `NEW.job_id`; `create_blend_ticket` inserts without a job.
- Locks: job invoicing takes the job row FOR UPDATE and only reads tickets (no ticket row lock). Blend invoicing locks the ticket FOR UPDATE, then quotes, then the job FOR UPDATE, and refuses outside READ COMMITTED.
- Settled: Mason D1 (2026-11-23/26): a linked ticket is that job's spray; separate work is a separate job or unlinked. Mason 2026-11-26 (r6): a billed ticket cannot be undone, void the invoice first. Mason 2026-11-29 (r10): block Undo once the job is invoiced; corrections go through billing. Field billing is Mason's lane.

## Outcome
A ticket can't leave its job (unlink or move) while that job has any live invoice: its own job invoice, the invoice `jobs.invoice_id` points at, or a live blend invoice on any ticket on that job (soft-deleted tickets included, as job invoicing counts them). Corrections go through billing: void the blocking invoice(s); for a filed ticket, then Undo Filing (#2679); then fix the link. Undo Filing is refused under the same rule. Joining an invoiced job stays allowed (Mason 2026-11-30, Sol A1): once on it, blend billing refuses the ticket (JOB_ALREADY_INVOICED) and this rule keeps it there, so it can't bill twice; a wrong join is corrected by voiding that job's invoice.

Scope (Mason D1): the link is the spray's billing identity. Before any invoice, staff may still correct it (unless the ticket itself is marked billed, which the existing own-ticket trigger already locks); this change freezes it once billing has started. It does not try to detect a ticket that was never linked but describes the same work (no identity exists for that; out of scope).

Smallest change: one owner-only helper `_job_has_live_invoice_20270317(job uuid) → boolean` (the three tests above, the blend-invoice guard's predicate) and one new `BEFORE UPDATE OF job_id` trigger on `blend_tickets`. When a ticket leaves a job it refuses outside READ COMMITTED (as blend invoicing does), takes the old job row FOR SHARE, then refuses `BLEND_TICKET_INVOICED_JOB_LINK_LOCKED` if that job has a live invoice. The existing own-ticket trigger stays as is (re-emitting a pinned body is riskier than adding a sibling trigger). No new table, column or flag. #2679's Undo Filing check calls the same helper instead of its own `invoices.job_id`-only test.

Files: `supabase/migrations/20270317190000_invoiced_job_keeps_its_tickets.sql`, its `docs/changelog.d/` record and `docs/reference/migrations.d/` note, a real-schema Docker prover `scripts/smoke/prove-invoiced-job-keeps-its-tickets-real-schema.mjs`, the decision log entry. Then in #2679: the undo check (one `IF`).

## Authority
Unchanged. The trigger fires for every role and path, admins included (Mason decision 1). It is `SECURITY DEFINER` (owner postgres, `search_path = public, pg_temp`) so a sales rep's RLS cannot hide an invoice from the check. The helper and trigger function have EXECUTE revoked from PUBLIC, anon, authenticated and service_role. Nothing from the screen is trusted: the check reads the stored old job and the requested new one.

## State and failure
- Automatic change: none. Staff get a refusal with the route, matching Mason's r6/r10 choices.
- Existing rows: no rewrite. A ticket already on an invoiced job stays there; only a future change is refused. Saves that resend the same `job_id` are untouched (`IS NOT DISTINCT FROM` returns early, no lock). Production has 0 jobs (read-only, 2026-11-26), so no already-detached tickets to reconcile.
- Timing:
  - Job invoice running while a ticket is moved: the trigger waits on the job row (FOR SHARE vs the invoice's FOR UPDATE), then a new statement re-reads (READ COMMITTED) and refuses.
  - Move first: the invoice waits for the save, then bills without that ticket. Legitimate (pre-billing correction).
  - Sibling blend invoice running: it holds the job FOR UPDATE; same wait-then-refuse.
  - Lock order: ticket row, then job rows FOR SHARE, the same order as blend invoicing; job invoicing never locks tickets, so no cycle. A refused save rolls back whole; no idempotency receipt is saved, so a same-key retry hits the trigger again.
  - Accepted limit (Mason 2026-11-26, #2679): Undo and billing the same job at once can deadlock; PostgreSQL aborts one whole.
- Undo and history: Undo Filing is refused while the helper is true (#2679). After every blocking invoice is voided or cancelled, Undo and the link change work again; a ticket marked billed by hand stays locked by the existing trigger.
- Rollback: drop the trigger, then the helper, only after #2679's Undo no longer calls it. Links changed while the guard is off are not recoverable, so roll back only for a defect.

## Delivery
1. Its own database PR from `origin/staging`. Standalone: it closes the hole on staging today and needs no screen change (the save shows the database message as it does for `BLEND_TICKET_BILLED_JOB_LOCKED`).
2. Then #2679: merge staging, swap its undo check to the helper, restamp its migration after `20270317190000`. Sol round 12 on #2679: Mason yes, 2026-11-29.

## Proof cases (Docker, real migrated schema, as the real callers)
1. Job J has a live job invoice; eligible linked ticket T: `save_blend_ticket` with `job_id` null → refused, T still on J; `create_invoice_from_blend_ticket(T)` still refused.
2. Same, moving T to open job K → refused.
3. J's `jobs.invoice_id` points at a live invoice with no `invoices.job_id` backlink → unlink refused.
4. Sibling ticket A on J has a live blend invoice; unlink B → refused. A soft-deleted sibling with a live invoice still blocks.
5. Void (and separately cancel, soft-delete) the blocking invoice → the unlink succeeds.
6. J with no live invoice → unlink and move succeed (no regression).
7. Save of other fields on T while J is invoiced, same `job_id` → succeeds.
8. (Changed 2026-11-30, Mason, Sol A1.) An unlinked ticket joins invoiced J → allowed; billing it then refuses JOB_ALREADY_INVOICED and moving it off J is refused. A ticket inserted already on invoiced J → allowed.
9. Races, second session seen queued in `pg_locks`: a job invoice holding J (uncommitted), then a move → refused after commit; a blocker that rolls back → the move succeeds.
10. Each refusal asserts the specific error code and that T's stored `job_id` is unchanged; a REPEATABLE READ move is refused.
11. Grants: helper and trigger function not executable by anon, authenticated or service_role; a sales rep is refused on a sibling invoice. Migration re-run refuses cleanly.
12. (#2679) Undo Filing refused for the sibling-invoice and `jobs.invoice_id`-only cases; allowed after the void.

## Mason's decisions (2026-11-29, in this session)
1. Freeze a ticket's job link while that job has any live invoice, for every role, admins included; correction = void first. **Yes, freeze it.**
2. Linking a ticket TO an already-invoiced job is refused too. **Yes, refuse joining too.** Reversed 2026-11-30 after Sol round 1 on this PR showed a refused join leaves the spray billable on its own: **Allow attaching** (Mason).
3. Sol round 12 on #2679 after its Undo check uses the shared rule. **Yes, run 12.**

## Challenge (Astra gpt-6.2-astra high, 2026-11-29, 40 findings) disposition
- 1, 2, 3 (move BEFORE billing, then bill both): scoped by Mason D1; the link may be corrected before billing, and freezes once billing starts. Outcome text corrected.
- 5 (joining traps an unbilled ticket): Mason decision 2. 6: Mason decision 1.
- 4, 16 (split invoices; what releases billing): disproved, the rule counts no invoices; it only freezes the link, using the exact "live" test both billing RPCs already use.
- 7: disproved, `invoices.status` is NOT NULL with a default (schema registry). 8, 9, 11, 21, 26 (job-billing gaps, invoice re-activation, replay binding): pre-existing billing paths, not touched here.
- 10: disproved, blend-ticket order links are disabled (`_blend_ticket_orders_disabled`, 20261107050000).
- 12: soft delete keeps `job_id`; job invoicing and the helper both count soft-deleted tickets.
- 13, 14 (legacy detached tickets): production has 0 jobs (read-only, 2026-11-26); app not in real use yet.
- 15, 17, 18, 20, 22, 24, 33, 34: contract corrected (correction order, fixtures, helper membership, fresh read after the lock, races, READ COMMITTED refusal, INSERT covered, specific-code assertions).
- 19, 23: undo/billing deadlock is the accepted limit; the new trigger takes only FOR SHARE after the ticket row, blend invoicing's order.
- 25: a refused save saves no receipt. 27, 28, 29: #2679's own proofs; the server check stays authoritative, no screen pre-check.
- 30: the message names both routes. 31: disproved (line 348). 32: proof 11. 35: three indexed lookups only when the job changes.
- 36, 37: delivery corrected (restamp #2679 after this; rollback order). 38: proofs. 39: declined (see Smallest change). 40: settled by scope.

## Settled for Luna
- Refuted (Luna round 1, HIGH "a voided invoice is restored to live after the ticket moved"): an invoice can't come back to life. App users lost UPDATE on `invoices` (20260719093000), and no governed RPC moves a voided, cancelled or deleted invoice back to live (voided to draft is a forbidden transition). The prover's `revive` and `reviveDeleted` cases show the direct edit is refused (permission denied), even on a live invoice.
- Accepted limit (Astra 19, 23 above): an undo racing a blend billing can deadlock; Postgres aborts one and the user retries. Nothing is saved twice.
