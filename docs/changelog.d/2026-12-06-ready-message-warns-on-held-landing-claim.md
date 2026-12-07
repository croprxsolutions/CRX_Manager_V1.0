## 2026-12-06 - Agent tooling: a READY message warns when the sender still holds the PR's landing claim

What changed: a new warning-only hook, `.claude/hooks/ready-claim-warning.mjs`, runs before a Claude session sends a message to another session. When the message says READY and names a PR number while the sending session still holds a landing claim, it warns "release it first: `node scripts/pr-claim.mjs release <branch>`". The message always goes through. Twice (#3142, #3169) a PR-prep session sent READY while still holding the claim, so the merge captain's merge was refused and another session had to ask for the release. Mason chose a warning, not a block, in the 2026-12-06 retro.

Known gaps (accepted): a READY with no PR number, a READY written to an inbox file, and Codex sessions (no message tool) get no warning.

Proof: `.claude/hooks/pr-claim-lib.test.mjs` runs the real hook. Its first warning check fails on a checkout without the hook and passes with it.
