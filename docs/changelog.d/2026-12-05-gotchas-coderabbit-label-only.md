## 2026-12-05 - Last stale "money or Mason-named PR needs CodeRabbit" line now states the label-only rule (#2874)

- #2874 named three docs that still described the old CodeRabbit rule. All three (`docs/operations/production-runbook.md`, `docs/manual/AI_TOOLING_GUIDE.md`, `docs/manual/CURRENT_STATE.md`) already state the label-only rule on staging. One more current guide did not: `docs/reference/gotchas.md` still said a money or Mason-named PR needs a CodeRabbit review and that the agent requests it. It now says only a PR labelled `needs-coderabbit` needs one, never to post `@coderabbitai` on an unlabelled PR, and that the old rule is superseded. Dated history (changelog notes, decision log entries) is left as history.
- Wording only; no rule, gate or script changes. Closes #2874.
- Proof: `npm run check:agent-guidance` passes; `grep -rn "money or Mason-named" docs` now finds only dated history.
