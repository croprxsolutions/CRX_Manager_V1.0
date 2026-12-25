## 2026-12-24 - next-migration-stamp reads large PRs' file lists together

- `scripts/next-migration-stamp.mjs` asks GitHub for every page of the large open PRs' file lists at once (up to 8 requests), not one page after another. It reads the same sources and picks the same stamp; a PR whose head or base moves during the read is read again page by page, and any failed request still gives no stamp.
