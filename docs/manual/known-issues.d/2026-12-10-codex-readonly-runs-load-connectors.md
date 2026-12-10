## 2026-12-10 — Codex read-only runs still load ChatGPT connectors

**Severity:** MED. **Area:** agent tooling (Codex launches). **Status:** OPEN.
**Owner:** unassigned. **Tracked:** this file.

`--ignore-user-config` does not stop Codex loading its ChatGPT "apps" connectors (Supabase, Vercel, GitHub and others) and remote plugins. Build runs through `scripts/codex-build.mjs` now turn them off (2026-12-10), but `--read-only` runs of that script were left exactly as before on purpose, and other Codex launchers (`codex-hunt.mjs`, `luna-review.mjs`, `write-codex-push-proof.mjs`) were not checked. Their headers say no live tools are loaded; that may not hold. The fix is to add the same `features.apps/plugins/remote_plugin=false` overrides to each launcher and confirm with a Codex debug startup log.
