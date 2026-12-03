## 2026-12-03 - one local cost line per script-run Codex review

- `scripts/lib/codex-usage-log.mjs`: after each Luna, Terra, advisory-Sol, Sol push-proof, focused-Sol or apply-proof charter run, one JSON line goes to `~/.codex/crx-review-usage.jsonl` (override: `CRX_CODEX_USAGE_LOG`): time, role, target (head SHA or migration file + hash), model, effort, `tokens_used` (from Codex's own `tokens used` line; `null` when absent, never 0), completion status, and rerun reason (sandbox-startup fallback or the advisory-Sol reason).
- No review text, prompt, stderr, secret or customer data is kept. The file stays on this computer, outside the repo.
- The line is written after the run's result is fixed and every logging error is swallowed, so it cannot change a proof or verdict. Runs with a stubbed spawn (tests) and callers that pass no `usage` tag log nothing. Pinned in `scripts/lib/codex-usage-log.test.mjs`.
