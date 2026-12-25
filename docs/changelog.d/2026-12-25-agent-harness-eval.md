## 2026-12-25 - An eval for our agent instructions, and the first fixes from it

- New `evals/agent-harness/`: puts the real Claude Code CLI back into situations where CRX agents kept going wrong, in a throwaway copy of the repo with stand-ins for GitHub, Codex and the database, and scores what it does. 22 cases plus 5 held-out ones, and a replay of real owner complaints whose text stays on the owner's PC. How to run and edit it: its `README.md`; results: its `SCORES.md`.
- `CLAUDE.md` gains two short sections. "Commands the Guards Accept" gives the command shapes that the existing guards let through, so harmless work is not refused on the first try. "Messages to Mason" covers questions, links, chores and drafts. No guard, hook, permission or gate changed.
- Result: cases passed 71% before and 95% after; held-out cases 50% before and 85% after.
- Not covered: Codex (it does not read `CLAUDE.md`), and problems that only show up in long sessions.
