## 2026-12-09 — The pre-push Opus review for Codex pushes is dropped

**Decision (Mason, 2026-12-09):** "Drop it" — the read-only Claude Opus 5.5 review that ran before every Codex push.

- Codex pushes still get the adversarial Luna xhigh review on the pushed commit, then Terra or Sol as the change needs, and the Codex GitHub App on the PR.
- Codex's push guard no longer warns about a missing Opus receipt; it still warns when no Luna review is recorded for the pushed commit.

**Why:** across 32 of these reviews it found one real serious code problem; the other reviews come from different models than the one that built the code.

**What this implies:** nothing else changes. The Sol gate, CI and Taha's Approve stay as they are.
