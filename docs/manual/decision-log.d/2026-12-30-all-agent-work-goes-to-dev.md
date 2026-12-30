## 2026-12-30 — All agent work goes into Dev, and no agent merges into staging or main

**Decision (Mason, 2026-12-30, chat):** "get us setup where all work goes into dev and update our instructions so no agent merges to staging or main etc, do whatever we need to get fully setup to get working moving into dev site".

**What it means:**

- Agent work starts from `origin/Dev`, in its own worktree and branch, and its PR goes into `Dev`. Before this, only field work did.
- Claude and Codex merge nothing into `staging` or `main`, and never arm auto-merge there. This ends the staging merges allowed on 2026-12-10.
- `Dev`, or a branch cut from it, never goes into `staging` or `main`. Max's team moves finished work, unless Mason asks for a piece of it.

**Not decided here:** when Claude may merge into `Dev`. That waits for Max to say `Dev` is ready; until then Mason merges. PRs already open into `staging` stay as they are.

**Unchanged:** Taha's and Max's teams' own work on `staging`, and who merges releases and hotfixes. Rules: `.claude/commands/ship.md` › Dev.
