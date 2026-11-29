## 2026-11-28 - Local walkthrough proof and manual reservation

- Browser test evidence records a fingerprint of staged, unstaged and untracked changes. The runner watches for changes during the browser run and refuses proof if an edit occurs or the fingerprints differ.
- Starting a manual walkthrough reserves its local Docker lane. Stop the walkthrough before running a test, seeding or rebuilding the same lane.
