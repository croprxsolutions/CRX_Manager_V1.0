## 2027-01-01 - CI runs its slow test jobs in parallel

- Copied from PR 4701 into Dev. Unit tests use four machines instead of three, the Windows guard tests run in
  two halves, and the packet tests have a job of their own. No test was removed, and the required check
  `Lint, Type Check, Test, Build` still fails unless every part passes.
- Guard suites missing from the timing list in `scripts/run-correction-guards.mjs` still run; only the balance
  between the two halves depends on it.
