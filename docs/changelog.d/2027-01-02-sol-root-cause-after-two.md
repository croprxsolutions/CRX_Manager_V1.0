## 2027-01-02 - Stop patching after two blocked Sol reviews

Rule and reasons: `docs/manual/decision-log.d/2027-01-02-sol-root-cause-after-two.md`.

- **Sol tool** (`scripts/write-codex-push-proof.mjs`): counted round 3 refuses, spending nothing, until it is given
  `--after-root-cause "<cause>"`. Counted round 4 needs Mason's decision-log entry (was round 6), and the flag never
  replaces it. The flag is refused before round 3. The tool takes the caller's word that Astra was asked.
- **New Step 3C** in the `codex-review` skill: how to ask Astra for the root cause with a small packet.
- **Luna:** one round by default on a Sol-list change; the tool's limit of two is unchanged.
- **Wording:** `AGENTS.md` and its lock, `ship.md`, `codex-gauntlet`, `terra-build`, the Sol mechanics, guardrails and model pages, and the
  onboarding page say the same rule.
- **Not changed:** the models, the clean Sol review every money, stock, database or login change needs, and the repeating-mechanism stop.

A branch cut before this change keeps the old limits until it merges `Dev`.
