## 2026-12-02 - the bug hunter and overnight gate run their read-only Codex checks on Windows

- `scripts/codex-hunt.mjs` and `scripts/overnight-codex-gate.mjs` add `-c approval_policy=never` and, on Windows only, `-c windows.sandbox="elevated"`. This is the same native backend the push-proof reviewer and the apply-proof reviewer already use. `--sandbox read-only` is unchanged.
- Why: on Windows the read-only sandbox refused every shell command with "blocked by policy", so hunts and overnight gates reviewed nothing.
- Proof: a live `node scripts/codex-hunt.mjs` probe ran `git log` and `head package.json` and returned the right answers; "blocked by policy" appeared 0 times. A second probe tried to write a file and got "Access to the path ... is denied"; no file was created. `npm run test:agent-workflows` passes.
