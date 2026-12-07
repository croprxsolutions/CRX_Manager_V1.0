## 2026-12-07 - Agent tooling: plan-contract asks about quantities that must add up; tank-gallon answers recorded

What changed: `.claude/commands/plan-contract.md` gets one rule, "Quantities that must add up": list each quantity, what it reconciles to, its tolerance and the bad-input cases, and ask Mason every open question together before building. It also says a screen's own rules are new, and get challenged, even when the database contract under them is reused. `docs/plans/field-application/SPEC.md` stage 6 records Mason's 2026-12-07 tank-gallon answers, and the one open follow-up has a known-issues file.

Why: on PR #2620 the final review found about one new tank-gallon gap per round from round 5 to 16. Mason approved the rule and the spec entry in the 2026-12-07 retro.

Proof: documentation and instruction text only; no app code, database or guard changes.
