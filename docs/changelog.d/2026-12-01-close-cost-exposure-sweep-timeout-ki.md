## 2026-12-01 - Known issues: cost-exposure sweep timeout entry closed

- Removed `known-issues.d/2026-11-24-cost-exposure-sweep-timeout.md`. The problem was already fixed by #2509 (merged 2026-11-24): `cost-exposure-review.sql` now scans each function's calls once and joins by name, instead of comparing every pair of functions. Its merge notes record the full live sweep at 33/33 passed with the production keys unchanged.
- Docs only; no code, migration or live change.
