# Finished docs removed — 2026-10-28

Mason asked for a docs cleanup on 2026-10-28: remove finished or no-longer-relevant documents so the
repository's docs stay current. Each file below described work that was already finished, closed,
or replaced, and its own header said so. Nothing current depends on them.

Git still holds every one. To read or restore a file, use the last commit that had it:

```bash
git show 5b0246530:docs/audits/2026-09-02-github-branch-cleanup-audit.md
```

```bash
git checkout 5b0246530 -- docs/audits/2026-09-02-github-branch-cleanup-audit.md
```

Where another document mentioned a removed file, the mention now says "removed 2026-10-28" and
points here. Raw `git status` output quoted inside older audits was left as recorded.

## Branch and worktree cleanup records (all cleanups finished)

| File | Why it went |
|---|---|
| `docs/audits/2026-07-27-branch-worktree-cleanup-restore-ledger.md` | July branch cleanup; executed. Restore tags it names stay on `origin`. |
| `docs/audits/2026-07-29-branch-worktree-cleanup-restore-ledger.md` | Second July cleanup; executed. Restore tags it names stay on `origin`. |
| `docs/audits/2026-08-31-branch-inventory-for-codex-review.md` | Branch inventory feeding the September cleanup; used. |
| `docs/audits/2026-08-31-stash-and-object-store-cleanup-not-worth-doing.md` | Recorded a decision not to act; nothing pending. |
| `docs/audits/2026-09-01-closed-pr-branch-disposition-plan.md` | September cleanup plan; carried out. |
| `docs/audits/2026-09-01-no-pr-branch-disposition-plan.md` | September cleanup plan; carried out. |
| `docs/audits/2026-09-01-no-pr-branch-restore-ledger.md` | September deletions; executed with Mason's approval. Restore tags stay on `origin`. |
| `docs/audits/2026-09-02-github-branch-cleanup-audit.md` | September GitHub branch audit; its follow-ups were filed in `KNOWN_ISSUES.md` and `DECISION_LOG.md`. |
| `docs/audits/2026-09-03-landed-and-retired-branch-restore-ledger.md` | Five branch deletions; executed. Restore tags stay on `origin`. |
| `docs/audits/2026-09-03-merged-pr-leftover-restore-ledger.md` | Six branch deletions; executed. Restore tags stay on `origin`. |
| `docs/audits/2026-10-13-github-branch-cleanup-audit.md` | October branch audit; deletions done. |
| `docs/audits/2026-10-14-github-branch-cleanup-outcome.md` | Outcome of that October cleanup. |

## Replaced or abandoned work

| File | Why it went |
|---|---|
| `docs/audits/2026-08-24-claude-to-codex-pr432-ci-handoff.md` | PR #432 closed unmerged; header said "superseded". |
| `docs/audits/2026-08-24-codex-to-claude-dynamic-hardlink-bypass-handoff.md` | PR #432 closed unmerged; header said "superseded". |
| `docs/audits/2026-08-24-pr432-park-handoff.md` | PR #432 closed unmerged; header said "superseded". |
| `docs/audits/2026-08-08-product-pricing-full-audit-and-strategy.md` | PR #350 closed unmerged; header said "superseded". The below-cost work shipped another way. |
| `docs/audits/gauntlet/2026-07-25-section-10-blend-ticket-ocr-refresh.md` | Replaced by the 2026-07-28 Section 10 report. |
| `docs/audits/gauntlet/2026-07-25-section-12-edge-functions-refresh.md` | Replaced by the 2026-07-28 Section 12 report. |
| `docs/plans/2026-08-18-product-data-model-plan.md` | Replaced as the working plan by `2026-08-19-product-data-model-BUILD-PLAN.md`. |

## Finished handoffs and closeouts

| File | Why it went |
|---|---|
| `docs/audits/2026-06-18-as-applied-overnight-handoff.md` | June overnight build report; the as-applied work shipped. |
| `docs/audits/2026-07-18-claude-to-codex-phase1b-golive-execution.md` | Phase 1b go-live; header said "execution complete". |
| `docs/audits/2026-07-22-codex-to-claude-supplier-pricing-phase3-handoff.md` | Supplier pricing Phase 3; closed (PRs #246, #282). |
| `docs/audits/2026-07-22-supplier-cost-basis-phase2-wells-canary-closeout.md` | Phase 2 canary closeout; done. |
| `docs/audits/2026-07-25-codex-to-claude-phase3-stage-b-handoff.md` | Phase 3 Stage B; landed. |
| `docs/audits/2026-07-26-supplier-pricing-phase3c-owner-review-summary.md` | Phase 3C review; PR #246 merged. |
| `docs/audits/2026-07-30-ap-period-close-boundary-hardening-closeout.md` | Bills period-close work; header said "COMPLETE". |
| `docs/audits/2026-07-30-vendor-bill-period-close-lock-closeout.md` | Vendor-bill period lock; closed out. |
| `docs/audits/2026-08-12-codex-to-claude-returns-credit-rollout-handoff.md` | Returns/credit rollout; all four findings fixed live (Section 8 report). |
| `docs/audits/2026-09-03-claude-review-of-pr-comment-audit.md` | September PR-comment audit review; finished. |
| `docs/audits/2026-09-03-codex-to-claude-pr-comment-audit-handoff.md` | Handoff for that review; finished. |
| `docs/audits/per-line-split-billing-CODEX-REVIEW-RUNBOOK-2026-07-20.md` | Per-line split billing shipped in PR #164; header said "historical". |
| `docs/handoffs/2026-07-18-gauntlet-2-6-leftover.md` | Header said "completed/superseded". |
| `docs/handoffs/2026-08-12-live-sql-guard-maintenance-build-to-review.md` | Header said "superseded; nothing below is actionable". |
| `docs/handoffs/2026-09-12-pr-comment-session-closeout.md` | September session closeout; finished. |
| `docs/reports/2026-09-11-guard-denial-baseline.md` | One-time baseline; header said "frozen", no re-measure planned. |

## Old idea and design docs Mason chose to drop (2026-10-28)

Mason went through the unbuilt idea and design documents one by one in chat and chose to remove
these. The October goals doc (`docs/plans/2026-10-13-direction-and-goals.md`) and the to-do list
(`docs/manual/TO_DO_LIST.md`) are the current plan.

| File | Why it went |
|---|---|
| `docs/plans/2026-06-14-portal-roadmap-build-vs-reuse-audit.md` | June build-or-reuse audit for the grower portal; its database facts were stale. The portal brainstorm itself is kept. |
| `docs/audits/2026-06-19-future-projects-idea-mining/` (16 files) | June study of six open-source farm and business apps; replaced as a plan by the goals doc. |
| `docs/research/2026-06-19-future-projects-open-source-comparison.md` | Companion to that study. |
| `docs/research/2026-06-10-world-class-deep-dive-report.md` | June product scoring; describes the app as it was then. |
| `docs/research/2026-06-10-world-class-product-deep-dive-prompt.md` | The prompt that produced that report. |
| `docs/audits/split-billing-B-perdelivery-design-2026-07-10.md` | Unbuilt July split-billing design; split billing is now built from the goals doc. |
| `docs/audits/nightly-debug/DESIGN-split-invoices-multifield-by-acres.md` | Unbuilt June split-billing design; same reason. |

## Part 2: archive, roadmap and other folders (2026-10-28)

These sat outside the documentation-only folders, so they went in a second, fully reviewed change.

| File | Why it went |
|---|---|
| `docs/archive/` (27 files, listed below) | Records already archived by earlier cleanups. The eight archive files a migration, agent instruction or the migration ledger names are kept; `docs/archive/README.md` lists them. |
| `docs/ROADMAP.md` | March–July backlog; its own header said the goals doc and to-do list replaced it. Mason chose to remove it. |
| `docs/roadmap/offline-work-stage1b-receipt-design-2026-07-13.md` | Design for offline delivery receipts; shipped 2026-07-15. |
| `docs/roadmap/epa-label-lookup-plan-2026-07-10.md` | EPA label lookup plan; shipped. |
| `docs/roadmap/shelved-earmark-engine/*.sql` (5 files, listed below) | June earmark engine drafts. Mason kept the summary README and dropped the drafts, which no longer match the database. |
| `docs/reference/parked-migration-scan-unknown-diagnosis.md` | Diagnosis resolved by PR #437; header said "history". |
| `docs/walkthroughs/fsa-boundary-research.md` | July field-boundary data research; Mason chose to remove it. |
| `docs/2026-05-11-unused-index-report.txt` | Raw May database index dump; nothing referred to it. |

Kept on purpose in part 2: the July work-loop records in `docs/loops/` (their mission documents
are named by agent tools and scripts), `docs/plans/2026-09-11-open-pr-backlog-plan.md` (named by
an agent model-tuning reference), and the August draw-down handoff (named by the migration ledger).

### Exact files removed in part 2 from `docs/archive/` and the earmark folder

- `docs/roadmap/shelved-earmark-engine/06b-booking-prepay-apply.sql`
- `docs/roadmap/shelved-earmark-engine/06bB-auto-apply-on-post.sql`
- `docs/roadmap/shelved-earmark-engine/20260613240000_booking_prepay_earmark_and_apply.sql`
- `docs/roadmap/shelved-earmark-engine/20260613250000_auto_apply_booking_prepay_on_post.sql`
- `docs/roadmap/shelved-earmark-engine/20260613280000_aggregate_prepay_reserve_earmarked.sql`
- `docs/archive/2026-Q1-brainstorms/2026-03-01-gap-remediation-handoff.md`
- `docs/archive/2026-Q1-brainstorms/2026-03-01-superpower-brainstorm-inventory-delivery-blendtickets.md`
- `docs/archive/2026-Q1-brainstorms/2026-03-01-team-board-brainstorm.md`
- `docs/archive/2026-Q1-brainstorms/README.md`
- `docs/archive/2026-autumn-cleanup/README.md`
- `docs/archive/2026-autumn-cleanup/audits/2026-08-25-codex-to-claude-pr361-cogs-review-handoff.md`
- `docs/archive/2026-autumn-cleanup/handoffs/2026-07-22-supplier-pricing-PHASE3-GOAL.md`
- `docs/archive/2026-autumn-cleanup/loops/supplier-pricing-phase3c-review-packet-ledger-2026-07-26.md`
- `docs/archive/2026-autumn-cleanup/loops/supplier-pricing-phase3c-review-packet-loop-2026-07-26.md`
- `docs/archive/2026-autumn-cleanup/reports/cleanup-sprint-progress.md`
- `docs/archive/2026-spring/2026-05-07-final-wave-review-prompt.md`
- `docs/archive/2026-spring/README.md`
- `docs/archive/2026-spring/SESSION_FINAL_WAVE_3.md`
- `docs/archive/2026-summer-closeout/README.md`
- `docs/archive/2026-summer-closeout/loops/structure-fix-ledger.md`
- `docs/archive/2026-summer/GAP-ANALYSIS.md`
- `docs/archive/2026-summer/README.md`
- `docs/archive/2026-summer/chemman-field-application-research.md`
- `docs/archive/2026-summer/walkthrough-extracted/Field_Mapping/analysis.md`
- `docs/archive/2026-summer/walkthrough-extracted/Field_Mapping/transcript.txt`
- `docs/archive/2026-summer/walkthrough-extracted/Job_Application_Scheduling_Layout/analysis.md`
- `docs/archive/2026-summer/walkthrough-extracted/Job_Application_Scheduling_Layout/transcript.txt`
- `docs/archive/2026-summer/walkthrough-extracted/Job_Printing_for_sprayer_applicator/analysis.md`
- `docs/archive/2026-summer/walkthrough-extracted/Job_Printing_for_sprayer_applicator/transcript.txt`
- `docs/archive/2026-summer/walkthrough-extracted/Mixer_Loader_Sheet_setup/analysis.md`
- `docs/archive/2026-summer/walkthrough-extracted/Mixer_Loader_Sheet_setup/transcript.txt`
- `docs/archive/2026-summer/walkthrough-extracted/crx-current-state.md`

---

The two later records below were merged into this file on 2026-12-23, word for word.

## Finished docs removed - 2026-12-02

Mason asked for a docs cleanup on 2026-12-02. Each file below described work that was finished, closed or replaced, and each removal was checked against its referrers. Codex (gpt-6-luna xhigh) reviewed the list on 2026-12-02 and approved these removals (the five gauntlet refreshes after their index links were replaced). Nothing current depends on them.

Git still holds every one. The last commit that had them is `b699e3e6c`. To read or restore a file:

```bash
git show b699e3e6c:<path>
```

```bash
git checkout b699e3e6c -- <path>
```

Where another live document mentioned a removed file, the mention now says "removed 2026-12-02" and points here. Frozen history (changelog, decision log, archive, migration records) was left as recorded.

To-do rows 2.16, 7.7 and 10.10 were removed the same day; their wording and evidence are in [2026-12-02-to-do-completed-items.md](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/audits/2026-12-02-to-do-completed-items.md) (removed 2026-12-23).

### Files removed

| File | What it was | Why it was finished | Evidence |
|---|---|---|---|
| `docs/research/2026-11-23-guard-friction-proposal.md` | Proposal to cut guard friction. | Its header says it was superseded by PR #2396 (2026-11-23); what was built differs from the proposal. | Header line 3; `git grep` of the file name found no other referrer. |
| `docs/audits/foundation-audit-prompt.md` | Reusable prompt for a whole-foundation audit. | No skill, command, script or doc used it. | `git grep` of the file name found no referrer. Codex review 2026-12-02: approved. |
| `docs/audits/graph-workflow-analysis-prompt.md` | Reusable prompt for the graph workflow analysis. | Its output, `docs/audits/2026-07-15-graph-workflow-analysis.md`, exists; nothing else used the prompt. | `git grep` found only the file quoting itself. Codex review 2026-12-02: approved. |
| `docs/manual/known-issues.d/2026-11-24-price-sheet-export-ignores-search.md` | Known-issue fragment: the price sheet export ignored the search box. | Fixed by PR #2565 (`7acd4a266`), which is in `main`. | `git grep` found no referrer. Codex review 2026-12-02: approved. |
| `docs/manual/2026-10-28-document-number-review.md` | One-off review of document numbering (24 lines). | The document-number work it fed is recorded in the To-Do evidence and is live. | `git grep` found no referrer. Codex review 2026-12-02: approved. |
| `docs/audits/gauntlet/2026-07-28-section-10-blend-tickets-refresh.md` | Gauntlet Section 10 refresh (blend tickets). | Verdict CLEAN, 0 BLOCKER / 0 HIGH / 0 MED / 0 LOW; no follow-ups. | Only referrer was `docs/audits/gauntlet/live-foundation-gauntlet-index.md`, whose row keeps the verdict and now points here. |
| `docs/audits/gauntlet/2026-07-28-section-11-pdfs-compliance-refresh.md` | Gauntlet Section 11 refresh (PDFs and compliance documents). | Verdict CLEAN; the earlier WPS output-test MED was resolved; no follow-ups. | Only referrer was the gauntlet index (row kept, link replaced). |
| `docs/audits/gauntlet/2026-07-28-section-12-edge-functions-refresh.md` | Gauntlet Section 12 refresh (Edge Functions). | The Google Vision timeout MED is fixed and deployed live (PR #268; `process-document` v21 read back 2026-07-29). The index row keeps that later live-deployment note and the one open follow-up (a signed-in upload/OCR smoke test). | Only referrer was the gauntlet index (row kept, link replaced). |
| `docs/audits/gauntlet/2026-07-28-section-13-frontend-wiring-refresh.md` | Gauntlet Section 13 refresh (frontend wiring). | Verdict CLEAN, 0/0/0/0. | Only referrer was the gauntlet index (row kept, link replaced). |
| `docs/audits/gauntlet/2026-08-12-section-08-returns-credit-memos-refresh.md` | Gauntlet Section 8 refresh (returns and credit memos, 17.8 KB). | All four findings remediated: migration `20260812130145_bind_return_receipts_to_intent_and_restore_overdue` (ledger `20260812212323`) and `20260813070000_pin_return_idempotency_helper_contract` (ledger `20260813011751`) applied live; the docs fix is in the repo. All landed in PR #388, merged 2026-08-13. | Only referrer was the gauntlet index, whose row keeps the findings summary and remediation record (row kept, link replaced). |

### Restore commands

- `git show b699e3e6c:docs/research/2026-11-23-guard-friction-proposal.md`
- `git show b699e3e6c:docs/audits/foundation-audit-prompt.md`
- `git show b699e3e6c:docs/audits/graph-workflow-analysis-prompt.md`
- `git show b699e3e6c:docs/manual/known-issues.d/2026-11-24-price-sheet-export-ignores-search.md`
- `git show b699e3e6c:docs/manual/2026-10-28-document-number-review.md`
- `git show b699e3e6c:docs/audits/gauntlet/2026-07-28-section-10-blend-tickets-refresh.md`
- `git show b699e3e6c:docs/audits/gauntlet/2026-07-28-section-11-pdfs-compliance-refresh.md`
- `git show b699e3e6c:docs/audits/gauntlet/2026-07-28-section-12-edge-functions-refresh.md`
- `git show b699e3e6c:docs/audits/gauntlet/2026-07-28-section-13-frontend-wiring-refresh.md`
- `git show b699e3e6c:docs/audits/gauntlet/2026-08-12-section-08-returns-credit-memos-refresh.md`

### Kept on purpose (reviewed and not removed)

- `docs/operations/2026-11-24-container-unit-fill.md`: unique record of a direct live data operation, its approval, affected rows and undo path.
- `docs/manual/sweeps/bug-sweeps-2026-11-10.md`: still cited by the known-issues list, decision log, to-do list and issue archive.
- `docs/plans/sprayer-packet-feature-todo.md` (removed 2026-12-23, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/plans/sprayer-packet-feature-todo.md)): was a candidate for removal pending a line-by-line scope comparison and Mason's review.
- `docs/loops/product-master-morning-report.md` (removed 2026-12-23, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/loops/product-master-morning-report.md)): was a completion requirement of `docs/plans/2026-10-29-product-master-START-HERE.md`.
- To-do row 1.13 and KI-190: partly live; PR #2764 (migration `20270319120000`) is staging only.
- Kept in October because frozen history cites them (the [2026-12-23 record](2026-12-23-removed-finished-docs.md) lists the ones removed since): `docs/audits/sell-side-excellence-audit-prompt.md` (archive), `docs/plans/2026-09-11-open-pr-backlog-plan.md` (changelog), `docs/loops/business-workflow-fix-ledger.md` (changelog, archive), `docs/loops/workflow-waves-ledger.md` (archive, ordering-cycle review), `docs/manual/known-issues.d/2026-11-24-2324-tiny-line-beside-real-lines.md` (changelog, migration comment, active contract).

## Retired docs removed - 2026-12-06

Mason asked for a docs cleanup on 2026-12-06. Claude audited the docs, Sol (gpt-6.2-sol high) reviewed the plan, and the file below was retired with a check of every referrer. This follows the same pattern as [2026-12-02-removed-finished-docs.md](#finished-docs-removed---2026-12-02).

Git still holds it. The last commit that had it is `24393dce9eaf41fd02f2da61660a86c3ee41740f`. To read or restore it:

```bash
git show 24393dce9eaf41fd02f2da61660a86c3ee41740f:docs/reference/production-migration-approval-gate.md
```

```bash
git checkout 24393dce9eaf41fd02f2da61660a86c3ee41740f -- docs/reference/production-migration-approval-gate.md
```

### Files removed

| File | What it was | Why it was finished | Evidence |
|---|---|---|---|
| `docs/reference/production-migration-approval-gate.md` | Design record of the production migration approval gate (243 lines). | Its own title said "RETIRED 2026-08-31 ... DO NOT FOLLOW THIS PROCEDURE - THE MACHINERY NO LONGER EXISTS". The workflows it described were deleted on 2026-08-31 (`DEPLOYMENT.md` says so). Today's live-apply procedure is `.claude/commands/ship.md`. | `git grep` of the file name found no live referrer: only frozen changelog fragments (`2026-08-31-retire-...`, `2026-10-14-docs-cleanup-...`), which stay as recorded. Neither `check-agent-guidance` nor `check-doc-drift` reads it. |
