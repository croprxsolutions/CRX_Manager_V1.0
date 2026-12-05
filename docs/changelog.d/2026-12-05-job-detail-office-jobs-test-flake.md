## 2026-12-05 - JobDetail office-jobs test waits for the Customer supplied box to settle

- `src/pages/JobDetail.officeJobs.test.tsx`: the two batch-line tests now wait (`waitFor`) for the Customer supplied box to turn disabled and unticked, instead of checking it the moment the box first shows. The box only settles after the job's stock path and source vendors finish loading, so a slow CI runner could read it too early ("expected false to be true"). Test-only change; no app code changed.
- Proof: with the stock-path or vendor loader slowed by 300 ms in the mock, the old tests fail and the new ones pass. 5 normal runs in a row pass. eslint and tsc pass.
- Not verified: CI shard timing itself.
- Closes #3087.
