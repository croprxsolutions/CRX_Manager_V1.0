## 2026-12-20 - Three stale passages removed from agent guidance

`CLAUDE.md` no longer lists the Ponytail plugin, which is switched off. The Session End Checklist in `docs/workflows/SAFE_DEVELOPMENT_RULES.md` no longer repeats an old landing sequence (draft PR, apply before merge) that contradicted the ship workflow; it points to `.claude/commands/ship.md`. The CodeRabbit entry in `docs/reference/gotchas.md` keeps the trap and the current rule and drops the retired label-route history, which stays in `docs/reference/coderabbit-native-review.md` and the decision log.

No rule, gate, guard or locked line changed.

Proof: wording-only change; agent-workflow sync, the guidance lock check, the doc-drift check, agent-workflow tests and agent health were run before commit.
