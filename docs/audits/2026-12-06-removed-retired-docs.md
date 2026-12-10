# Retired docs removed - 2026-12-06

Mason asked for a docs cleanup on 2026-12-06. Claude audited the docs, Sol (gpt-6.2-sol high) reviewed the plan, and the file below was retired with a check of every referrer. This follows the same pattern as [2026-12-02-removed-finished-docs.md](2026-12-02-removed-finished-docs.md).

Git still holds it. The last commit that had it is `24393dce9eaf41fd02f2da61660a86c3ee41740f`. To read or restore it:

```bash
git show 24393dce9eaf41fd02f2da61660a86c3ee41740f:docs/reference/production-migration-approval-gate.md
```

```bash
git checkout 24393dce9eaf41fd02f2da61660a86c3ee41740f -- docs/reference/production-migration-approval-gate.md
```

## Files removed

| File | What it was | Why it was finished | Evidence |
|---|---|---|---|
| `docs/reference/production-migration-approval-gate.md` | Design record of the production migration approval gate (243 lines). | Its own title said "RETIRED 2026-08-31 ... DO NOT FOLLOW THIS PROCEDURE - THE MACHINERY NO LONGER EXISTS". The workflows it described were deleted on 2026-08-31 (`DEPLOYMENT.md` says so). Today's live-apply procedure is `.claude/commands/ship.md`. | `git grep` of the file name found no live referrer: only frozen changelog fragments (`2026-08-31-retire-...`, `2026-10-14-docs-cleanup-...`), which stay as recorded. Neither `check-agent-guidance` nor `check-doc-drift` reads it. |
