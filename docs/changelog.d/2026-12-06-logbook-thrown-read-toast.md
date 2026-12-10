## 2026-12-06 - Application Logbook: a thrown read now shows a toast

- `src/components/reports/LogbookReport.tsx`: when a logbook read throws (not just returns an error), the report now also shows "Failed to load logbook. Try again." and reports it to Sentry, like a returned error. Before, it showed only the Try again state.
- Proof: a new test in `LogbookReport.test.tsx` makes the read throw; it fails on the old code (no toast) and passes now. All 4 Logbook tests, eslint and tsc pass.
- Part of #3022 (the Application Logbook item).
