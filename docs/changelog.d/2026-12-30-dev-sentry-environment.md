## 2026-12-30 - Dev site errors are labelled "dev" in Sentry

The Dev site is a production build, so its errors arrived in Sentry as `production` and looked like live-app problems
(Arseniy, #4759). `src/lib/sentry.ts` now sends the environment `dev` for the Dev site. The live app and every other
build keep their label.

Not changed: the Slack alert (`scripts/sentry-slack-alerts.mjs`) runs from `main` and doesn't filter by environment, so
a new high-priority Dev error can still post to `#crx-alerts`. Test: `src/lib/sentry.test.ts`.
