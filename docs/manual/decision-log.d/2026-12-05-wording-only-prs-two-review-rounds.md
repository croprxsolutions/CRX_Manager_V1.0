## 2026-12-05 — Wording-only guidance PRs get at most two review rounds

**Decision (Mason, 2026-12-05):** Asked in the usage-review orchestrator session whether to cap reviews on wording-only PRs at two rounds, Mason answered, verbatim: "Yes, cap at 2".
**Why:** A rule-writing PR on 2026-12-04 went eight Terra rounds over wording, and the soft "ask after 2-3 rounds" memory rule did not stop it.
**What this forbids/implies:** See `.claude/commands/ship.md` Step 8, "Wording-only guidance". A PR that changes only prose in agent guidance or docs, with no hook, script, test, CI or app code, gets at most two Terra or Luna rounds, then opens. Cheap findings are fixed without a new round; the rest go in `## Follow-ups` with an issue. Text that loosens a gate, a CRX Hard Rule or an Always-kept item, or that contradicts `AGENTS.md`, is still fixed before the PR opens. It changes no gate and unlocks no Sol round for any PR.
