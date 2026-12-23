# Known Issues: accepted risks

**Last verified:** 2026-12-14 for the live ledger only (latest live row `20261214092124`); KI-30 EPA numbers 2026-11-09; other evidence retains its stated dates. Triage 2026-11-22: see changelog.d.

This file lists only the risks and limits we decided to live with. Open work is in [GitHub issues](https://github.com/croprxsolutions/CRX_Manager_V1.0/issues); Mason's own priorities are in [TO_DO_LIST.md](TO_DO_LIST.md).

- **Do not fix or re-open anything here without a new decision from Mason** (or from Taha, where the entry names Taha).
- Some open items are not described in public issues. Mason keeps that list; ask him.
- The long version of this file, with every entry as it stood, is in Git; the [removal record](../audits/2026-12-23-removed-finished-docs.md) says how to read it. Older entries and section numbers such as §0d, §4b or F06 are in [the October archive](archive/KNOWN_ISSUES-history-2026-10.md).

**Update rules.** A NEW finding goes in a GitHub issue (Mason, 2026-12-22; [decision](decision-log.d/2026-12-23-open-work-lives-in-github-issues.md)). When an item here is fixed or decided, edit this file.
A fixed item is removed from here and its text (with the PR or migration that fixed it) is appended to the
archive. Do not re-fix something listed here as ACCEPTED without a new decision from Mason.

---

## Accepted risks

| ID | What | Why accepted |
|---|---|---|
| KI-17 | Blend-ticket linkage picks one order line per product: `link_blend_ticket_to_order` still takes `ORDER BY sort_order, id LIMIT 1`; automatic matching or splitting across tiers is not built | ACCEPTED limit (Mason 2026-11-05): the linkage is not used for money; the invoice side asks staff to pick (PRs #982, #995, #1020) |
| KI-60 | A permitted staff member can mint a temporary link to a private photo | Mason, option A, 2026-10-14 |
| KI-61 | A `LOCK TABLE` in a migration does not stop an already-running call of the OLD function body | Mason 2026-09-03; both instances applied with zero activity; future migrations of that shape need a quiet rollout and a concurrency proof |
| KI-62 | Live migration ledger has older entries with no file on `main` | Pre-existing drift, not new |
| KI-63 | Quote-version trust chain has live pins in two files (`quote-versions-rpc-owned.sql`, `quoteVersionWriteBoundary.test.ts`); migration `20260826220000` keeps its apply-time pin copy | Intentional friction; a live-pin change must update both live files, while the applied migration stays unchanged |
| KI-120 | Any rep can change a customer's payment terms, finance-charge settings, parent customer and default application service | Mason, 2026-11-19 (To-Do decision 18): reps keep access |
| KI-64 | All agents share Mason's admin GitHub identity; the manual merge override is fenced only by command matching | Mason declined a separate non-admin credential twice (2026-09-01) |
| KI-65 | The write-time actor-binding guard is bypassable by design limits | Capped by decision 2026-09-01; real controls are Codex review and post-apply sweeps |
| KI-66 | `review-proof-guard` denies destructive commands that spell out a worktree path | Mason "document, don't fix" 2026-08-20; narrowed 2026-11-03 (P3): only the worktree root, its `.claude`, an unreadable or `..` path, or a path-less wiper aimed at one still deny |
| KI-67 | `sync-agent-workflows --write` overwrites an unusable manifest; the `.agents/` drift sweep reads disk, not the git index | Mason 2026-09-03 |
| KI-68 | `adjust_inventory` accepts a retry key with control characters; a suspended second tab can resend a stale batch adjustment | Mason accepted 2026-09-20 / 2026-09-13; no caller can produce it; revisit if duplicate adjustments appear |
| KI-69 | Return-credit behaviours staff will see (late return credits stay in the current season; a funding invoice can't be deleted until the credit is voided) | Mason policy 2026-08-26 |
| KI-70 | Proof-file self-attestation; migration-source provenance closes the quiet path only; shell string-reconstruction bypasses; worktree awareness is a session-start snapshot; `npm --prefix/--workspace` escapes the script-body guard; Edge Functions and ~130 legacy reads exempt from check lint rules | Accepted residuals under the "honest mistakes, not malicious agent" model |
| KI-71 | Renaming/deactivating a profile named in a commission split fails closed; PWA needs two reloads after a deploy; ExcelJS tests slow on a cold cache; JobDetail save test must re-click | Deliberate / expected behaviour |
| KI-79 | A saved quote line forgets whether its acres were typed or filled in from the section's field (`save_quote` stores the acres, not the source; Quote Builder's `acres_source` lives only in the browser). Totals stay correct. After reopening, switching a section's field leaves those lines' acres as they were and shows "This section's saved lines keep their acres. Check them against the new field." Options weighed 2026-10-23: (1) keep as is, no cost; (2) store a typed/field flag on `quote_items`: a migration plus changes to `save_quote` (a money RPC) and every quote-copy path (duplicate, versions, rollover, template), which fall back to today's warning if they drop it; (3) save each line's field link and have the server recompute acres: a large `save_quote` rewrite, highest risk | Mason chose option 1, keep as is (2026-10-23, #1060 follow-up); revisit if reps report wrong acres after switching fields |
| KI-80 | A job line priced from a product's tier price is not re-checked when that tier price is later removed or the customer's tier changes; it is re-checked (`job_chemicals_price_required`, #1060) only when the line is next edited | Mason declined the re-check (2026-10-23, #1060 follow-up): rare case |
| KI-104 | Invoice email: the invoice page's Email button does not recognise a send made before 2026-11-05 under the old clock-based retry key, so it can send an unchanged invoice once more. The bulk Email on the Invoices list also checks the email log (a key that starts with the server-written `invoice:invoice:<id>:` prefix, to the same address, since the invoice last changed), so it skips those. A bulk skip does not see a bill-to correction made without changing the invoice; the invoice page's Email sends it. From then on the shared record key (invoice, its last change, the address and bill-to) stops repeats exactly | Mason, option A, 2026-11-05, narrowed by option A2 (To-Do 9.6): the email service change that would catch every old send was not approved |
| KI-106 | RUP sales register: an active admin can still add a row to `rup_sales_records` directly (the `rup_sales_insert` policy, older than KI-18). Such a row gets only the posted-invoice check; the sale-date, season and license checks run only in `generate_rup_sales_records`, which is the only path the app uses | ACCEPTED (Mason 2026-11-07): the register is low-importance; no extra guard wanted (Sol finding on PR #1579) |

---

## Accepted entries in full

Copied word for word on 2026-12-23. An older status word inside an entry, such as "OPEN", does not re-open it.

### KI-02 — Product cost and margin: server functions audited and fixed live 2026-11-02

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason decision · #980, #1089.

**MED · ACCEPTED · security/money · Mason (2026-10-21: the two residuals below) · fixes live 2026-11-02 (`20261102200000`); `admin_set_application_service_cost` retired live 2026-11-02 (`20261103090000`, ledger `20261102205903`)**
Mason decided cost and margin are admin-only. Screens and report functions were changed (migrations
`20261019010000`, `20261019230000`) and purchase-order cost is locked (`20261021140000`, `20261021141000`,
PR #980). **The column lock is live:** `20261022101000_cost_columns_admin_only` (PR #1089, applied 2026-10-25
22:34 UTC on Mason's in-chat approval, ledger `20261025223447`). Neither signed-in users (`authenticated`, admins
included) nor signed-out visitors (`anon`) can read or write a cost, profit or margin column directly on
`products`, `quotes`, `quote_items`, `quote_versions`, `orders`, `order_items`, `invoices`, `invoice_items`, `jobs`,
`job_chemicals`, `blend_ticket_products` or `commissions` (read live after the apply: 0 of 30 such columns readable
by either role; the server-only `service_role` key is unchanged); admins read cost through `get_admin_cost_fields`.
Two residuals stay accepted by Mason (2026-10-21): commission amount and rate together imply profit, and below-cost
refusals let a rep narrow a cost by trial and error. Includes the older sub-items "reps can recover
application-service cost" and "retire the old `admin_set_application_service_cost` function" (no caller left in
`src/`; dropped by `20261103090000_retire_admin_set_application_service_cost`).
**Function audit done 2026-11-02** (report: `docs/audits/2026-11-02-cost-margin-definer-function-audit.md`): every
signed-in-executable owner-rights (SECURITY DEFINER) function that names cost, reaches it through an inner helper, or
turns a cost-bearing row into JSON was traced live. Migration `20261102200000_cost_definer_leaks_closed` changes the ones
that need it so only admins get cost (real-schema proof
`scripts/smoke/prove-cost-definer-leaks-closed-real-schema.mjs`); **applied live 2026-11-02 18:39 UTC (12:39 PM Central), ledger `20261102183928`; read-only post-apply check and sweep clean**. The standing sweep
`cost-exposure-review` now flags any new or changed function that names cost, and the cost-lock proof records each
ledger-only migration once (CodeRabbit, PR #1089). Decided by Mason 2026-11-02: existing inventory notes stay as they
are; no new note gets a cost.

### KI-26 — Delivery completion-evidence leftovers

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · LOW · Agent (unassigned).

**LOW · OPEN · UI/database/process**
Following `20261022075000` (PR #1024): old app versions are refused until reloaded; offline completions queued
before the change go to review; old completed deliveries have no proof stored; some old proof scripts fail;
abandoned signature files stay stored (deleting them is out of scope); file contents are not inspected. Photo proof
is now tied to who uploaded it (LIVE 2026-11-09, ledger `20261109173810`; see KI-77). Real-phone airplane-mode test PASSED
(Mason 2026-11-06, after the narrowing below): an offline signed completion synced and showed its signature.
The four older signature policies (fixed path `signatures/<id>.png`) are narrowed by
`20261116100000_permission_tightening.sql` (Mason 2026-11-05; APPLIED LIVE 2026-11-06 12:28 AM Central, ledger `20261106062807`): insert, update and delete dropped,
and reading needs the file to be the delivery's recorded signature.

### KI-36 — A table lock does not serialize the OLD body of a replaced function

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason decision.

**MED (rule) · ACCEPTED as guidance (same as KI-61) · database · Mason (2026-09-03)**
See KI-61. The rule is not yet in the migration checklist (`docs/workflows`); it lives only in the archive entry.

### KI-50 — Cloud (web/mobile) sessions cannot push or back up memory

> **Re-checked 2026-12-02:** `scripts/backup-claude-memory.mjs` has no commits since 2026-11-21; status stands.

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason decision.

**MED · ACCEPTED · tooling-guards · Mason (2026-08-04: leave as is)**
A credential proxy rewrites git addresses and the guards refuse (safe failure); deliver from the cloud with GitHub
tools. `scripts/backup-claude-memory.mjs:476` refuses the same way.

### KI-107 — Review-proof guard refuses a delete after `cd` into a worktree when any part of the command has `..` or a variable

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted. Mason closed the fix, PR #1536, on 2026-11-05: each narrower rule let the same kind of unsafe delete through. Run a delete as its own command.

**LOW · ACCEPTED (rule read on `main` 2026-11-08) · tooling-guards · source: [branch salvage](../audits/2026-11-08-abandoned-branch-salvage.md)**
`review-proof-guard.mjs` refuses `cd <worktree> && <delete or move>` when any later part of the command climbs out
(for example a harmless `ls ../wt-b`), and cannot see `S=<path>; rm -rf "$S"` as a literal path. Closed PR #1536
(branch `claude/review-proof-guard-worktree-path-7639d0`, tip `b8ae8bf6e0`, two Luna rounds) judges each delete on
its own and reads such variables: of 19 real refusals on 2026-11-05, 6 pass and 13 stay refused. Mason closed it
on 2026-11-05 because that narrowing kept leaking the same class of hole; the branch is kept for its pinned test
cases only. Workaround: run a delete or cleanup as its own command, not in one that `cd`s into a worktree.

### KI-120 — Any rep can change a customer's payment terms and finance-charge settings

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason decision.

**ACCEPTED (Mason, 2026-11-19, To-Do decision 18: reps keep access; no code) · security/money · found 2026-11-10 ([2026-11-10 sweeps](sweeps/bug-sweeps-2026-11-10.md) sweep 3 #4, sweep 2 Q1)**
The 2026-11-01 lock made price tier and credit limit admin-only; payment terms, finance-charge on/off, rate and grace
days are not covered, so a rep can move a customer to Net 90 or turn off late fees (also parent customer and default
application service). Mason chose to keep it this way (To-Do decision 18); no fix is planned. Reopen only if he
changes that decision.

### KI-176 — Cancelling part of a large booking's jobs rebuilds its stock holds once per job

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · LOW · Taha (to 2026-12-15) · #2047.

**LOW · ACCEPTED · jobs/bookings · found 2026-11-21 (Sol round 5, #2047) · Taha (bookings, after 2026-12-15)**
The booking hold trigger runs once per cancelled job, so cancelling part of a booking rebuilds the remaining jobs' holds
every time. Today's screens do the same. It only matters with roughly 150+ open stocked jobs on one booking (measured
200 rebuilds = 11.3 s); live has 4 jobs and none on a booking (2026-11-19). Mason accepted it for #2047 (2026-11-21).
Fix: make the trigger rebuild once per statement (booking/inventory core).

### KI-177 — Changing a completed job's date can change which quote prices its invoice

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason (field-app billing) · #2047.

**MED · ACCEPTED · jobs/billing · found 2026-11-21 (Sol round 5, #2047) · Mason (field-app billing)**
Admins and reps can change a completed, not-yet-invoiced job's `job_date`. Split-invoice pricing picks the quote by that
date, so moving a June 10 job to June 13 can let a June 12 quote price it. Today's Mass Edit allows the same. Mason kept
today's rule (2026-11-21). Fix belongs with the field-application invoice rules: lock the date once a job is completed,
or price by the application record's date.

### KI-179 — Two cancels on one booking at the same moment can make one fail

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · LOW · Taha (to 2026-12-15) · #2047.

**LOW · ACCEPTED · jobs/bookings · found 2026-11-21 (Sol round 6, #2047) · Taha (bookings, after 2026-12-15)**
The booking hold trigger upgrades a cancelled job's row lock while it rebuilds the booking's other jobs. If two people
cancel different jobs on the same booking at the same instant, PostgreSQL stops one: it saves nothing and shows an
error, and a retry works. Today's screens behave the same way. Mason accepted it (2026-11-21). Fix: lock the booking
before the job rows in the hold trigger's callers, or rebuild once per statement (booking/inventory core).

### KI-180 — Reassigning a job to an admin or rep leaves the old applicator dispatched

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason (field-app billing) · #2047.

**MED · ACCEPTED · jobs/dispatch · found 2026-11-21 (Sol round 8, #2047) · unassigned (dispatch)**
Admins and sales reps can be a job's applicator (they sometimes apply, Mason 2026-11-21). The dispatch-sync trigger
only replaces dispatch rows when the new person has the applicator role, so moving an open job from applicator A to an
admin or rep leaves A's dispatch open, and A can still see and finish the job. Today's screens do the same. Fix: close
the previous applicator's open dispatch rows on any applicator change (dispatch-sync trigger).

### KI-181 — An invoice saved in the same second as a bulk job edit can let both go through

> **Re-checked 2026-11-21 on staging `3a9694685`:** Accepted · MED · Mason (field-app billing) · #2047.

**MED · ACCEPTED · jobs/invoices · found 2026-11-21 (Sol round 9, #2047) · Mason (field-app billing)**
`edit_jobs` skips billed jobs, but the generic invoice save can link an invoice to a job's blend ticket without taking
the job's lock. If it commits between the billed check and the job change, a completed job can be reassigned or
deleted just after it was billed. Needs two people on the same job in the same second. Mason accepted it (2026-11-21).
Fix: have the invoice save lock the linked job (invoice code, Taha's area).

---

## Accepted limits recorded as separate notes

Copied word for word on 2026-12-23 from `known-issues.d`.

#### 2026-11-22 — Sol carry-forward's merge check reads the checkout's own Git settings

**Severity:** LOW. **Area:** agent gates (`scripts/write-codex-push-proof.mjs`). **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #2226 (Taha's review, LOW 1), #2298.

When a branch merges main, the carry-forward step rebuilds that merge to confirm nothing else
changed. A merge driver or filter set in this checkout's own `.git/config` or `.git/info/attributes`
runs during that rebuild and can rewrite a file both sides changed. Any agent session with shell
access to the checkout can set one, and no hook blocks that. Global and system Git settings are
already ignored. The same gap covers the carry-forward's clean-checkout check, which also runs
the checkout's local filters (#2298).

**Decision (Mason, 2026-11-22):** accepted as a known gap. Three Sol rounds on a fix each found a
new HIGH in the fix itself, so the fix was dropped rather than patched further.

*(Was `known-issues.d/2026-11-22-carry-merge-local-git-config.md`.)*

#### 2026-11-23 — Taha lane merge block reads migration SQL by text pattern, so it is best-effort

**Severity:** LOW. **Area:** agent gates (`.claude/hooks/taha-lane-lib.mjs`). **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #2382.

The Taha lane block (until 2026-12-15) reads each changed SQL file and refuses an agent merge that
touches quotes, bookings, holds, chemical billing or booking stock. It matches SQL text with patterns,
not a real SQL parser, so unusual but valid SQL can still slip past it, and some harmless SQL is
refused (costing one override code). Sol's advisory review at `6caed60b3` listed 3 HIGH, 15 MED and
9 LOW cases of both kinds. The block still catches the ordinary forms, including the two real
misses that prompted it (#2331, #2338). Taha's own review and the other merge gates are unchanged.

**Decision (Mason, 2026-11-23):** land as best-effort and log the gaps. Each patch round found new
cases because the method is text matching; the lane is temporary.

Taha's re-check at `6caed60b3` (issuecomment-7123041210): MED 1 (`_`-prefixed impls and wrappers of
his functions) is fixed. LOW 2 (three booking-stock write forms no staging migration uses yet:
a PL/pgSQL `quantity_prebooked = x` assignment, a SET with a `where` subquery before the column, and
`RENAME COLUMN … TO quantity_prebooked`) is one more case under this accepted best-effort decision.

*(Was `known-issues.d/2026-11-23-taha-lane-sql-scanner-gaps.md`.)*

#### 2026-11-24 — A bounced check whose prepay was partly refunded must be recorded by hand

**Severity:** MED. **Area:** billing / prepay (M9 returned checks). **Status:** ACCEPTED.
**Owner:** Taha. **Tracked:** #2416.

If part of a check's prepay was refunded to the customer outside CRX ("Refund paid outside CRX") and the
bank later returns (bounces) that check, CRX refuses to record the bounce (`CHECK_PREPAY_REFUNDED`) and
says to record it by hand. Until then the invoices the check paid stay marked paid, and the check stays
in Month-End's payments received. It only happens when money is refunded before the check has cleared.

**Decision (Taha, 2026-11-24):** accepted for the trial (Sol advisory review at `693746e3a`, HIGH 5).
The refusal is deliberate in the M9 design (a refund would have to be reversed too). Revisit if it
happens in practice.

*(Was `known-issues.d/2026-11-24-m9-bounce-after-refund.md`.)*

#### 2026-11-25 — Applicator price hide, step 1 (crew views): deferred review items

**Severity:** MED / LOW. **Area:** applicator price hide (crew read path, migration `20270308040000_applicator_crew_read_path.sql`). **Status:** ACCEPTED 2026-12-02 (re-checked in #2861: no cheap check can compare the crew views to their tables, the function-settings check belongs in the next migration touching those five functions, and the LOW proof gaps matter only if the step-1 proof script is reused, which CI does not). Reopen when a migration next changes the row rules of jobs, job_chemicals, job_field_shares or field_billing_defaults, or the five functions.
**Owner:** whoever builds step 3 (lockdown). **Tracked:** #2602 (merged into staging); contract `docs/plans/2026-11-25-applicator-crew-read-path-CONTRACT.md`, gate settlement sections.

Step 1 added four crew views (`jobs_crew`, `job_chemicals_crew`, `job_field_shares_crew`, `field_billing_defaults_crew`) that copy today's row rules and leave out prices, memo and split values. Sol rounds 1–4 were clean; these items were deferred, not fixed:

Re-checked 2026-12-01 against current staging. Fixed or moot since this was logged, so removed: the contract wording on `jobs_quote_section_id_fkey` (contract line 78 now says DEFERRABLE INITIALLY DEFERRED); the own-upload attachment delete case (now in `scripts/smoke/prove-applicator-crew-lockdown-real-schema.mjs`); the step-1 rollback script concern (step 2 is on staging, so the live undo is `scripts/smoke/applicator-crew-lockdown-reverse.sql`, which only restores the exact policies the lockdown wrote). Still open:

- **MED, by design: the views copy the row rules once.** A later migration that tightens who may read `jobs` (or the other three tables) must make the same change to the matching view, or crew keeps the old access through the view. The lockdown migration fingerprints the four views, so it refuses if they drift before it runs, but nothing checks them afterwards.
- **MED: no check pins the five functions' execution settings** (security mode, search_path) that read the crew views, and the lockdown migration says it changes no function. Only matters for a later migration that changes just those. A new check would need a new migration; not worth one on its own, so add it to the next migration that touches those functions.
- **LOW (proof gaps in `scripts/smoke/prove-applicator-crew-read-path-real-schema.mjs`, step 1's proof; fix only if that proof is reused):**
  - the billing-default comparison joins through the caller's field access
  - an identical read error before and after counts as unchanged
  - the office board comparison strips the protected values
  - the loader fixture uses a product that does not exist (foreign keys are skipped on purpose; no compared read needs the row)
  - reuse mode trusts the container name (the lockdown proof now checks name, networking and migration state; step 1's does not)

Re-checked again 2026-12-01 (staging b2c25a85c); nothing built, each item stays for the reason given:
- No open PR fixes any of these (searched open PRs touching the crew views or this file).
- Views-vs-base-tables check: no existing check script or CI guard compares the four views to their tables after later migrations, and adding one means a new migration or a new CI check, which is more than a small fix. Stays open.
- Function execution settings check: left for the next migration that touches those five functions (no migration just for it).
- The LOW proof gaps: `prove-applicator-crew-read-path-real-schema.mjs` is not run by any CI or check; it is only imported by the lockdown proof (itself manual). Not reused as a gate, so they stay unfixed.

*(Was `known-issues.d/2026-11-25-applicator-crew-read-deferred.md`.)*

#### 2026-11-26 — Parent EPA correction: open-work check has named gaps

**Severity:** LOW (no amount or stock changes; an older record can show the corrected EPA number). **Area:** Product
corrections (parent EPA correction refuses open work, #2579). **Status:** ACCEPTED.
**Owner:** Mason (accepted). **Tracked:** #2613 (merged to staging 2026-11-26), contract
`docs/plans/2026-11-25-par1-epa-refuse-open-work-CONTRACT.md` › Residual.

The correction refuses while a size has open jobs, unbilled or unrecorded blend tickets, or draft/unposted invoices.
These cases are not caught, and each can leave an earlier spray showing the corrected number:

- A historically scanned blend ticket with a line still unmatched to a product does not block.
- A completed job counts as billed once any live invoice is linked to it or its blend ticket, even if that invoice
  has no line for the size; a line added afterwards takes the corrected number (Mason, 2026-11-25, "Ship, name the gap").
- An application record made from a ticket after its job was invoiced, and a service-only split draft that later gets
  a chemical line, can take the corrected number (Sol r2–r4, skipped by Mason 2026-11-25 and 2026-11-26).
- Reopening finished work after a correction, and status changes racing the check, are the accepted race from 2026-11-07.
- The refusal shows in the standard short toast, so a long list of records can be hard to read before it closes.

Related but separate: job completion and a linked ticket's Create App Record can each deduct the same spray's stock;
being fixed in its own branch (Mason chose "count once, flag", 2026-11-26).

*(Was `known-issues.d/2026-11-26-par1-epa-open-work-gaps.md`.)*

#### 2026-11-26 — Proof bound to the load: deferred review notes

**Severity:** MED. **Area:** deliveries (Field Mode, Delivery Detail, Mark Delivered; delivery completion in the database). **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #2614 (Sol round 15 comment 7201742912, Taha's review 7202519900), #2671 (Sol comment 7199973688).

"Proof bound to the load" (#2557, #2614, #2671) makes a signature, a signed-ticket photo or a
drop-location photo count only for the products and amounts it was taken for. The reviews left
these notes open on purpose. None lets a wrong completion through; the worst case is an extra
signature or photo, or a confusing screen.

From #2614 (the screens), Sol round 15. Mason: "Skip the minors".
1. MED: if the screen reloads the lines while the customer is mid-stroke on the signature, the
   stroke can be lost or need redoing. Narrow timing window.
2. MED: if the camera is open in Mark Delivered while the lines reload, the photo can be taken
   against the old lines and then refused as stale. Narrow timing window.
3. MED: after an office re-save that recreates the delivery's rows, partial amounts the driver
   typed are restored by row id, so they can fall back to full. The reloaded quantity screen
   shows the amounts before new proof is taken.
4. MED: an office re-save that changes nothing but the row ids is treated as a change, so the
   driver gets one extra signature. Stricter than the database, never a wrong completion.
5. MED: the saved `lines_seen` entries are not type-checked on the screen. No screen writes
   another shape, and the database refuses one.
6. LOW: the proof summary shows amounts without units.
7. LOW: a customer can sign a delivery with nothing on it; Submit then refuses it with the
   nothing-delivered message.

From #2671 (proof required), Sol at 93935f28f.
8. MED: the migration's preflight does not check that #2562 (tiny amounts count as 0,
   `20270309180000`) is applied. It is on staging and sorts first; only rolling #2562 back alone
   would reopen this, and its rollback record says to reverse #2671 first.
9. MED: a line matched as 0 against 0.005 can leave an empty Main Warehouse stock row holding 0
   before the line is recorded as 0. That loop is #2324's and unchanged; no stock moves.
10. LOW: a matching drop-location photo is compared to the load twice. No effect on the result.

*(Was `known-issues.d/2026-11-26-proof-bound-to-load-deferrals.md`.)*

#### 2026-11-27 — Applicator crew lockdown: deferred review notes

**Severity:** MED. **Area:** applicator price hide (crew reads of jobs, job chemicals, field shares and billing splits). **Status:** ACCEPTED 2026-12-02 (#2855 fixed items 3, 5, 6, 7, 9 and 10; item 4 is covered by the database proof; items 1, 2 and 8 are release notes to read at the release that carries #2702 and #2574). Reopen if that release is planned without these notes being read. Earlier status: release notes and one coverage gap only (review notes deferred by the field orchestrator on 2026-11-27). Fixed 2026-12-01 (Mason, "yes to all"): former items 3, 5, 6, 7, 9 and 10 (the numbering below is kept so older references still match; the fixed items are gone). Items 1, 2, 4 and 8 expose no price through the app; item 2 can re-open crew price reads only if someone runs the reverse script by hand the wrong way.

1. MED: the order "frontend first" is written only as a comment in the migration. If the database
   change is applied while an old app bundle is still being served, or a tab is still open from
   before #2574, an applicator's Jobs list comes back empty until the new bundle loads. #2574 has
   been on staging since 2026-11-26; the release must ship #2574's frontend no later than this
   migration.
2. MED: the migration and its reverse script refuse to run outside one transaction, but that
   refusal is one statement. A person running either file by hand in plain `psql` without
   `ON_ERROR_STOP` could see the later policy statements run anyway. The apply workflow always
   uses one transaction with `ON_ERROR_STOP`; never run these files by hand another way.
4. LOW: the browser test checks four screens as one whole-job applicator. Per-location dispatch,
   field-sheet print, the loader worksheet and attachments are covered by the database proof's
   reads, not clicked through in the browser.
8. LOW: a correctly run, approved reverse of the lockdown also re-opens crew price reads; that is
   its purpose, and it requires Mason's yes under the contract's Undo / recovery rule.

*(Was `known-issues.d/2026-11-27-applicator-crew-lockdown-review-notes.md`.)*

#### 2026-11-30 — Order lines re-costed by an edit before A1 keep today's cost of that day

**Severity:** MED. **Area:** Orders, profit and commission. **Status:** ACCEPTED.
**Owner:** Taha (A1). **Tracked:** A1 PR (`20270410100000_order_edit_keeps_booked_cost`).

Decision 6 (22 Nov) said an order edit already kept each line's booked cost. It did not: every save of an order edit re-stamped every line with that day's catalog cost. A1 stops it for new edits. Lines already re-costed by an earlier edit are not repaired (Taha, 30 Nov, Q3: the original cost is not stored anywhere once overwritten), so their profit, the order margin and any pending commission still use the cost of the day of that edit. Rush order pricing (`price_order`, or an edit that prices a rush line still waiting for a price) still takes the cost on the day it is priced, by design (Q2). A line with no dollar cost but a valid cents snapshot keeps the snapshot (Taha, 1 Dec, Q-B); a line with neither takes the cost of the day of the edit.

*(Was `known-issues.d/2026-11-30-a1-recosted-lines-not-repaired.md`.)*

#### 2026-12-01 — Draft price reasons: what decisions 8 + 15 do not cover

**Severity:** LOW. **Area:** Invoices. **Status:** ACCEPTED.
**Owner:** Taha (decisions 8 + 15). **Tracked:** `20270416180000_draft_price_change_needs_reason`.

- Draft price changes made before `20270416180000` were never logged; there is nothing to backfill.
- An order line's price changed on the order (`update_order_items`) has no reason and no log (Taha, 1 Dec, Q5: decision 8 is the draft invoice). The invoice then shows that order price as the booked price.
- A line an admin approved below its booked cost and that is saved back unchanged by a rep (a note edit) is judged again and asks for an admin, as it did before (the draft is rebuilt line by line, and the check cannot tell a saved-back line from a new price below cost).
- The log is readable by admins only; reps and Office see the booked price on the line, not the history.
- Accepted by Taha, 1 Dec (Sol r2 HIGH 3): billing back at the admin-approved order price needs no new approval. An order line an admin approved below cost at $30.00, raised on the draft to $40.00, can be put back to $30.00 by a rep without a new below-cost approval; the price change is still logged.
- Accepted by Taha, 1 Dec (Sol r2 HIGH 7): in the shared below-cost prompt the last request wins (existing behaviour) on the same invoice. An answer for an invoice no longer on screen now shows nothing and never retries that invoice's save (final Sol HIGH 4, fixed).
- Accepted by Taha, 2 Dec (final Sol HIGH 1): raising a draft line's quantity above what it was saved at drops its order line in the save's rebuild (the existing rule), so the line is judged against today's cost, not its kept cost: a rep can be refused a price that covers the kept cost. Lower or equal quantities keep it.
- Accepted by Taha, 2 Dec (final Sol HIGH 3): the stale check covers prices only. An older tab can still put back another field it loaded, such as a quantity (the general lost-update on drafts, which existed before).
- Accepted by Taha, 2 Dec (last final Sol HIGH 1): the "back to the approved order price" exception also covers an old order line whose dollar cost fields are $0 while its cents snapshot is higher, so such a line can be put back to an order price under that snapshot without a new approval. Live was reset on 23 Nov, so no such rows exist there.
- Accepted by Taha, 2 Dec (last final Sol HIGH 5): the line boxes stay editable while a save is in flight (an existing pattern). A below-cost approval then commits the price that was sent (the one the prompt lists), not one typed after it. Follow-up: lock the line inputs while a save is in flight, about 15 min, Mon 7 – Wed 9 Dec.
- Accepted by Taha, 2 Dec (Sol final 4, HIGH 1): the migration's one-transaction guard and its function replacements are separate statements, so a plain autocommit `psql` run without ON_ERROR_STOP can carry on past the guard. Same accepted class as A1, B18 and #2836: the apply path runs the file as one transaction.
- Accepted by Taha, 2 Dec (Sol final 4, HIGH 7): a save's success or generic-error answer that lands after the screen left that invoice visit can still show there (only refusals and the below-cost prompt check the visit). Goes into the Mon 7 – Wed 9 Dec follow-up with the in-flight edit lock.
- Accepted by Taha, 2 Dec (final Sol HIGH 5): the order-product rule (Option A) applies when a draft is edited, not when a new invoice is created through `save_invoice` with an order; a create can still add a line for a product on the order. This existed before; it is a business question for Mason (Thursday's report).
- A product that has an order line on a sale's draft cannot be added as another line on that draft (Option A, decided by Taha 1 Dec; Mason told in the 2 Dec note), so a product's units on a draft are billed on its order line(s) only. A line added before this change stays as saved: its price and quantity are read-only on screen and refused by the server if changed; remove it and change the order line instead.
- An order line edited at the same moment as a draft save can be judged against one order price and logged against the other (Sol r1 MED, accepted: two saves on the same sale in the same instant).
- Pre-existing, found by Sol r1 in the re-emitted save body and not changed here: a field invoice's share allocation multiplies two cents amounts before dividing (overflow only past about $50 million), and the commission last-row remainder can go below zero when tiny profit is split five ways.

*(Was `known-issues.d/2026-12-01-d8-15-draft-price-limits.md`.)*

#### 2026-12-01 — M5 early-pay discount: known limits

**Severity:** LOW (item 4 was a Sol HIGH, reachable only by plain SQL). **Area:** Billing (early-pay discount). **Status:** ACCEPTED (Taha, M5 plan and Sol r3, 2026-12-01).
**Owner:** Taha (M5). **Tracked:** M5 PR (`20270420190000_early_pay_discount_at_payment`); follow-up with M11–M13 (Dec 16–23).

1. **A check returned after the discount's month closed leaves the discount in place.** The give-back never writes a closed month (the discount row is dated in it). The invoice reopens owing the discounted amount; the office charges the discount back with a misc charge if wanted. The follow-up records the give-back in the open month.
2. **A return credit after the offer is set does not shrink it.** The printed offer is what is honoured; the grower keeps the rate on goods returned (e.g. $4.74 on a $237 return).
3. **Before M16 the P&L commission line is on the billed share**, so it includes the discounted part (e.g. 10% of $24.74 = $2.47). No payout runs before M16, which counts only cash and prepay applied.
4. **A credit memo applied in the same transaction as a void keeps the discount** (Sol r3 HIGH, accepted by Taha, 1 Dec). Two timely checks earn it; voiding one and applying a credit memo for the same amount in one transaction leaves the invoice paid in full, so the discount stays (a credit counts toward paid in full). No screen or RPC does both in one transaction; only plain SQL can.
5. **Correcting a stored payment date does not re-judge the discount** (Sol r3 MED). Moving a check's date past the discount date changes no invoice amount, so the rule does not run and a discount already taken stays. Follow-up with M11–M13 (Dec 16–23): re-judge on payment-row changes.
6. **Final Sol (8 Dec) MEDs left for the follow-up** (Taha's triage, "log the rest"; none moves money on its own):
   - Record Payment's success card reads the invoice after the save, so a second clerk's change in between can show another discount amount, and an invoice whose offer read failed is left out of the card (the discount is still taken).
   - The PDF and invoice page read the invoice and its early-pay row separately; a payment landing between the two reads can show "Taken" beside the old balance until the next load.
   - The offer math can overflow, and the dialog's preview can round, on invoices in the trillions of dollars; real invoices are far below either.
   - After a closed-month returned check (item 1) the screen still shows "Taken: paid in full" beside the reopened balance.
   - The rollback keeps untaken offers as printed figures; clear them before applying the migration again (the forward preflight refuses while any offer exists).
7. **A payment filled to take a discount whose offer was withdrawn before the save still saves** (final Sol S4, Taha 8 Dec: warn, not block). Record Payment, the invoice's payment form and prepay apply then say "Offer withdrawn; $X still owed" (or why it was not taken); the office collects the rest or sets the offer again.
8. **An offer cleared and restored to the same cents and date by a write outside the setter still counts** (final Sol F5, accepted by Taha 8 Dec). The take checks the offer against the setter's latest audit row, so an import that clears an offer and later puts back the identical values matches it. No app screen or RPC writes the offer outside the setter; the follow-up stamps a version on each setter write.

*(Was `known-issues.d/2026-12-01-m5-early-pay-known-limits.md`.)*

#### 2026-12-01 — Minor map items left over from #2761 Sol round 6

**Severity:** LOW. **Area:** Maps and Field Setup. **Status:** ACCEPTED 2026-12-02 (cosmetic or not seen; #2851 fixed the two weak e2e checks). Reopen if a real field label looks wrong or the late-tile case is seen.
**Owner:** unassigned. **Tracked:** deferred from #2761 Sol round 6 (MED/LOW findings); the hang cases were fixed (map picture fallback edge cases) and the stale acres preview in `2026-11-29-field-setup-part-acres-stale-after-overlap-save.md`.

None of these change saved data or acres.

**Fixed (2026-12-01, on staging once merged):** Field Setup's duplicate field-name warning now clears as you type, so a slow check for the old name cannot show under a new one (blur still re-checks). "Improve this map" also refreshes its position on the keyboard context menu and on focus. A past USDA success no longer hides a later USDA hang after a USDA error. The two weak end-to-end checks in `scripts/local-app/e2e/maps-step1.spec.ts` are now real (USDA tile must load; saved parts measured in the database).

**Still open:**

- A boundary label can sit slightly off a part when the part has a deep notch (`src/components/map/boundaryLabels.ts`). The label is already inside the part; a true pole-of-inaccessibility point needs a new dependency (`polylabel`) or about 40 lines of grid search. Cosmetic; left until a real field looks wrong.
- From #2834 review (MED): a tile event carries no URL, so a late tile from the Mapbox picture just left can still end the new Mapbox picture's 12 s wait if it arrives after the source switched. The USDA wait only accepts USDA-source tiles, so it cannot be cancelled by a Mapbox tile. MapLibre aborts those old requests on `setTiles`; a `shortcut:` comment records the limit. Upgrade if it is ever seen.

*(Was `known-issues.d/2026-12-01-maps-2761-sol-round6-minor-items.md`.)*

#### 2026-12-01 — Office post version (#2832): accepted and open review items

**Severity:** HIGH (2, accepted by Taha) / MED / LOW. **Area:** `20270413140000_office_reads_invoice_post_version.sql` and `scripts/smoke/office-reads-invoice-post-version-reverse.sql`. **Status:** ACCEPTED / OPEN.
**Owner:** Taha. **Tracked:** #2832; decision `docs/manual/decision-log.d/2026-12-01-pr2832-sol-round3-office-post-version.md`.

- **HIGH, accepted by Taha, 1 Dec (Q-A), raised again by the final Sol run and kept accepted by Taha, 2 Dec: the guards assume the apply stops at the first error.** Run with autocommit, or plain `psql -f` without `ON_ERROR_STOP`, psql carries on after a guard refuses and later statements can commit one by one. Both files are applied only as one transaction that stops at the first error (`psql -1 -v ON_ERROR_STOP=1`, the Supabase migration runner), like every other guarded migration.
- **MED, open: the M8 prerequisites are read, not locked.** An M8 rollback committed by another session between the check and the commit is not seen. M8 is not rolled back anywhere.
- **MED, open: the fingerprint strips every carriage return in a body**, including one inside a string literal, so two bodies differing only there match. Neither pinned body has one.
- **MED, open: the M8 check matches text** (`role IN (... 'office' ...)` in the three post paths, `'office'` in the role check); a deliberately odd schema could pass it.
- **HIGH, accepted by Taha, 2 Dec (residual, like M8's accepted race): a one-statement gap between the pre-lock check and the lock.** Another session committing a `search_path`-only change to `invoice_postable_version` or `_invoice_post_version` in the instant between the check and the lock `ALTER` would be overwritten by the lock and pass the check after it. It needs concurrent DDL on these two functions during a hand-timed apply. Removing it needs a lock that changes nothing (for example a `pg_proc` table lock), which hosted Supabase's non-superuser `postgres` role may refuse.
- **MED, open (final Sol run):** the fingerprint text depends on session formatting (for example `quote_all_identifiers = on` renders names differently, so the apply refuses as drift: fails closed); the batch proof sends one invoice and ignores the RPC result.
- **LOW, open:** the fingerprint casts the language OID through `regproc` (harmless: the raw OID is in it too). Proof-depth notes from the final Sol run: the group proof never tries a forged actor id and labels the version map by its first member; the race proof still pauses 8 s; its timeout kills only the Docker client; reuse mode leaves fixtures; the cost check reads the wrapper, not the helper's digest.

*(Was `known-issues.d/2026-12-01-office-post-version-apply-path.md`.)*

#### 2026-12-01 — Undo Filing and Create Invoice on the same blend ticket can deadlock

**Severity:** LOW. **Area:** blend tickets, job stock, field billing. **Status:** ACCEPTED.
**Owner:** Mason. **Tracked:** #2679 (Taha's LOW 2 at `c5f1f8dc4`, kept as an accepted limit).

Undo Filing on a blend ticket (`reverse_application_record`, from
`20270410150000_job_ticket_stock_count_once.sql`) locks the ticket's job row first, then the
ticket row. Create Invoice on a blend ticket (`create_invoice_from_blend_ticket`) locks the
ticket row first, then the job row. If two people press those two buttons on the same ticket at
the same moment, Postgres cancels one of them with "deadlock detected". The same is accepted for
Undo against job delivery completion.

What it affects: one person sees an error and has to press the button again. Nothing is left
half-saved, because each action runs in one database transaction and the cancelled one rolls back
in full. No stock, invoice or money is lost.

Why it stays: Undo takes the job row first on purpose, so it waits behind job completion and job
invoicing on that row (the record-number lock and the "job already invoiced" check depend on that
order). Taking the ticket first would reopen the gap the job lock closes. If the Undo Filing
redesign touches this code again, keep one shared lock order for every path that locks both rows.

*(Was `known-issues.d/2026-12-01-undo-filing-create-invoice-lock-order.md`.)*

#### 2026-12-02 — Order create takes the rep: after a rollback, a retry of a save that included a rep is refused

**Severity:** LOW. **Area:** New Order create (`20270416020000_order_create_takes_rep.sql` and its rollback). **Status:** ACCEPTED.
**Owner:** Taha. **Tracked:** #2836.

A save that named a rep stores that rep in its retry receipt. If `20270416020000` is ever rolled back (with the screen),
a retry of such a save within the 24 h replay window, through the restored functions, is refused as a different
request (`IDEMPOTENCY_INTENT_MISMATCH`). Nothing is created twice: the refusal carries the saved sale's `order_id` and
New Order opens that sale. Raised by Sol on #2836 (rounds 1-4). Accepted by Taha, 2 Dec: the rollback is
emergency-only and the gap closes when the replay window ends.

#### 2026-12-02 — Order create takes the rep: a grant changed between the check and the drop is not caught

**Severity:** LOW. **Area:** `20270416020000_order_create_takes_rep.sql` and its rollback. **Status:** ACCEPTED.
**Owner:** Taha. **Tracked:** #2836.

The apply and the rollback check each function's fingerprint, then drop and recreate it. If an operator changed a
function's grants in the moment between that check and the drop (for example, revoked access to switch it off), the
recreated function would get the reviewed grants back. Raised by Sol on #2836 (round 5). Accepted by Taha, 2 Dec, as a
residual, the same as B18's accepted check-to-lock gap: applies run in a controlled window with no concurrent grant
changes.

#### 2026-12-02 — Order create takes the rep: a plain autocommit psql run can apply part of the file

**Severity:** LOW. **Area:** `20270416020000_order_create_takes_rep.sql` and its rollback. **Status:** ACCEPTED (Q-A).
**Owner:** Taha. **Tracked:** #2836.

Both files refuse autocommit in their first check, but `psql` without `ON_ERROR_STOP` keeps going after that refusal,
so a hand run in autocommit could drop and recreate some functions and not others. Run only as one transaction with
`psql -1 -v ON_ERROR_STOP=1` (or the Supabase migration apply); a plain autocommit psql run is unsupported. Raised by
Sol (#2838 review, 2 Dec). Accepted by Taha, 2 Dec (Q-A).

*(Was `known-issues.d/2026-12-02-order-create-rep-rollback-receipts.md`.)*

#### 2026-12-04 — Customer contact Add retry recovery ends with the form

**Severity:** LOW. **Area:** Customer contacts. **Status:** LEFT BY DESIGN. **Owner:** unassigned. **Tracked:** #2973 and #2994.

Retry recovery after a lost Add reply is promised only while the original Add form remains open. After Cancel, reload or remount, the retry id is gone, so the rep checks the contact list before starting another Add. Fixing this would need the retry id stored across reloads; it was left as designed and is not planned. (The activity-history gaps and the retry wording from the earlier version of this entry are fixed, and so is the lost-reply "make primary" message from the 2026-12-10 addition: the screen now re-reads the contact and treats an already-primary contact as saved.)

*(Was `known-issues.d/2026-12-04-customer-contact-add-retry-followups.md`.)*

#### 2026-12-04 — Opening balances: summary statement wording and backdated as-of reads

**Severity:** LOW. **Area:** Billing / statements. **Status:** ACCEPTED. **Owner:** Taha. **Tracked:** M14, M11.

The summary statement still lists an opening balance as "Invoice INV-…" (the amount is right; the detailed statement says "Opening balance from Chem Man"), until M11 rebuilds statements. One figure per customer: there is no per-invoice history from Chem Man, so its age is the due date entered. A payment dated before the opening balance is allowed, as for any invoice.

A backdated opening balance (as-of date before the day it is entered) is posted on the day it is entered: as-of aging and the detailed statement for a date between the as-of date and the entry day leave it out, while the transaction statement lists it on its as-of date. Any backdated invoice behaves this way; the dialog defaults the as-of date to today, so this only shows when an admin picks an earlier open-month date.

#### 2026-12-08 — Opening balances: smaller gaps left from Mason's #3146 review

**Severity:** LOW. **Area:** Billing / invoices. **Status:** ACCEPTED. **Owner:** Taha. **Tracked:** M14, M11.

- The Invoices page "Posted total" (Chemical Sales list) includes opening balances when the type filter is All.
- The invoice PDF and email have no opening-balance layout yet; they use the misc-charge layout (one "Opening balance" line).
- Opening-balance invoices take the INV- number series, as field and chemical invoices do.
- ~~A customer's own rep can't open the opening invoice or record a payment on it.~~ Fixed by `20270424020000_m14_rep_scope_followup.sql` (Mason, #3146, 8 Dec): the invoice takes the customer's rep on record when the commission split also names them (Taha, 10 Dec, option A); otherwise it has no rep.
- When a customer is reassigned to another rep, its opening invoice keeps the rep it was recorded with (the new rep can't see it), as every invoice keeps its sale's rep (Taha, 10 Dec: "keep recorded rep"). The former rep, while still an active sales rep, or admin or Office collects the payment; there is no manual transfer of a posted opening invoice. The same holds when the rep is later taken off the split: they keep the invoice they were recorded on.
- An opening invoice recorded before `20270424020000_m14_rep_scope_followup.sql` in a month that is closed by the time it is applied keeps no rep (the closed-month lock refuses the change); admin or Office collects it.
- A rep who is on the split but isn't the customer's rep on record gets no opening invoice (they see the statement line but can't open it); admin or Office collects it.
- The radio group name `m9-kind` in `RefundOrReturnParts.tsx` is shared by the M9 and M14 dialogs; harmless while only one is open.
- The opening-balance guards on `invoices`, `invoice_items` and `prepay_credits` also refuse blunt maintenance (bulk backfills, test-data resets) on these rows; such work goes through a reviewed migration.
- The year-end summary PDF has no write-off figure, for any invoice: an opening balance that was written off shows as carried over with nothing paid or owing.
- Prepay history orders an opening credit by when it was entered and dates it by its as-of day. A rep not on the customer's split sees the entry day, and the "by" column names who entered it, as it does for every prepay credit.
- The Financials line for an opening credit shows the amount it was entered with ("now prepay"), even after the credit has been used.

*(Was `known-issues.d/2026-12-04-m14-opening-balance-limits.md`.)*

#### 2026-12-06 — Mixer tablet: two Sol findings Mason skipped, kept as follow-ups

**Severity:** MED. **Area:** Field app mixer tablet (`/mixer`). **Status:** ACCEPTED 2026-12-10 (Mason, "Leave both as is": sales reps keep the same load-correction rights as office and applicators; no office review flag for a missing leftover). **Owner:** Mason. **Tracked:** PR #3169 (skip record `docs/manual/decision-log.d/2026-12-06-pr3169-sol-skip-de4dd9e8748a.md`).

Mason skipped both remaining Sol HIGH findings on #3169 and asked for them to be recorded as follow-ups. Field loading stays switched off until the second one is done.

- **Who may correct a load (mt-a).** Office users (admin, and sales reps with Jobs) and applicators can correct any load until work links to it; after that, admin only. That is the approved contract (`docs/plans/field-application/CONTRACT-batch-stock.md`, Who may act), which `correct_field_load` enforces. Sol wants a sales rep limited to loads they confirmed. If Mason wants that, it is a small database change to `correct_field_load`. The screen adds no rule of its own.
- **A missed leftover before the next tank (mt-d).** If a mixer skips the leftover step, the rig's next tank saves with no carry-in, so the carried chemicals do not show on the new load. The screen cannot see the rig's last load for an applicator. Next: a small database PR that flags the next tank for office review whenever the rig's previous tank has no leftover recorded.

*(Was `known-issues.d/2026-12-06-mixer-tablet-skipped-sol-findings.md`.)*

#### 2026-12-08 — A rollover chain made before B7 can let a second branch send

**Severity:** HIGH (Sol B7 round 3, H2), accepted by Taha 2026-12-08. **Area:** Bookings / stock holds. **Status:** OPEN, legacy data only. **Owner:** Taha. **Tracked:** B7 follow-up.

Before B7 (rollover links are recorded from 3 Dec, `20270323130000`), a booking could be rolled over again after its new booking was deleted. If A was rolled to B, B to C, C was drawn on by a job, B was deleted untouched and A rolled again to D, B7's Send check on D looks only at B (never sent or drawn on) and lets D send, so D and C can hold the same remainder. B7 rolls a booking over once, so new data can't form this shape.

**Check:** a read-only count of links whose source has two successors made between 3 Dec and B7's apply shows whether any exist.

*(Was `known-issues.d/2026-12-08-rollover-legacy-chain-sibling.md`.)*

#### 2026-12-08 — A draft rolled over while the B7 close is rolled back is checked only for need dates if sent before the re-apply

**Severity:** HIGH (Sol round 3 H4; earlier Sol r1 M14, r2 L17), accepted by Taha 2026-12-08. **Area:** Bookings / stock holds. **Status:** OPEN, accepted, rollback only. **Owner:** Taha. **Tracked:** B7 (`20270420170000_rollover_close_prompt`).

The rollback (`scripts/smoke/rollover-close-prompt-reverse.sql`) restores 20270420160000's rollover body, which records no copied Firm quantity. The Send check stays in place, but a booking rolled over and sent inside that window has no copy to compare, so only its need dates are checked. Re-applying B7 backfills the copy for drafts of open sources that were not sent yet.

**Workaround:** a rollback is operator-run and short. If one is needed, re-apply B7 before reps roll over again, or check any booking rolled over and sent in between against its old booking's remaining Firm.

*(Was `known-issues.d/2026-12-08-rollover-rollback-window-copy.md`.)*

#### 2026-12-10 — CMP2-10 label corrections: EPA-history known limits

**Severity:** LOW. **Area:** Product chemistry (EPA lookups after a label form move). **Status:** ACCEPTED (rare; reviewed in the CMP2-10 contract, Astra round 2 and Luna round 1).
**Owner:** Mason (product master). **Tracked:** `docs/plans/2026-12-10-product-CMP2-10-LABEL-CORRECTIONS-CONTRACT.md` (round 2 settlement, "Settled for Luna"); migration `20270423120000_cmp2_label_corrections`.

Each case fails safe: an EPA item the history cannot place shows unticked, or as an add the reviewer sees before saving.

1. **History is matched by today's catalog CAS and name.** If someone later edits the CAS or name of the replaced ingredient record, a later EPA lookup may offer the old form again as an add. Fix later: match against the CAS and name recorded in the move's event.
2. **Duplicate no-CAS namesakes.** When two ingredient records share a name and have no CAS, an active namesake can take precedence over the recorded move.
3. **A later label genuinely listing both the old and the new form** shows both as conflicts; there is no "add as a separate ingredient" path yet.
4. **Every intermediate form counts as replaced.** After A→B→C, an EPA entry for B is treated as the move, not as a new ingredient.
5. **A same-name no-CAS swap after a label move** (normal correction) breaks the chain; EPA may then offer the old form as an add.

*(Was `known-issues.d/2026-12-10-cmp2-label-corrections-epa-history-limits.md`.)*

#### 2026-12-10 — M10 invoice PDF (Chem Man layout): known limits left after the Sol r3 and r4 reviews

**Severity:** MED / LOW (each line). **Area:** Billing / invoice PDF. **Status:** ACCEPTED. **Owner:** Taha. **Tracked:** M10 (taha/m10-invoice-pdf-chem-man).

Every line below changes only the words or the activity log's detail; the totals and the total due always come from the stored invoice totals, and the log prints only when its rows end exactly at the stored balance.

MED (Sol r3; Taha 10 Dec: record, do not fix in M10):

- Returned checks (M9): the allocations stay active and returned prepay applications read as active, so the log prints one undated "Payments" row instead of each check and its return, or a sale-only log once net payments reach zero; with a legacy payment beside a bounced allocated check of the same amount, the bounced check can print as the receipt.
- Payments recorded before allocations existed (legacy `payments` rows) and any ledger read over its row cap collapse to one undated total for that kind.
- A backdated payment (dated before the sale) prints above the sale row's order only by date, and "Paid in full on" shows that earlier date.
- Single and list print use the invoice totals loaded with the page and a fresh ledger read: money posted in between gives a stub asking for the old total due, and the log either prints nothing or reconciles to those old totals. An early-pay discount taken after the totals were read is left out (Sol r4).
- The combined one-page-per-payer file reads each payer's invoice when Print is pressed; an edit saved to a payer between its header read and its lines read can mix the two in that payer's pages.
- The download re-check refuses when a payer disappears or is voided, but a payer that becomes readable after the page loaded is not added.
- A Print started on one invoice still downloads after the user goes Back to another invoice (the print outlives its route).
- Old Print: a company email of about 75 characters pushes the invoice number in the page footer past the right edge.
- The pre-M5 "Discount Earned (if paid early)" line (field applications, or a chemical sale while M5's read is missing) ignores its discount date; chemical sales with M5 print "ended" instead.

LOW (deferred):

- Other payers' pages in a one-page-per-payer file show no Salesperson for Office and reps (`profiles` is admin-only).
- No finance-charge (FIN) row in the activity log until M12.
- Vendor is not printed on the item lines.
- The print dialog's payer list shows bare percentages for a per-line Bill Split, and tells a rep who can open only some payers that the file holds "every payer's invoice".
- The remittance stub cuts a long customer name, account or invoice number to one line with an ellipsis.
- The letterhead prints on the first sheet of each invoice only, not on continuation sheets; each payer's page reads Settings itself, so a Settings change mid-download can mix two letterheads in one file.
- A partial write-off followed by a payment that closes the invoice prints no "Paid in full on" (any write-off suppresses it, gate F1).
- Same-day payments are ordered by description and amount, so the running balance between them can differ from the entry order.
- A credit applied from or to an invoice the reader cannot open prints "Credit memo applied" / "Applied to invoice" without its number.
- Old Print can draw the same footer twice on a short invoice with both tables (same text, same place; shows in text extraction only).
- Pre-existing, unchanged by M10: route ownership checks on Print, cached totals on the list, and Old Print's EPA option.

*(Was `known-issues.d/2026-12-10-m10-invoice-pdf-known-limits.md`.)*

#### 2026-12-21 — Brand vs Generic evidence: accepted limits

**Severity:** LOW. **Area:** Product comparisons. **Status:** OPEN, page off for staff.
**Owner:** CRX engineering. Contract: [current evidence](../plans/2026-12-21-cmp2-current-evidence-CONTRACT.md).

1. Digits for close matches count only once the registry holds EPA's newest label. Most registrations have no label date on file yet, so an admin accepts EPA's label first and then checks the digits. A preview of a manual review does not say that it supports exact matches only.
2. A manually reviewed size keeps its "Manually verified" line and shows neither label-check notice. The manual-review page is not shipped.
3. A distributor's number is separate from its base registration. A cancelled base does not withhold a product sold under the distributor's own number until that number is looked up.
4. If EPA ever sends a wrong future label date, close matches for that number stay off. Prices from exact matches are unaffected.
5. A family-wide saved copy that is invalid for two reasons shows the general reason first, and the review preview lists each choice as it is now, not as it will be after the change (#4167 points 1 and 3).
6. A saved manual choice names its product only inside its history record, with no database link to it (#4167 point 5). Products are retired, not removed, so nothing is lost today.
7. Before turning the page on, time every read on real-sized data and refresh the schema registry after the live apply (#4167 point 7).

*(Was `known-issues.d/2026-12-21-brand-vs-generic-evidence-limits.md`.)*

---

## Closed without a fix, or parked

- These GitHub issues were closed as not planned in the 2026-11-24 triage. The record does not show that Mason chose each one himself, so ask him before treating them as settled: #1950, #1960, #2069, #2071, #2145, #2190, #2191, #2192, #2194. #2145 also has an unanswered question about editing cancelled jobs.
- Parked by Mason: the supplier cost rollout and Early Bird price lists (2026-10-14), picking the exact quoted line for a blend ticket automatically (KI-17), full offline proof of delivery and a grower portal (KI-41).
- Left as is by Mason: drivers and applicators can read all Team Board notes (2026-10-23). Backups are daily without the minute-by-minute rewind add-on (2026-10-30; look again before go-live).
- Answered by Mason, 2026-11-23: tier margins that disagree with prices on a few products are intended (KI-138), rounding on per-ounce job prices is accepted, and freight on purchase orders closed short stays as it is.
- The on-screen dry-ounce preview may differ from the database for extreme numbers. The saved value comes from the database.
- A duplicated browser tab copies its saved rate-review retry record, so the two tabs can drift apart.
- After a lost save reply and a full reload, a delivery completion notice cannot be sent again. The delivery itself is safe.

---

## Where each old KI number went

Code comments and migrations still name these numbers.

| Number | Now tracked in |
|---|---|
| KI-10 | #4470 (part of it; ask Mason for the rest) |
| KI-13 | #4531 |
| KI-16 | #4539 |
| KI-20 | #4543 |
| KI-25 | #4551 |
| KI-30 | #4602 |
| KI-32 | #4609 |
| KI-37 | #4621 |
| KI-40 | #4614 |
| KI-41 | #4614 |
| KI-51 | #4622 |
| KI-52 | #4622 |
| KI-72 | #4542 |
| KI-77 | #4603 |
| KI-96 | #4623 |
| KI-100 | #4581 |
| KI-109 | #4581 |
| KI-110 | #4538 |
| KI-111 | #4591 |
| KI-114 | #4583 |
| KI-115 | #4622 |
| KI-117 | #4522 |
| KI-118 | #4549 |
| KI-122 | #4620 |
| KI-127 | #4544 |
| KI-128 | #4521 |
| KI-131 | #4540 |
| KI-132 | #4545 |
| KI-138 | #3367 |
| KI-140 | #4583 |
| KI-144 | #4571 |
| KI-147 | #2255 |
| KI-152 | #4567 |
| KI-153 | #4541 |
| KI-154 | #4531 |
| KI-155 | #4617 |
| KI-157 | #4522 |
| KI-160 | #4570 |
| KI-163 | #4571 |
| KI-165 | #4572 |
| KI-167 | #4567 |
| KI-168 | #4572 |
| KI-171 | #4594 |
| KI-178 | #4592 |
| KI-183 | #4593 |
| KI-184 | #4531 |
| KI-186 | #2177 |
| KI-192 | #4563 |
| KI-194 | #4556 |
| KI-196 | #4581 |
| KI-197 | #4573 |
| KI-198 | #4523 |
| KI-204 | #4613 |
| KI-205 | #4616 |
| KI-206 | Open; tracked in `docs/plans/field-application/PROGRESS.md` |
| KI-209 | #4556 |
| KI-210 | #4555 |
| KI-211 | #4528 |
| KI-212 | #3992 |

**Not listed here:** 14 more numbers. If a KI number is not on this page, ask Mason.

**Fixed, closed or folded into another entry:** KI-01, KI-04, KI-05, KI-06, KI-11, KI-12, KI-14, KI-15, KI-18, KI-19, KI-27, KI-28, KI-29, KI-31, KI-35, KI-38, KI-39, KI-75, KI-81, KI-82, KI-83, KI-84, KI-85, KI-86, KI-87, KI-88, KI-89, KI-90, KI-91, KI-92, KI-93, KI-94, KI-95, KI-97, KI-98, KI-99, KI-101, KI-102, KI-103, KI-108, KI-112, KI-113, KI-116, KI-119, KI-121, KI-123, KI-124, KI-125, KI-126, KI-129, KI-130, KI-133, KI-134, KI-135, KI-136, KI-137, KI-139, KI-141, KI-142, KI-143, KI-145, KI-146, KI-148, KI-149, KI-150, KI-151, KI-156, KI-158, KI-159, KI-161, KI-162, KI-164, KI-166, KI-170, KI-182, KI-185, KI-187, KI-188, KI-189, KI-190, KI-191, KI-193, KI-195, KI-199, KI-200, KI-201, KI-202, KI-203, KI-207. Read the old text in Git or in the October archive.
