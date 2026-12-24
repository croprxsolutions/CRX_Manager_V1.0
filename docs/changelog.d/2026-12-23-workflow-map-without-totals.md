## 2026-12-23 - The workflow map no longer stores totals or a date

- `docs/app-workflow-map.html` drops its "routes, RPC calls, issues, Updated" line and the number on the Problems tab. `scripts/generate-workflow-map.mjs` still prints the totals when it runs.
- **Why:** two branches that each added a database call either conflicted on that line or merged cleanly to a wrong total, which failed CI. PR #4479 needed two more Sol rounds because of it. From 2026-12-09 to 2026-12-23, 12 of the 16 commits that touched the map changed only that line.
- **What still protects the map:** the freshness check at push and in CI is unchanged. It still fails when a route, link, database call on the graph, or listed problem is out of date.
