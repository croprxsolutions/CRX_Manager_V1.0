## 2026-12-23 — Sessions are told when the main folder is behind staging

- `.claude/hooks/session-staleness.mjs`: when the main checkout (where every session's hooks load) is on `staging`, session start reports any lag behind `origin/staging`. It reads local refs only: no fetch, and it never changes that folder. If the folder also has its own commits, the warning gives no update command and says to ask Mason. On any other branch the old "more than 50 behind `origin/main`" warning is unchanged.
- Rebuilt on current code from `fix/main-folder-auto-sync-staging`, which was not merged. Decision: `docs/manual/decision-log.d/2026-12-23-main-folder-warn-only.md`.
- Tests: new `MAIN-ON-STAGING` cases in `.claude/hooks/session-staleness.test.mjs`.
