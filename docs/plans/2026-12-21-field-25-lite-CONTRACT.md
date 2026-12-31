# Behavior contract: Field Application 2.5 (lite)

Source of truth: Part 0 of the 2026-12-21 design Mason agreed in a brainstorm ("yes that's right"), kept outside the repo
in the Codex handoff folder. Part 0 overrides Parts A/B of that note. Code read at `67145e406e` (origin/staging).

## Facts (from the code at that commit)

- Live 2.1/2.2 (production since 2026-12-10, switch `field_batch_stock_enabled` off, 0 batch jobs in production).
  Loads: `field_loads` / `field_load_revisions` / `field_load_inputs` (`20270413210000`). The tank holds
  `finished_gallons + carried_in_gallons`; each input keeps `stock_amount` in the product's `inventory_unit`
  (`_field_load_store_inputs`, line 1003). Stock moves at confirm and correction (`_field_load_write_stock_delta`);
  a leftover sent to the tote returns no stock.
- Carried mix: `_field_load_carried_mix` (re-emitted `20270417120000:1860`) is a share of the whole source tank.
- Close: `close_field_job` (`20270417120000:2132`) validates and writes one `application_records` row per active
  positive-acre pass, captures first-spray prices into `field_job_price_snapshots`, sets `completed`.
  `_field_work_load_overdrawn` was re-pointed by `20270419170000` to "a tank mismatch the office has not accepted".
- Office write gate: `_field_work_assert_access` (`20270417120000:324`) refuses every write on a job that is not
  `scheduled`/`in_progress` or has `invoice_id`. Office = `_field_work_is_office` (active admin, or active sales rep
  without `jobs` in `denied_pages`); any such rep may act on any batch job (live rule, kept).
- Tank correction: `correct_field_load` (`20270417120000:882`) refuses when any linked job is not open or has
  `invoice_id`, and when a closed job filed a dose from its carryover. Admin-only once work is linked.
- Batch jobs cannot be invoiced today: `_refuse_batch_invoice_before_billing` blocks `completed -> invoiced` outside
  the future billing engine (slice 3). So no batch job can have an invoice until slice 3 ships.
- Dose on the legal record = input amount ÷ (tank gallons ÷ carrier rate) (`_field_work_pass_products`): it depends
  on the tank's contents and gallons, never on how acres are split between jobs.
- Holds: `_sync_job_holds` rebuilds holds when a job's status changes; status `completed` stays put here.

## Established decisions

- Part 0 (Mason, 2026-12-21): bill = job rate × acres actually sprayed; tank math is a reference that never writes a
  bill; shared tanks and carries split automatically by acres; >5% off plan is flagged and the office picks planned,
  actual or a typed amount; billing waits for every field sprayed/not sprayed, every flag decided, and no $0 product
  unless confirmed; after an invoice only an admin edits, the invoice is never changed automatically, it shows
  "usage changed" and the admin credits or rebills by hand; stock always comes off the actual tank amounts.
- Billing contract B3 (round once per job and product) and B6 (first-spray-day price) stay slice 3's job.
- Kept from Part B: correction mode (status never changes, so holds are never rebuilt), the label-maximum note
  (SPEC G6; a warning, not a close block, Mason 2026-12-21), one spray-record line per product (Dec 15–20, legally meaningful).

## 1. Outcome and authority

**Result.** The office sees, per closed batch job, what each product was planned to use (rate × sprayed acres) and
what the tanks say it actually used; anything more than 5% off is flagged and needs an office choice; a "ready to
bill?" check gives slice 3 one billable quantity per job and product. Closed jobs can be corrected.

**Smallest change.** One migration on top of live 2.2. No crew-screen or crew-RPC change, no trigger on a shared
table, no money stored. New tables, each with a reason the existing path cannot carry it:

| Table | Why |
|---|---|
| `field_job_billing_decisions` (append-only) | Part 0 requires each flagged product's choice "with who decided and when", and $0 confirmations. Nothing stores either today. |
| `field_job_label_notes` (append-only) | The label-maximum note (G6); nothing stores it. |
| `field_job_corrections` | One open correction per job, who/why, and the before/after billable quantities and acres per field that show "usage changed". |
| `application_record_history` (append-only) | A corrected spray record keeps its original beside it (Q5/Q8/Q12). No direct reading by anyone signed in: it holds lot numbers beside fields and customers, which only Lot Trace shows. |

Dropped from Part B: `field_load_resolutions`, write-off and mark-complete. Under Part 0 no bill reads tank amounts
and stock already left at confirm, so a tank with no acres or an unclaimed carry is a **flag**, not a hold. Also
dropped: the "spray record out of date" flag (corrections below require every affected closed job to be in
correction, so a record cannot go stale).

**New RPCs** (all `SECURITY DEFINER`, `SET search_path = public, pg_temp`, actor = `auth.uid()`, EXECUTE to
`authenticated` only):

| RPC | Who | Notes |
|---|---|---|
| `get_field_job_usage(job)` | office | Products (planned, actual, flag, decision, billable, price status, `state`), per-field split, tank log, flags, label notes (per product), corrections, readiness. |
| `field_job_billing_ready(job)` | office | `{ready, reasons[], billable[]}`; slice 3 calls the reasons helper under its own locks (see 2.3). |
| `decide_field_job_product(job, product, choice, state, quantity, reason, key)` | office; admin once invoiced | Flagged CRX product only; `state` is what the screen showed. Replaced by `20270504060000`: the same, but a retry key a price or any other decision used is refused for good. |
| `confirm_field_job_zero_price(job, product, state, reason, key)` | office; admin once invoiced | Billable CRX product with no positive price only; bound to today's billable quantity. Replaced by `20270504060000`: it saves a $0 price pick, still for that quantity. |
| `save_field_job_label_note(job, product, state, note, key)` | office; admin once invoiced | Open job any time; closed job only inside a correction. Refused (`FIELD_LABEL_NOTE_NOT_OVER`) unless a pass is over that product's maximum now, and (`FIELD_USAGE_CHANGED`) when the over-maximum doses are no longer the ones the screen showed (`state` from `label_over`); the note stores what it covers (each pass then over, its rate and the maximum). |
| `start_field_job_correction(job, reason, key)` / `finish_field_job_correction(job, correction, key)` | office; admin once invoiced | Finish names the correction it closes. |

"Invoiced" = `jobs.invoice_id IS NOT NULL OR jobs.status = 'invoiced'`. The screen sends only ids, the choice, the
state it showed, a typed quantity, a reason, a note and a key; the server derives planned, actual, flags, prices and
the actor.

**Re-emitted live functions:** `_field_work_assert_access` (office write allowed on a `completed`/`invoiced` job
with an open correction; admin-only when invoiced; crew still refused), `correct_field_load` (see 2.4),
`close_field_job` (checks and filing moved into shared helpers used by close and finish; label maximum a warning only, Mason 2026-12-21;
explicit refusal unless `scheduled`/`in_progress`), `end_field_job_unsprayed` (explicit refusal unless
`scheduled`/`in_progress`, so it cannot run inside a correction), `_field_work_pass_products` (one line per product),
`review_field_work_pass` (restore rule on a closed job, 2.4), `set_application_record_lots` (refuses while the record is being
corrected, 2.4; takes the record's version as a sixth argument and refuses a save when the record changed since the editor
read it, or when no version is sent: the five-argument form is dropped, Sol r10). New with it: `get_application_record_lot_state(uuid)`
(admin or sales: the record's products and mark, its lots and its version, in one snapshot) and a private version helper.
Seven readers of filed records also re-emitted, each pinned to its live body, with the being-corrected mark added:
`get_logbook_by_field/customer/applicator`, `get_logbook_faa`, `get_lot_application_trace` (also returns cleared lots
marked `lot_cleared`, and obeys its page switch), `get_field_dashboard`, `get_field_spray_record`.

## 2. State and failure

### 2.1 The numbers (per job J, product P; CRX stock and Customer-supplied kept apart)

- **Sprayed acres(J)** = sum of `applied_acres` of J's active passes (`review_decision` not `removed`).
- **Planned(J,P)** = Σ over J's recipe lines (`job_chemicals`) for P and that source: `rate_per_acre` × sprayed
  acres, converted from `rate_unit` to P's `inventory_unit` (`_field_load_convert_to_stock`). 0 when P has no recipe
  line; NULL when a line cannot convert.
- **Used(L,P)** for tank L = (put in + carried in) × (1 − out), where put in = L's current-revision inputs
  (`stock_amount`), carried in = `_field_load_carried_mix(carried_in_from_load_id, carried_in_gallons)`, out =
  min(leftover, held) ÷ held when the leftover is `carried` or `to_tote` (else 0; 0 when held = 0). NULL (unknown)
  when an input on L, or on a tank upstream in its carry chain, has no stock-unit conversion.
- **Actual(J,P)** = Σ over J's sprayed fields F of Σ over tanks L that F's active segments sprayed: Used(L,P) × F's
  segment acres on L ÷ all jobs' active segment acres on L. The job value is the sum of its field values, so fields
  always add up exactly to the job. `numeric` throughout, never rounded here (a third split carries ~20 significant
  digits; screens round for display, slice 3 rounds once per B3).
- A tank with Used > 0 and no active acres from any job is **unallocated**: in no job's actual.
- **Flag(J,P)** (CRX source only) when planned or actual is NULL, or planned = 0 < actual, or
  |actual − planned| > 5% of planned. Customer-supplied products are shown, never flagged, billable 0.
- **Billable(J,P)**: Customer-supplied 0; not flagged → planned (live; follows acres); flagged → the latest
  decision's stored quantity while that decision is **current** (its stored planned and actual equal today's,
  null-safe, exact), otherwise none (undecided, `DECISION_NEEDED`). This holds on invoiced jobs too: a correction
  that moves the numbers needs a new decision, and the difference shows as "usage changed".
- **State(J,P)** = a hash of product, source, planned, actual and the latest decision's id. A decision is refused
  unless the state the screen showed is today's.
- **Price status** (for the $0 check only; slice 3 owns pricing): positive when P has at least one price on the job
  (a CRX recipe line `price_per_unit_cents` or the first-spray `field_job_price_snapshots.unit_price_cents`) and
  every one of them is > 0, so whichever slice 3 uses, a $0 never passes unnoticed.

### 2.2 Decisions

- `decide_field_job_product`: choice `planned` | `actual` | `typed`, plus the state the screen showed. Refused
  `FIELD_USAGE_CHANGED` unless that state is today's; planned/actual then store today's exact value (refused
  `FIELD_USAGE_UNKNOWN` when it is NULL) and take no quantity. `typed`: finite, ≥ 0, at most 4 decimals, reason
  required. Refused when the job is not closed, or the product is not flagged now or is Customer-supplied. Each row
  stores choice, quantity, unit, planned and actual at decision time, reason, who, when, its retry key and request
  fingerprint. Latest row wins. Two offices deciding on the same state: the second is told it changed. On an invoiced
  job a decision or zero-price confirmation needs an open correction (`FIELD_CORRECTION_REQUIRED`), so every bill
  change after an invoice shows as "usage changed" (Sol r2).
- `confirm_field_job_zero_price`: refused unless P is CRX, billable > 0 now and has no positive price. Stores the
  billable quantity it confirmed; a different billable quantity later needs a new confirmation. It names the line's
  `state` the office saw (a changed line is refused `FIELD_USAGE_CHANGED`), and only the latest confirmation for a
  product counts (Sol r1).
- Both lock the job row. A pass saved on a shared tank by another job after a decision changes this job's actual;
  the decision then stops being current and readiness asks again (no lock across jobs needed). The same holds once this job is
  invoiced (Part 0: "the B9 late-pass rule stands"): the other job's work is always saved and audited there, needs no
  correction here, and the issued invoice never changes. The third pre-staging review asked for a correction on the invoiced
  job instead; not taken, because Mason's rule is to warn, not block, and no batch job can be invoiced before slice 3.

### 2.3 Ready to bill (`field_job_billing_ready`)

`20270504060000_field_billing_preview` replaces the price status, `ZERO_PRICE` and the $0 confirmation with one price
answer and adds reasons: `CONTRACT-field-billing.md`.

Reasons (empty = ready): `ALREADY_INVOICED`, `NOT_CLOSED` (status not `completed`/`invoiced`), `ENDED_UNSPRAYED`
(nothing to bill on this path), `CORRECTION_OPEN`, `DECISION_NEEDED` (per flagged product without a current
decision), `ZERO_PRICE` (per billable CRX product with no positive price and no confirmation for today's quantity).
"Every field sprayed or not sprayed" is already enforced: close and finish refuse a planned field with neither a
pass nor a full-acre closure. Informational flags never block: tank gallons unaccounted > 5%, tank with no acres,
carry not yet taken, a shared tank another job has not closed, label rate over (a note is optional) or not comparable.

**Slice 3 duties (not built here):** when it invoices, lock the job, every job sharing its tanks and those tanks
(the close order), call the reasons helper under those locks, and invoice the billable list it read then. "Usage
changed" against an invoice is shown per correction here (`billable_before` vs `billable_after`); comparing
against the invoice's own quantities is slice 3's. So is `application_records.invoice_id` on records a correction
re-files on an invoiced job (Finish neither sets nor clears it; a retired record's link survives only in history).

### 2.4 Correction mode (closed jobs)

- **Start**: office (admin once invoiced); batch job, status `completed` or `invoiced`, not ended unsprayed from
  the field (a job a correction emptied may be corrected again, so a mistaken Finish can be undone), no open
  correction; reason required; stores the billable list as `billable_before`. Status never changes.
- **Edits while open**: the existing office RPCs (pass save, review keep/remove, note link, close remaining acres)
  pass `_field_work_assert_access`. Crew writes stay refused. `close_field_job` and `end_field_job_unsprayed`
  refuse. Decisions, zero-price confirmations and label notes may be saved.
- **Tank fix** (`correct_field_load`, admin once work is linked, as live): allowed when every linked job is open,
  in correction, or ended unsprayed and not invoiced, and every closed job that filed a dose from its carryover
  (down the chain) is in correction. Otherwise `FIELD_LOAD_CORRECTION_NEEDED` names the job. When a linked job is
  closed, an input with no stock-unit conversion is refused (`FIELD_LOAD_CORRECTION_UNIT`), and the recorded leftover
  moves to the new revision unchanged (the fix is to contents, not the gauge reading). Stock moves through the live
  writer.
- **Finish** (names its correction): same locks as close.
  - Sprayed acres left: the same checks as close (one shared helper; the label maximum is a warning, not a check), then
    re-files: a pass with a record that was saved again (or reviewed), or whose tank changed, is copied
    (record + fields + lots as JSON) into `application_record_history` and updated in place (same id and record
    number; the filed applicator name and license stay unless the applicator changed, and each product's filed EPA number and
    restricted-use flag stay, for a restored pass from its last archived record; a product new to the record is filed as today; a lot whose product left the
    record is removed, it stays in history); **lots: clear and re-enter** (Mason, 2026-12-21; always, 2026-12-22): a record whose pass the correction
    touches loses its typed lots, even when it was saved again with nothing different, and (history keeps them) it is listed in `lots_to_review` (`tanks_changed`,
    `quantity_changed` or `record_changed`) for the office to enter them again. "Touched" is read from a snapshot taken
    at Start (`pass_tanks_before`): the pass's fingerprint and every tank it drew from, up the carry chain, with its
    revision, so any tank fix (same amounts from another warehouse included) counts. A record whose pass and tanks did
    not change is left alone (a 2.2 record in its older shape too); a new pass → new record; a record whose pass is
    removed → history, then deleted (numbers retire as Undo Filing does); a filed pass edited to 0 acres is refused
    (`FIELD_CORRECTION_ZERO_ACRES`: use Remove, which asks for a reason and checks who may do it, or put the acres back); a pass a later correction
    restores is filed with no lots and, when its retired record had lots, listed (`restored`). Records are locked before they are copied, in the lot
    editor's order. Finish stores the record ids it filed and the lot list, so a late retry returns them. A sprayed pass whose tank now holds no product is
    refused (`FIELD_JOB_CLOSE_PRODUCTS_EMPTY`). First-spray prices: missing ones are captured; on a job that is not
    invoiced every price moves to the (possibly corrected) first spray day, as close does; on an invoiced job
    captured prices stay; a carried product missing a price is priced on the first day it was sprayed, not the tank's mix
    day. A job a correction had emptied loses its ended-unsprayed mark.
  - No sprayed acres left: the end-unsprayed checks (no filed blend ticket, no unconverted stock), every filed
    record goes to history and is deleted, and the job is marked ended unsprayed (status unchanged).
  - Stores `billable_after`, `ended_unsprayed` and its retry key; closes the correction. Any failure saves nothing.
    An unchanged Finish changes nothing on the records but the being-corrected mark (and so `updated_at`), so it also
    serves as "cancel". A history copy therefore shows the `updated_at` of the correction's Start.
- **Who re-files** (security review M1, settled from Part 0): before an invoice, any office user may Finish a
  correction, which rewrites or retires that job's filed spray records; after an invoice only an admin may. This is
  Part 0's rule ("after an invoice only an admin edits"), not a new one. Unlike Undo Filing (admin only, no copy kept),
  every rewritten or retired record keeps its original in `application_record_history`, with who and which
  correction.
- **Crew on a closed job's tank** (security review H1/H2): refused (`FIELD_WORK_JOB_CLOSED`) even for a tank with no
  work linked, as 2.2 refused them; a non-admin is refused once a linked job is invoiced.
- **Accepted side effects**: `set_field_job_done` passes the gate inside a correction and may set or clear
  `field_work_done_at` on the closed job; that field is read only together with `in_progress`, so nothing changes. A
  correction that adds acres on a tank shared with another closed job makes that job's decision stale (2.2), which its
  readiness then shows.
- **"Usage changed"**: a closed correction whose `billable_after` differs from `billable_before` shows that
  difference on the job. The invoice is never touched; the admin credits or rebills by hand.
- **Not in v1**: changing a recorded leftover on a closed job (it changes only the reference actual; the office can
  type the bill amount). Consequence: the actual split stays as first recorded.

- **Label maximum: warn, don't block** (Mason, 2026-12-21, option B): `get_field_job_usage` lists each pass over its
  size's label maximum (`label_over`, flag `LABEL_RATE_OVER`) and each it cannot compare (`LABEL_RATE_NOT_COMPARABLE`);
  the office may add a note, which covers a pass up to the rate it listed against the same maximum. Close and Finish
  never wait for a note. It reads the size's own maximum only: EPA-registry maxima and per-100-gallon limits are not
  checked (named follow-up: a hard label gate reusing the product rate checker).
- **Oversized carry** (Sol r2): a carry recorded larger than its source tank held makes that tank's carried products'
  actual unknown, so the office types the bill amount; the 5% flag compares the actual at 10 places.
- **Deferred, named** (Sol r2 MEDs): a lot editor opened before a Finish that moved its pass can still save an empty-
  version lot (the live lot editor's version covers lot rows only; fix belongs to that editor); a tank fix inside a
  correction commits stock before Finish re-files, and the spray log shows the old dose until Finish (the job shows the
  open correction and billing is blocked; PR 2 shows it on the job); the live 2.2 carry helper does not cap an oversized
  carry in the filed dose (pre-existing, own fix). Sol r4 MEDs, deferred with reasons: the stale lot editor and the
  tank fix committing before Finish (repeats of the above); while a correction is open after an acreage change, the
  spray report refuses to print because the job's acres and the filed records differ (correct: the record is in flux;
  the report now says a correction is open); a label note records the rate at save time, which
  another user may have raised meanwhile (fixed after Sol r6: a note names the state its author saw). Sol r5 MEDs, deferred with reasons: the stale lot
  editor and label-note rate (repeats); an unchanged Finish runs the close checks, so a tank mismatch made stale by
  another job's later acres must be accepted again before Finish (correct: the tank's numbers did change); the Jobs
  screen's own close precheck does not yet name a water-only tank (the database refuses it with a clear message; PR 2
  adds it to the precheck); a retry key reused by a different action after its 24-hour receipt expired is refused
  as reuse (the app makes a new key for every action, so this needs a client bug). Sol r6: the
  separate "is a correction open" check is gone; the mark is on the record (next bullet). Deferred again, with reasons: the
  stale lot editor (the live lot editor's own version check; own fix); the uncapped 2.2 carry helper (pre-existing).
- **Being corrected: mark it** (Mason, 2026-12-21). `application_records.being_corrected` is true on every filed record
  of the job from Start to Finish, set and cleared in those transactions; nobody can write it directly. The row carries
  it, so whatever reads a record reads its mark in the same query. Lists, the four logbooks, the field dashboard, Lot
  Trace and Posted Applications show "Being corrected"; their CSV and PDF exports read the records again when pressed and
  carry the mark. The customer spray report refuses to print until Finish. An applicator sheet's history shows "Spray
  record being corrected" instead of the old rates. An export made before a correction starts is a snapshot of that
  moment. Lot Trace always finds a lot a correction cleared, or that went with a removed pass, marked "Cleared by a
  correction". That row shows the record as it was filed with the lot (its field, customer, day, applicator and number),
  never the corrected one, once (the latest copy) per field and customer the lot was ever filed with; it is left out only when the pass's
  record carries the same lot again for the same field and customer. The mark and the invoice come from the pass's
  record now (from the archived copy when the pass has none). Lots cannot be saved while a record is being corrected
  (`APPLICATION_RECORD_BEING_CORRECTED`), so the archived lots are the ones it was filed with. The search obeys the Lot Trace page switch for every row, live or archived; a user who has Lot Trace but not
  Jobs still gets archived rows, because a recall must be complete.
- **Restoring a removed pass on a completed job** (Mason, 2026-12-21, after Sol r7): only an admin, the job's creator or
  whoever entered the pass, by Restore or by Keep, as for Remove. An open job keeps the 2.2 rule (any office user).
  Entering a new pass in a correction stays open to any office user (decision 2): it is filed under their own name, and the
  rule only stops a removal being quietly undone.
- **Taking a filed spray record out: every way in** (checked 2026-12-22 against live functions, grants and triggers).
  Remove, then Finish: a reason, and only an admin, the job's creator or whoever entered the pass. An edit to zero acres, then
  Finish: refused at Finish, the one step that retires a correction's records, whichever screen or call saved the edit. Undo
  Filing: admin only, unchanged. Direct table writes: none on spray records; on a batch job's passes a trigger refuses them, and
  a filed pass cannot be deleted. A retry of a Finish that already worked returns its saved result; access is checked again
  after the lock waits. An edit that leaves some acres stays with the people who may edit the pass, with the original in history.
- **Independent reviews of 2026-12-22** (access: 0 BLOCKER, 0 HIGH, 4 MED, 12 LOW; schema drift: 0 BLOCKER, 1 HIGH, 4 MED, 13
  LOW). Fixed: a correction re-read a product's EPA number and restricted-use flag from today's catalog (HIGH; now kept as
  filed, with a restored pass's applicator name and license); a product first priced in a correction took today's customer
  tier; close, end unsprayed, pass review and the lot editor check access again after their last lock wait; every other
  role's default grant on the new tables is taken back; a finished correction row is final; the file refuses to run outside
  one transaction or without the kept-label trigger; more grant checks after apply and after the undo script.
  An ordinary close also changed in one way: a pass with no acres no longer accounts for a planned field.
  **Must be settled before the stock switch is turned on** (batch jobs do not exist in production until then), each its own
  change to a live 2.2 or older function, named in the PR:
  (a) the job save's completed-job lock covers a batch job's recipe rate, price, customer and season too; (b) the pass editor
  stores who edited a pass; (c) it accepts the pass's own applicator after that person changed role; (d) it accepts
  restricted-use answers already stored on the pass, and a correction cannot drop one from the current record only because its
  question was retired (Sol r8; the original stays in the archive). (e), the lot editor noticing that the spray record itself
  changed, is DONE in this change (Sol r10): the editor reads the record again when it opens and sends its version, and the
  database refuses a save when the record changed since.
  Known and left: the Lot Trace switch applies to the search and the archived lots (the older read rules for lots are their own
  item); a retry returns the caller's own saved result before access is checked again; Finish
  is not tied to what the screen showed (close is not either); an edit to very few acres is an edit, with the original kept;
  "invoiced" means the job's own invoice link or status, a slice 3
  duty if an invoice is ever saved before the link; there is no in-app reader for an archived original without lots; the
  archive keeps no customer name, and Finish no old prices; the new operations are not on the bound-receipt trigger's list (each binds its own).
- **Sol r7 lesser findings.** Fixed: an unchanged filed pass is left alone before Finish's record checks, so an old record
  with no products cannot strand a correction. Deferred, named in the PR: the stale lot editor (also when a pass moved
  tank); an edit prepared in one correction and saved in the next one (the pass version still has to match); a tank fix's
  stock credit standing while Finish is refused (the correction stays open and marked until fixed); a Record Book already
  on screen on another device shows the mark after its next load; a many-page CSV taken while a correction starts or
  finishes can mix rows from before and after (an export is a snapshot; run it again); PR 2: the review screen should hide Restore and Keep from
  someone the database will refuse. The CI guard checks that a reader
  names the mark, not how it uses it (proof cases 37 and 39 check the database side).
- **Sol r8** (2026-12-22, 1 HIGH). Fixed: the field dashboard's phone list shows the mark; the automatic check covers every
  layout of a screen; a lot search is read page by page, so a long result is never cut short, and its count keeps two fields
  with the same name apart. Deferred, named in the PR: (d) and (e) above; Lot Trace stops finding cleared lots after the undo
  script, which warns with their count. Older, own issues: the lot editor's page rule, and its boxes staying open to typing while
  a save runs.
- **Sol r9** (2026-12-22, 1 HIGH). Moving acres between the same two tanks left the record's own figures equal, so its old lot
  amounts stayed. Fixed by removing the "did it change?" check (Mason, 2026-12-22): a touched pass always clears its lots. The
  lot search no longer needs a 2.5 column to sort, so it survives the undo script, and its summary counts spray records and
  says how many rows a correction cleared instead of guessing fields. Deferred, named in the PR: a pass draft from one correction
  saved into a later one, a reworded restricted-use question on an old answer (with (d)), the lot editor opening on a marked
  record (its save is refused). Older, own issue: Posted Applications "Export CSV" reports success with no file.
- **Sol r10** (2026-12-22, 1 HIGH). The lot editor built its boxes from the products on the list row it was opened from, but Save
  replaces every lot, so a lot for a product a correction had added since was deleted without being shown. Fixed with one rule
  for the whole "stale lot editor" family: the editor reads the record when it opens (products, the "being corrected" mark,
  lots, a version) and sends the version; the database refuses a save when the record changed since, or when none is sent.
  The version covers the mark, products, field, customer, acres, volume, day and how many times a correction re-filed the
  record. A lot for a product the record no longer lists still gets a box, so Save cannot delete a lot unseen. Also fixed:
  "usage changed" compared acres inside the product rows, so a job with only grower-supplied products missed acres or payer
  moves (the acres per field and payer now have their own columns on the correction); a second correction that changed nothing on
  an ended-unsprayed job overwrote its date, person and reason (marked once now); the lot boxes lock while a save runs.
  Deferred, named in the PR: a restricted-use answer for a retired question (with (d)); Lot Trace cannot tell two
  same-named fields of one customer apart; the undo script hides lots a correction cleared (it warns with their count); a
  spray report started just before a correction began can still print the dose from before it (an export is a snapshot);
  `RecordNumber` takes the mark as optional on purpose, so the app survives the undo script. Older, own issues: the lot
  writer's access check, the carry not capped, the Posted Applications export that makes no file.
- **Every "looks unchanged" check, read again after Sol r9** for the same trap (same total, different split). Fixed: "usage changed"
  compared job totals only, so acres moved between fields, which can have different payers, showed no difference (and after Sol r10 the acres no longer sit inside the product rows, which a grower-supplied-only job does not have). Checked and
  kept: an untouched pass (a fingerprint of the pass, its fields, tank acres and crew, plus every tank's revision up the carry
  chain); the mark (set by Start, cleared by Finish, no comparison); an office decision (it is about the job's product
  total, and both totals are its basis); the label note (rate and maximum per pass, from each tank separately); the filed
  applicator name and EPA answers (kept on purpose); a gauge reading kept through a tank fix (it is a measurement).
- **Known limits of the mark** (both migration reviewers, 2026-12-21): a browser tab opened before the app update shows and
  exports records without the mark until it is reloaded; a rep denied Jobs cannot see corrections, so a job with no filed
  record would read as not in correction to them, but the only prints that ask are on the Jobs pages they cannot open; the
  app must follow the database (it reads the new column by name), which on staging means spray prints wait for that
  migration run; the undo script warns that Lot Trace stops finding cleared lots.

### 2.4a Every reader of filed spray records

From a search of `src/`, `supabase/functions/` and `api/`, plus the database's own function and view list (views: none).
CI (`beingCorrected.test.ts`) and proof case 39 fail on a reader not covered here.

| Reader | Reads through | While a correction is open |
|---|---|---|
| Application Records list, CSV | `application_records` | Badge; CSV reads again, "Correction status" column |
| Logbooks (customer, field, applicator, FAA), CSV and PDF | `get_logbook_*` | Badge; CSV column; PDF marks the record number; both read again |
| Field dashboard Applications tab, CSV | `get_field_dashboard` | Badge; CSV reads again, column. The season totals above the list have no mark of their own |
| Lot Trace (no export) | `get_lot_application_trace` | Badge; cleared lots found and marked |
| Reports, Posted Applications (its "Export CSV" button does nothing; older, own issue) | `application_records` | Badge |
| Customer spray report PDF (Jobs, Job page, bulk) | `readSprayedFigures` | Refuses: "A correction is open on this job…" |
| Applicator sheet PDF: this job's sprayed figures | `readSprayedFigures` | Refuses |
| Applicator sheet PDF: earlier applications per field | `application_records` | "Spray record being corrected" in place of the rates |
| Chemical Summary PDF and CSV (many jobs) | `readSprayedFigures` | That job is left out of the totals; the PDF names it with the reason, the message on screen counts it |
| Master Mix, Projected Use | `readSprayedFigures` without batch records | Plan figures only; batch records are never read |
| Crew spray record | `get_field_spray_record` (no screen yet) | Returns the mark |
| Lots editor | `get_application_record_lot_state`, read again when it opens | Says "being corrected" before anyone types and cannot save until Finish; builds its boxes from the record as it is now, not from the list row; a save for a record that changed since is refused |
| Monthly summary, month close | `get_monthly_summary`, `close_accounting_period` | Count and acres totals only, no record shown; a month closed mid-correction keeps the acres filed then |
| Blend ticket screens; `process-blend-ticket` edge function; `get_field_job_work`; product identity preview | existence check | Shows no record |
| Quote and job stock holds, job invoicing | job-level records | Ordinary jobs only; batch jobs cannot be invoiced yet |

**Seen in a browser (2026-12-22)**, on the private local copy with invented jobs, a correction open, at phone (375 px) and
computer (1280 px) width; `scripts/local-app/e2e/field-being-corrected.spec.ts` repeats it. A job with no correction never had
the mark.

| Reader | What was seen |
|---|---|
| Application Records | Badge under the record number at both widths; CSV says "Being corrected" |
| Four logbooks | Badge at both widths; CSV column filled; each PDF prints "(being corrected)" after the record number |
| Field dashboard, applications | Phone list and computer table each show the badge; CSV column filled |
| Lot Trace | Badge at both widths, and "Cleared by a correction" on a lot a correction cleared. On a phone the record number was seventh and off-screen, so it now comes second |
| Reports, Posted Applications | Badge at both widths |
| Customer spray report (Jobs list, Job page) | No file: "A correction is open on this job. Finish it before printing the spray record." |
| Applicator sheet, this job (bulk print) | No file; the same reason with the job number |
| Applicator sheet, another job on the field | Earlier application reads "Spray record being corrected", no rates |
| Chemical Summary | Totals leave the job out; PDF and CSV name it with the reason; the message on screen counts it |
| After Finish | Badge gone from Application Records and the field dashboard's phone list |

Not opened: Master Mix and Projected Use (they never read filed records), the crew record (no screen yet), monthly totals.

### 2.5 Legal record: one line per product

`_field_work_pass_products` sums all sources of a product on a pass into one line (5 lb CRX + 5 lb grower on 10 ac
= 1 lb/ac). `customer_supplied` is true only when every source was the grower's; `source_vendor_id` is kept when
there is one source, else NULL; `source_vendor_name` lists the sources; `mixed_sources` is true when ours and the grower's share the line, and such a line carries `crx_quantity` and
`customer_quantity` (Sol r4 HIGH 1), which the spray report prints ("CRX stock 5 lb / Customer-supplied 5 lb") so the
grower's share is never shown as CRX stock. Every tank a pass sprayed acres from must hold product, else close and
Finish refuse (`FIELD_JOB_CLOSE_PRODUCTS_EMPTY`, Sol r4 HIGH 2).
Records already filed keep their lines until
a correction re-files them (the original stays in history). The label-maximum check is per tank segment, so an
average across tanks cannot hide a high dose.

### 2.6 Timing and retries

- Every mutating RPC requires `p_idempotency_key`; the same key and body returns the first result; a different body
  is refused (`check_idempotency_intent`); receipts bound with `_bind_replay_receipt_20261015`.
- The key and request fingerprint are also kept on the row each RPC writes (decision, note, correction start and
  finish), so a retry after the shared 24-hour receipt expires returns the first result instead of adding a row,
  opening a second correction or closing a later one; a different body with that key is refused
  `IDEMPOTENCY_KEY_REUSED`.
- Finish and close lock the job, every job sharing its tanks, its tanks and their upstream chain, in id order (the
  live close order), so a pass save lands wholly before or after. Start, decide, confirm and note lock the job row.

### 2.7 Existing rows and rollout

Production has 0 batch jobs, so no live legacy rows. Staging test jobs keep their filed records; the new reader
covers them read-only. The deployed app keeps calling `close_field_job` with the same signature; it now also refuses a tank
that holds no product (`FIELD_JOB_CLOSE_PRODUCTS_EMPTY`), shown by the existing error text; the label maximum never
blocks it. No switch changes. PR 1 and PR 2 reach production in
the same release (the screens are how the office decides and corrects).

## 3. Delivery

PR 1 database: migration, reverse script `scripts/smoke/field-25-lite-reverse.sql` (re-emits the seven write-side bodies
and the seven readers, drops the new functions, keeps the tables and the `being_corrected` column; refuses while any correction is open), proof runner, changelog record,
types. PR 2 screens (office review: usage table, flags, choices, label notes, Correct job / Finish, tank log) opens
after PR 1 is on staging.

## 4. Proof cases (disposable database from the production baseline, invented data, run as the real callers)

1. C1: fields 49/110/69 ac, 32 fl oz/ac, 58 gal in one tank, ran dry → actual 58 (12.4649…/27.9825…/17.5526…),
   planned 57, 1.75% → not flagged, billable 57, ready.
2. C2 shared + carry: tank 1 40 gal, jobs 60/90 ac, 150 of 2,400 gal carried; tank 2 35 gal, job 2 only → actual
   job 1 = 15, job 2 = 22.5 + 37.5 = 60; total 75 = 40 + 35. Shared-tank flag only while job 2 is open.
3. Over-dump 10%: flagged; `DECISION_NEEDED`; decide `actual` → ready, billable 11. A later pass on the shared tank
   by another job → actual 5.5, decision stale, billable none, `DECISION_NEEDED` again.
4. Decision refusals: stale state, typed without reason, quantity on planned, 5 decimals, negative, unflagged
   product, open job.
5. Substitute: recipe X planned > 0 actual 0 and Y planned 0 actual > 0 → both flagged.
6. $0: an unpriced billable product → `ZERO_PRICE` until confirmed (reason required, quantity stored); a
   Customer-supplied product → never.
7. Label (warning only, Mason 2026-12-21): average at the maximum but one tank over → shown as over and uncovered;
   close is not refused; a note for that product covers it (a note for a product not over is refused; a retried note
   adds no row); units not comparable → flag, and the pass listed in `label_unchecked`.
8. C9: per-field actuals add up exactly to the job actual.
9. Correction (not invoiced): rep starts; admin adds 2 gal to a tank → stock −2, actual +2; rep edits acres →
   planned follows, decision needed, decided; finish → original in history, same id and number; the lot (typed for
   the old acres) goes to history and the record is listed for lot review.
32. A filed pass edited to zero acres: the live pass writer refuses a zero-acre tank line; with no tank line it saves, and
   Finish refuses it for everyone until the pass is removed or its acres are back.
46. The pass's named applicator, now in the office, cannot take a filed record out that way or by Remove; an admin removes it
    with a reason.
47. Nobody signed in can read `application_record_history` directly.
49. The catalog's EPA number and restricted-use flag and the applicator's name change after filing: a correction keeps the
    filed ones (pass saved again unchanged, which still clears its lot; notes fixed; removed then restored).
50. A product added to a tank by a correction after the customer changed tier is priced at the job's own tier.
51. A finished correction cannot be changed or deleted, even by the database owner.
52. A tank fix that began before Start and waited for it: the product it adds is priced at the job's own tier.
53. After a job is invoiced, another job sharing its tank removes a pass: saved, the invoice row unchanged, the decision no longer
    current, a rep still refused on the invoiced job.
55. Acres moved between the same two tanks: the record reads the same, and its lot still goes to history and is listed.
56. Acres moved between two fields with the same job total: "usage changed"; a correction that changes nothing is not.
54. Access taken away during a correction: a change already under way is seen by the pass edit, a new pass, Finish, another
    person's pass, a removal, a tank fix, Start and the lot save (all refused, nothing changed); once a save or Finish has
    checked access, the change waits until it is saved.
48. A product's label maximum raised, lowered or first set after spraying changes neither a sprayed job's warning nor its
    note; a tank product not on the recipe follows the product.
35. A dry product stocked in pounds with a 16 oz/ac recipe plans 10 lb on 10 ac ('oz' on a dry product is a dry ounce).
36. A closed job's tank fix putting the grower's liquid product in pounds is refused (`FIELD_LOAD_CORRECTION_UNIT`).
37. While a correction is open the record, the four logbooks, the field dashboard, the crew spray record and Lot Trace all
   return the mark; after Finish none do; an admin cannot clear it by hand. In the app (unit tests): the list, logbook
   and field dashboard exports read again and carry the mark, a failed read exports nothing, office and crew spray
   reports refuse, and an applicator sheet's history shows a placeholder instead of the old rates.
41. A pass moved to another field: its cleared lot traces to the field and day it was filed with, still after the lot is
    typed again; the mark shows on both rows.
42. A rep denied Lot Trace is refused; one with it gets every row; the Jobs switch alone does not block it.
43. On a closed job in correction, another rep cannot put a removed pass back (Restore or Keep); an admin can; an open job
    keeps the 2.2 rule.
45. Lots cannot be saved while the record is being corrected; after Finish they can.
57. A lot editor opened before a correction added a product cannot save: its version is refused, the lot entered since
    survives, a save with no version is refused, and the editor read shows the mark and the new product.
58. The editor read is for admin and sales only; a missing record is refused.
59. "Usage changed" also sees acres moved between fields on a job with only grower-supplied products (no billable row).
60. A second correction that changes nothing on a job already ended unsprayed keeps its date, person and reason.
44. An unchanged Finish on a record with no products finishes and leaves the record as it was.
38. A lot a correction cleared is always found by Lot Trace, marked, also after other lots are typed and for a removed
   pass (case 30); typed again it shows once, live.
39. No database function a signed-in user can call reads filed spray records, directly or through a private helper,
   without the mark, except a list with reasons.
   `src/lib/beingCorrected.test.ts` checks the same for the app's files, in CI.
40. Retries: a late Start retry (before and after its receipt expires) never marks a finished job again; a late Finish
   retry or a refused Finish never clears the mark of a newer correction.
10. Invoiced: rep start/decide/edit/finish refused, admin allowed; finish → `billable_before` ≠ `billable_after`
    shown; prices keep their day; status stays invoiced.
11. Roles: applicator, driver, anon, inactive admin and rep with Jobs denied refused on every new RPC; no direct
    table write; a rep may act on another rep's job.
12. Retries: same key → same result, no second row; same key, different body → refused; the same after the shared
    receipt expires (decision, start, finish).
13. Races (two sessions): a pass save against Finish and against close, both orders.
14. Grams → pounds: confirm 500 g of a lb-inventory product, correct to 0 → inventory back exactly.
15. Holds, status and completion time unchanged across a whole correction.
16. Closed job: tank fix and review need a correction; inside one, `close_field_job`, `end_field_job_unsprayed`,
    crew saves and a second start are refused; a tank fix upstream of a closed job's carryover →
    `FIELD_LOAD_CORRECTION_NEEDED` naming it; an unconvertible unit → `FIELD_LOAD_CORRECTION_UNIT`.
17. One line per product: 5 lb CRX + 5 lb grower on 10 ac → one line, 1 lb/ac, parts CRX 5 + grower 5.
34. A pass on two tanks, one corrected to water only → Finish refuses (`FIELD_JOB_CLOSE_PRODUCTS_EMPTY`).
10 (extended). The invoiced job has a real linked invoice; the correction leaves the invoice row and the link unchanged.
18. Reverse script: refused while a correction is open; then restores the seven bodies; a 2.2 close still works.
20. A removed pass's record, field row and lot are deleted; the original stays in history.
21. Zero sprayed acres at Finish → ended unsprayed, records retired, status and holds unchanged.
22. Two offices decide at once on the same state → the second is told it changed.
23. Not invoiced: a corrected first spray day reprices.
24. A product corrected off the tank leaves the record and its lot.
25. Ended unsprayed: the crew member who mixed an unsprayed tank cannot fix it; the office can.
26. An unsprayed tank on a closed job in correction: crew refused; once invoiced, a rep refused, an admin allowed.
27. Finish refuses a sprayed pass whose tank holds no product.
28. Label: a zero maximum, and a dose over the maximum in the fifth decimal, both show as over (close not refused).
12c. A Finish key never closes a second correction, even after its receipt expires.
12d. A decision retried after the job was invoiced returns its saved result; a new rep decision is refused.
15b. A product renamed during a correction is not a usage change.
6b. Zero price: a stale screen is refused; only the latest confirmation counts.
15c. An unchanged Finish archives nothing; a single-source line keeps the 2.2 shape (no `mixed_sources` key).
16c. Upstream tank fix: a grower product in an unconvertible unit is refused; the open source job keeps a current gauge
    and closes.
29. A pass corrected onto another tank loses its typed lot (history keeps it) and is listed for lot review.
30. A removed pass restored by a later correction is filed with no lots and listed (`restored`); a re-entered lot traces.
12e. A Finish retried after its receipt expired and later corrections returns the records that Finish filed.
28 (extended). A dotted `fl. oz/acre` label maximum is compared like `fl oz/acre`.
7b. A label note covers the dose it documented; a correction raising that pass shows uncovered; Finish never waits.
33. A tank fix with the same amounts still clears the lots of records that sprayed it; other records keep theirs.
33b. A correction that changes only a record's notes clears its lots (`record_changed`).
12f. On an invoiced job even an admin changes the bill only inside a correction.
29b. Same tank, acres changed: the typed lot goes to history and the record is listed.
31. One product with our gallons and the grower's pounds on a closed job's tank: the fix is refused.

## Cold challenge (Astra, gpt-6.3-astra high, 2026-12-21)

62 findings. Accepted and built: unconvertible units on a closed job's tank fix, empty product list, unknown
upstream carry, ended unsprayed, stale-state decisions, zero-price bound to quantity, price rule on every source,
reprice rule, zero-acre Finish, changed-only re-filing with applicator and lots, per-segment and per-product label
checks, durable retry keys and Finish by correction id, slice 3 duties, reverse refusal while open. Later reviews (security, schema drift, Luna round 1) added: crew never fix a closed job's tank, admin only once invoiced; an emptied job can be corrected again; mixed-source lines marked; convertible units on an upstream tank too; a zero label maximum counts; label rates compared unrounded (10 places); one Finish key per correction; Luna round 2: a retry gets its saved result even if the job was invoiced meanwhile, and "usage changed" compares product and quantity only. Declined with
reasons recorded in the session (pre-existing live stock-writer behavior, already enforced, flags rather than
blocks, or B6/slice 3 scope). No business decision for Mason arose.

## Mason's decisions (2026-12-21, after Sol round 3 hit the three-round stop on lots and label notes)

1. **Lot numbers: clear and re-enter.** Any correction that changes a spray record clears that record's typed lot
   numbers; history keeps a copy, and the record is listed for the office to type its lots again.
2. **Who corrects filed spray records before invoicing: office can.** The current rule stays: office before an invoice,
   admin after.
3. **Label maximum: warn, don't block (option B).** Over-maximum passes show with an optional note; a hard gate
   (size and EPA maxima, per acre and per 100 gallons, uncheckable passes needing a note) is a named follow-up.
4. **A record being corrected: mark it (option A, after Sol round 6).** Lists, logbooks and exports keep working while a
   correction is open, with those records clearly marked "Being corrected"; the customer spray report still refuses.
   Typed in the build session ("A: mark it") and picked again on a decision card in the design session ("Export, but
   mark them").
5. **Sol round 7: approved** (decision card in the build session, "Yes, run round 7"). One round on the "Being
   corrected" version, after the proof and checks pass. Another BLOCKER or HIGH stops the work and goes to Mason; an
   eighth round needs a new yes. It covers no live apply, deploy or stock switch.

6. **After Sol round 7: fix and run round 8** (build session, "Yes, fix and rerun"). Round 7 found three HIGH problems. The
   agreed fixes: a cleared lot traces to the record as it was filed with that lot; Lot Trace obeys its page switch; on a completed
   job a removed pass can be restored only by the people who may remove it. Same limits as round 7: one round, stop on
   another BLOCKER or HIGH, no live apply, deploy or stock switch.

7. **After the pre-staging migration review: fix both, then the same round 8** (build session, 2026-12-22, "Yes, fix both").
   The review, run before round 8, found two HIGH problems. The agreed fixes: nobody reads the spray record history directly;
   Finish refuses a filed pass edited to zero acres and sends the office to Remove. Round 8 was unspent and keeps its limits.

   Third pre-staging review (2026-12-22), also fixed: Start records which products were already priced, so a save waiting while
   a correction starts is priced as part of it.
   Fourth and fifth pre-staging reviews (2026-12-22), also fixed at the root: every write holds the caller's own staff record
   from its access check until it is saved (the pattern deliveries, purchase orders and quotes use), so an access change
   already under way is seen, and a later one waits. It covers every batch-job write that uses the shared access rule,
   the office actions, the tank fix and the lot save, whatever they wait on afterwards.
   Known and left: switching someone to applicator locks the open jobs already assigned to them, so if that person is saving
   work on such a job at the same moment, the database can refuse one of the two; nothing is half saved and a retry works.
8. **Label maximum: the limit saved with the job** (decision card in the design session, 2026-12-22, "Fix it and keep going").
   The second pre-staging review found the warning read the product's current maximum. It now uses the maximum the job kept
   when it was sprayed (20270430090000), a kept "no maximum" included, and the product's own only when the job kept none: a
   tank product that is not on the job's recipe, or a job with no kept label. The product's form (liquid or dry) is always the
   product's own. Same answer: small, clear fixes from this
   database review go in without asking each time; a business choice, a returning problem or a BLOCKER or HIGH in round 8 stops.

## Open business decisions

None.
