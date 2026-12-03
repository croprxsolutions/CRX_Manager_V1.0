# Finished docs removed - 2026-12-02

Mason asked for a docs cleanup on 2026-12-02. Each file below described work that was finished, closed or replaced, and each removal was checked against its referrers. Codex (gpt-6-luna xhigh) reviewed the list on 2026-12-02 and approved these removals (the five gauntlet refreshes after their index links were replaced). Nothing current depends on them.

Git still holds every one. The last commit that had them is `b699e3e6c`. To read or restore a file:

```bash
git show b699e3e6c:<path>
```

```bash
git checkout b699e3e6c -- <path>
```

Where another live document mentioned a removed file, the mention now says "removed 2026-12-02" and points here. Frozen history (changelog, decision log, archive, migration records) was left as recorded.

To-do rows 2.16, 7.7 and 10.10 were removed the same day; their wording and evidence are in [2026-12-02-to-do-completed-items.md](2026-12-02-to-do-completed-items.md).

## Files removed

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

## Restore commands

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

## Kept on purpose (reviewed and not removed)

- `docs/operations/2026-11-24-container-unit-fill.md`: unique record of a direct live data operation, its approval, affected rows and undo path.
- `docs/manual/sweeps/bug-sweeps-2026-11-10.md`: still cited by the known-issues list, decision log, to-do list and issue archive.
- `docs/plans/sprayer-packet-feature-todo.md`: candidate for removal pending a line-by-line scope comparison and Mason's review.
- `docs/loops/product-master-morning-report.md`: a completion requirement of `docs/plans/2026-10-29-product-master-START-HERE.md`.
- To-do row 1.13 and KI-190: partly live; PR #2764 (migration `20270319120000`) is staging only.
- Kept because frozen history cites them: `docs/audits/sell-side-excellence-audit-prompt.md` (archive), `docs/plans/2026-09-11-open-pr-backlog-plan.md` (changelog), `docs/loops/business-workflow-fix-ledger.md` (changelog, archive), `docs/loops/workflow-waves-ledger.md` (archive, ordering-cycle review), `docs/manual/known-issues.d/2026-11-24-2324-tiny-line-beside-real-lines.md` (changelog, migration comment, active contract).
