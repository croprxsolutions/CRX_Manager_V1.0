## 2026-12-01 — Office post version (#2832): accepted and open review items

**Severity:** HIGH (accepted) / MED / LOW. **Area:** `20270411100000_office_reads_invoice_post_version.sql` and `scripts/smoke/office-reads-invoice-post-version-reverse.sql`. **Status:** ACCEPTED / OPEN.
**Owner:** Taha. **Tracked:** #2832; decision `docs/manual/decision-log.d/2026-12-01-pr2832-sol-round3-office-post-version.md`.

- **HIGH, accepted by Taha, 1 Dec (Q-A): the guards assume the apply stops at the first error.** Run with autocommit, or plain `psql -f` without `ON_ERROR_STOP`, psql carries on after a guard refuses and later statements can commit one by one. Both files are applied only as one transaction that stops at the first error (`psql -1 -v ON_ERROR_STOP=1`, the Supabase migration runner), like every other guarded migration.
- **MED, open: the M8 prerequisites are read, not locked.** An M8 rollback committed by another session between the check and the commit is not seen. M8 is not rolled back anywhere.
- **MED, open: the fingerprint strips every carriage return in a body**, including one inside a string literal, so two bodies differing only there match. Neither pinned body has one.
- **MED, open: the M8 check matches text** (`role IN (... 'office' ...)` in the three post paths, `'office'` in the role check); a deliberately odd schema could pass it.
- **LOW, open:** the fingerprint casts the language OID through `regproc` (harmless: the raw OID is in it too); the window between the pre-lock check and the lock is one statement.
