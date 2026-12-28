## 2026-12-25 - Release apply review: three known issues in v0.6.0 are tracked, not blocking (tooling only)

- The two live-apply reviewers report three named findings in v0.6.0 as tracked MEDs (KNOWN-ISSUE), not HIGHs: the split-stock feed line, blend ticket access timing and the kept label record. The rule covers only those three migrations and only those defects, and only when the reviewer confirms the exact file (SHA-256) inside v0.6.0's own set of migrations; a file moved into a hotfix never qualifies. A finding that can write a wrong money, stock, quantity or acreage figure is never covered, except the one waiting blend ticket change named in the list.
- The list is emptied when v0.6.0 ships. No app or database change.
