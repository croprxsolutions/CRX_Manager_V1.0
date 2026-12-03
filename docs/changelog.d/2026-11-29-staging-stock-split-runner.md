## 2026-11-29 - Prepare the staging Database workflow for the stock split pilot

- Run only the named synthetic-stock migration with the staging transaction marker. Require both functions and their expected access before recording the migration, and use the same transaction context in staging schema rebuilds.
