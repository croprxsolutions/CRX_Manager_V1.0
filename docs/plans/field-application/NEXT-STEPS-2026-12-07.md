# Field application: next steps (2026-12-07)

**Current plan.** Reviewed 2026-12-07 by Astra (two passes: NEEDS-WORK 25, then NEEDS-WORK 30, mostly lane-brief detail, all adopted) and Opus (NEEDS-WORK 15); findings checked against `origin/staging` that day. Status at writing: plan finished, no lane started. Shared status lines live in `PROGRESS.md`.

**Target: thin staging test run on 2026-12-20** (Mason: "yes, keep december 20"). If the office close screen is not ready, that step runs as a database call under a real office login (`BUILD-PLAN.md` › thin end-to-end check). 2.5 is not part of that run.

## Mason's decisions (2026-12-07)

- A sales rep **may** change who supplied a product line on any job, including another rep's (no ownership check on line suppliers). Lane A adds none.
- #3188 (tank check flags) goes live only in the same release as #3286 (office flag list + admin Accept) or after it ("Yes, go live together"). Both are in staging; a release cut at or after `56f77d57a` satisfies it.
- Staging field loading goes on only in short, scheduled test windows: tell Taha before each window (Slack heads-up) and turn it off right after ("yes, short windows and tell taha").
- #2620's "never merge" hold is lifted for **staging** ("yes, lift the hold"). Once it passes review it may merge into staging; normal gates apply, no second approval needed.
- The thin staging test run stays on 2026-12-20.
- Every Codex build uses `gpt-6.2-sol` ("use Sol 6.2 on all codex builds"), with an Opus review of each.

## Lanes (at most three at once, `BUILD-PLAN.md` rules)

| Lane | Work | Notes |
|---|---|---|
| A. Job editor save fix | Turn `FIELD_SOURCED_FROM_DB_READY` on (`src/lib/jobSourcedFrom.ts`); send `chemicals_source_aware: true` only when vendor sourcing is on and line sources were read; walk the two lookups on screen. | Holds the `JobDetail.tsx` lease. Sol + Luna + `/security-review` (it decides $0 lines). No migration. **Release:** `20270413210000` must be live and verified before this reaches `main`, or every live job save fails. |
| B. #2620 phone screens | Rebase on staging (it conflicts), re-prove, READY. No map needed. | Phone files only. Hold lifted for staging (above). |
| C. 2.5 written contract | New CONTRACT file (not `SPEC.md`, which #3265 edits). `field_job_usage`: load contents, carry in/out, measured adjustments, allocation by logged acres; review and close rules. Reconcile with #3242 (KI-185), #3265, "Block adds after mixing", #3188/#3286, #3204 gram/mg, and the 2.2 close rules. Money rules go to Mason. | Docs only. |
| Quick | 2.7 mixer account (needs only 2.1, done) | Mason's yes typed in that lane's chat (login change). Ordered after 2.5 by the database brief; see Other. |
| After A | Office review/close screen (2.2 functions exist, no screen calls them); then billing and rig controls (lock "CRX bills the customer" ON, since today it is only disabled until the flag); season reports with their limits labelled. | Same `JobDetail.tsx` lease, so after A. |

### Lane A pass criteria (go into its brief and plan-contract; plan-contract comes before code)

- One job with CRX, Customer and another vendor survives create → reopen → unrelated edit → save → reopen, as admin and as sales rep. Only the Customer line draws no CRX stock and gets $0.
- Retry with a lost response and the switch flipped: still one job, on its original path. Stale second editor: refused, and the winner's changes kept. Switch off: an ordinary job saves, and an existing batch job reopens.
- "Sources read": a new job sends `source_vendor_id` from the form on every line (null = CRX). An existing job needs a complete source result. A failed or late lookup blocks the save with a reload message, never a fallback to CRX.
- A supplier change after mixing: write down the expected before/after (load copy, stock movements, linked work untouched). Customer back to a chargeable source restores a price.
- Test a quote-converted job, then switch a line to Customer. Also: the switch flipping mid-edit, an archived vendor kept on a line, a no-change save, an edit on a job with a confirmed load and a work entry, two users editing. Document the booking refusals. `edit_jobs` bulk edit keeps the stock path.

### Lane C contract must include

- The numeric test (228 acres → 57 planned, 58 mixed, 58 billed), a shared load with carry-out, a correction with a reason, a unit conversion.
- The close decision table.
- Who may read dollars, settle, and approve waste (actor and reason recorded; a resend does not double-count).
- Which quantity #3242 governs versus the field engine. It does not release #3242's hold.

## Who builds and who reviews

Every Codex build uses `gpt-6.2-sol` (`scripts/codex-build.mjs --model gpt-6.2-sol`, effort xhigh), not Luna. A supervising Claude lane runs each Codex build and owns its plan-contract, PR, claim and READY. Sol is both builder and final gate on Codex builds, so the Opus review is the independent check: never skip it.

| Work | Builder | Reviewer |
|---|---|---|
| B. #2620 phone screens | Codex Sol 6.2 | Opus |
| Season reports screens | Codex Sol 6.2 | Opus |
| Office close screen (2.2 functions) | Codex Sol 6.2 | Opus, then Sol gate |
| Billing/rig controls (flags on, box locked on) | Codex Sol 6.2 | Opus, then Sol gate |
| A. Job editor save fix | Opus | Luna rounds, Sol gate, `/security-review` |
| C. 2.5 contract | Opus | Astra |
| 2.5 database build (later) | Codex Sol 6.2 | Opus (high), then Sol gate |
| Orchestrator | Opus | n/a |

Not Codex: staging switch windows (Taha heads-up), the mixer account (Mason's yes in its chat), `PROGRESS.md` shared lines, Taha comms, the 12-20 test run.

## Staging switch windows

The lane running a window owns it. Before the **first** window, a lane with staging read access reads the switch (the 12-06 OFF reading is unverified) and lists any batch jobs made 12-06. Each window: Slack Taha, switch on, test, switch **off** and read it back (even after a failure), and list any jobs created in the window.

## Milestones

1. Early office close screen = 2.2 functions only (link, pass decisions, remaining acres, close). Not a "settled for billing" screen.
2. After the lane C contract: the 2.5 database build (implement, review, apply, verify), then the full office review screen.

## 12-20 thin run

- Pass = the thin journey in `BUILD-PLAN.md`. Record the build, role, expected vs seen, stock leaving once, and which steps were browser versus SQL. Schedule the remaining browser proof.
- Rehearsal before 12-20: create and print a TEST job, confirm a load, stock leaves once, log acres (phone), close (office screen or SQL as real roles).
- Tablet step: use an existing applicator login; the mix-site account case runs later.

## Release checklist additions

- The 2.1 migration (`20270413210000`) live and verified before lane A's code reaches `main`.
- #3188 with #3286, in a release cut at or after `56f77d57a`.
- Switch-on blockers for `field_batch_stock_enabled` in production: Taha's MED 2 (purchasing plan re-buys loaded product), the booking rule, the Customer vendor in Product Master, the parked unbilled-service fee, and 2.5 + slice 3 + corrections live. Slice 3 also needs FP-2/FP-4 (after 12-15).

## Other

- 2.7 mixer account: the database brief orders it after 2.5; keep that order (Astra and Opus disagreed; the brief wins).
- Map engine: ask its owner (Codex) for a staging date; keep the two-job map print proof.
- Ownership: the database lane records the `JobDetail.tsx` lease at dispatch. Merge Captain is told of Mason's #2620 lift when lane B starts.
- Docs drift (`SPEC.md` "adds", the office brief's vendor wording, `BUILD-PLAN.md` review status): a follow-up after #3265 lands, coordinated with its owner.
