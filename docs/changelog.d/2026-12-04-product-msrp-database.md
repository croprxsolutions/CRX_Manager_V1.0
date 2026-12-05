## 2026-12-04 — Optional product MSRP database support

Product MSRP is stored as optional whole cents per inventory unit, from zero through $1,000,000. Signed-in reps can read MSRP, and existing product permissions restrict writes to admins. The Product Setup Workbook can read, set, and clear MSRP. A product’s MSRP and inventory unit now affect the workbook’s stale-row check. Product history records the old and new MSRP as scalar values.

The migration leaves pricing calculations and the Import Products field list intact. The database smoke test covers the role permissions, workbook saves and retries, invalid batch rollback, history, and the insert restriction. The SQL audit and database contract tests passed. Docker could not start in the builder session, so the database behavior still needs a local smoke run.
