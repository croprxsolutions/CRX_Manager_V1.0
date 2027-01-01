## 2027-01-01 - Sentry errors in Slack come from the live app only

Dev site errors no longer post to `#crx-alerts` (Mason, 2027-01-01). Sentry still records them. The Sentry email rule
already covers only the live app.

`scripts/sentry-slack-alerts.mjs` now asks Sentry for the `production` environment. An error that appeared on Dev first
still posts when it first reaches the live app. The scheduled check runs from `main`, so this takes effect once it is
released there. Test: `scripts/sentry-slack-alerts.test.mjs`.
