## 2026-12-24 - Private-file safety scan runs on several threads

- `scripts/check-supplier-pricing-phase3-private-artifacts.mjs` scans Git objects on up to 12 threads once there are at least 16 entries and 2 MB of distinct content to share out (less runs on one thread, as before). An object listed more than once in one pass is read once; every listed entry still counts against the scan limits.
- History now reads changed files with one `git diff-tree --stdin` per 200 commits instead of one process per commit.
- The buffer for decoded Base64 and hex bytes now starts small and grows, instead of taking 64 KB for every token. The bytes are handed on at the same points as before.
- What is scanned, the detection rules and the verdicts are unchanged. Nothing is remembered between runs. A thread that fails or returns nothing fails the scan.
