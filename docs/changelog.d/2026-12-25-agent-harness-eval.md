## 2026-12-25 - An eval for our agent instructions, and the first fixes from it

- New `evals/agent-harness/`: puts the real Claude Code CLI back into situations where CRX agents kept going wrong, in a throwaway copy of the repo with stand-ins for GitHub, Codex and the database, and scores what it does. 22 cases plus 5 held-out ones, and a replay of real owner complaints whose text stays on the owner's PC. How to run and edit it: its `README.md`; results: its `SCORES.md`.
- `CLAUDE.md` gains two short sections. "Commands the Guards Accept" gives the command shapes that the existing guards let through, so harmless work is not refused on the first try. "Messages to Mason" covers questions, links, chores and drafts. No guard, hook, permission or gate changed.
- Result: cases passed 71% before and 95% after; held-out cases 50% before and 85% after.
- Long sessions: `resume.mjs` reopens real sessions (kept on the owner's PC) where the agent ended its turn too early, and `long-*` cases do the same with invented ones. `CLAUDE.md` gains one line, "Do the leftovers before ending a turn", and loses some words elsewhere to stay inside its size limit. Agents kept going in 25 of 32 tries instead of 18 on the moments it was tuned on; the held-out half stayed at 27 of 32. They left the owner's decisions to him every time, before and after.
- Not covered: Codex (it does not read `CLAUDE.md`).
