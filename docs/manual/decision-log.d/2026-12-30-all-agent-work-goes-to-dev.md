## 2026-12-30 — All agent work goes into Dev, and no agent merges into staging or main

**Decision (Mason, 2026-12-30, chat):** "get us setup where all work goes into dev and update our instructions so no agent merges to staging or main etc, do whatever we need to get fully setup to get working moving into dev site".

**What it means:**

- Agent work starts from `origin/Dev`, in its own worktree and branch, and its PR goes into `Dev`. Before this, only field work did.
- Claude and Codex merge nothing into `staging` or `main`, and never arm auto-merge there. This ends the staging merges allowed on 2026-12-10.
- `Dev`, or a branch cut from it, never goes into `staging` or `main`. Max's team moves finished work, unless Mason asks for a piece of it.

**Merges into `Dev`:** Max gave `Dev` to Mason on 2026-12-24: Mason and his agents may merge there with no approval from Max's team or Taha, and nothing goes from `Dev` to `staging` without Max's team. On 2026-12-30 he wrote that `Dev` is working, and Serhii added that a `.github/` change needs Max's approval. The merge guard still refuses Claude until PR 4757 lands, so Mason merges until then. This change does not touch that part of the guard.

**Not decided here:** what happens to the PRs already open into `staging`. They stay as they are.

**Unchanged:** Taha's and Max's teams' own work on `staging`, and who merges releases and hotfixes. Rules: `.claude/commands/ship.md` › Dev.
