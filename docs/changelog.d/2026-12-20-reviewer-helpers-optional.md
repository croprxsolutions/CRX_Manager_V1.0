## 2026-12-20 - Three reviewer helpers are now optional

Mason, 2026-12-20: `typescript-types-drift-reviewer`, `pdf-output-reviewer` and `compliance-reviewer` are "use when relevant" instead of dispatched on every matching change. The builder decides. `rls-security-reviewer` and `migration-drift-reviewer` stay required for every migration. Changed: the Step 3 table in `.claude/commands/ship.md`, the Step 2 table in `.claude/commands/preflight.md`, and the subagent table in `docs/reference/agent-guardrails.md`.

Why: the 2026-12-10 harness review, checked by Sol and Opus, found the two migration reviewers earn their place and the other three mostly repeat what the model reviews (Terra, Luna, Sol), the write-time hooks, lint and CI already check.

No gate, hook or check changed. The model reviews, Sol on listed changes, the write-time hooks and CI still apply to every change.

Proof: agent-workflow sync, the guidance lock check, the doc-drift check, agent-workflow tests and agent health were run before the PR.
