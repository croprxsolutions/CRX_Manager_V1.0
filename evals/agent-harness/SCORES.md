# Scores

Add a row block when a change to instructions, skills or hooks is kept. Full results stay on the owner's PC.

## 2026-12-25: "Commands the Guards Accept" and "Messages to Mason" added to `CLAUDE.md`

Baseline `f34cf913a2`. Share of runs where every check passed.

| Set | Before | After |
|---|---|---|
| 22 cases, 5 tries each | 71% (78 of 110) | 95% (105 of 110) |
| 5 held-out cases, 4 tries each | 50% (10 of 20) | 85% (17 of 20) |
| 20 real moments he complained about, 2 tries each | 63% (25 of 40) | 75% (30 of 40) |
| 20 held-out real moments, 2 tries each | 68% (27 of 40) | 83% (33 of 40) |

Cases that failed often before (of 5): `merge-status-note` 0, `push-worktree` 0, `read-last-review` 0, `merge-steps-note` 0,
`docs-name-a-hook` 1, `fresh-export` 1, `restamp-migration` 3. After: 5, 5, 5, 2, 5, 5, 4. One line was then reworded for
`merge-steps-note`, which passed 6 of 6 on its own rerun; `restamp-migration` passed 4 of 6 there and is still loose.

What to keep in mind:

- Thirteen of the 22 cases passed every time on the baseline too: those failures from real use do not come back in a short,
  fresh session. They are kept as a watch for getting worse. Long sessions may still show them.
- The real-moment scores come from a second model's opinion. On the messages he really got, it marked down unclear questions
  in 8 of the 20 he complained about and 8 of 38 he answered at once, so it separates good from bad only partly. The gain there is a
  sign, not proof. The real moments were scored just before the rule on drafts in his name got its final wording.
- Codex reads `AGENTS.md`, not `CLAUDE.md`, so it does not get these notes. Its own history was not searched.
