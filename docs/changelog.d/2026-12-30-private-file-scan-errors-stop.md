## 2026-12-30 - Private-file safety scan: every error stops the commit or push

- `scripts/check-supplier-pricing-phase3-private-artifacts.mjs` now treats failure as the default. Only a scan that ran to the end and passed exits 0; an error at any point exits 1 and prints its own message.
- The detection rules, limits and exemptions are unchanged.
- `scripts/supplier-pricing-phase3-private-artifacts.test.mjs` runs the command itself in the pre-commit, pre-push and push-event modes, on small and large scans.
