## 2026-12-31 - The push guards state how they read a change

- Both push guards (`codex-push-guard.mjs`, `production-action-guard.mjs`) now name `main` in full and state every option of the diffs they read, so a computer's saved Git settings do not decide the result. The shared options live in `codex-push-lib.mjs`. The list of waiting migrations in `migration-apply-lib.mjs` is read the same way.
- The Sol and Luna review scripts, the private-file scan, `.husky/pre-push` and the two owner-reply scripts use the same Git history setting as the guards.
- The rules, limits and exemptions are unchanged. 277 real commits, 17 of them with pictures or other binary files, got the same answer before and after. Two differences on a push to `main`: readable text inside a binary file is now judged like any other text, and a change too large to read in full (over 64 MB, or over 9 seconds in Claude's guard) is refused.
- Tests: each file's own test checks the settings and options its Git commands receive.
