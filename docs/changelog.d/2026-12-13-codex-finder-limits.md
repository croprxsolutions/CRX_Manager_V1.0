## 2026-12-13 - Codex finder: health skips linked folders; install and trust limits written down

- `npm run agent-health` continues to list only real version folders under `AppData\Local\OpenAI\Codex\bin`; a symlink or junction there (which can point anywhere) is skipped, and links alone count as no install. Its warning now says the Codex Store copy is unavailable (not installed, or the Store lookup failed) and the AppData copy in use can be an old build.
- The Codex skill descriptions generator treats an empty `description:` or one holding only a YAML comment as missing and uses the command's opening line; a trailing ` # comment` is dropped. Its test no longer pins the number of commands, but still needs one realistic trigger phrase for every command-only command.

Install and trust limits, unchanged on purpose:

- Every Codex run (reviews, proofs, health, build, hunt, overnight gate) uses `codexExecutable()` in `scripts/write-codex-push-proof.mjs`: the Codex app's Store copy, else the newest AppData copy. A `codex` on PATH is never used. With neither, the run stops.
- Without the Store app, the newest AppData copy may be an old build, and that shared finder (a protected file) still follows a linked version folder. Only the health check skips them. Fixing either belongs in `write-codex-push-proof.mjs` with its own review.
- The overnight gate does not use the one-retry fallback to the npm-installed Codex. That fallback (Mason, 2026-10-08) covers the review runner shared by `write-codex-push-proof.mjs`, `write-apply-proofs.mjs` and `luna-review.mjs`. The overnight gate fails closed instead: a Codex that cannot start its sandbox exits non-zero and prints `GATE-FAILED`, so the cycle stops with no verdict.
