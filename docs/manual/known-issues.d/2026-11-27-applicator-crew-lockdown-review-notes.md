## 2026-11-27 — Applicator crew lockdown: deferred review notes

**Severity:** MED. **Area:** applicator price hide (crew reads of jobs, job chemicals, field shares and billing splits). **Status:** ACCEPTED 2026-12-02 (#2855 fixed items 3, 5, 6, 7, 9 and 10; item 4 is covered by the database proof; items 1, 2 and 8 are release notes to read at the release that carries #2702 and #2574). Reopen if that release is planned without these notes being read. Earlier status: release notes and one coverage gap only (review notes deferred by the field orchestrator on 2026-11-27). Fixed 2026-12-01 (Mason, "yes to all"): former items 3, 5, 6, 7, 9 and 10 (the numbering below is kept so older references still match; the fixed items are gone). Items 1, 2, 4 and 8 expose no price through the app; item 2 can re-open crew price reads only if someone runs the reverse script by hand the wrong way.

1. MED: the order "frontend first" is written only as a comment in the migration. If the database
   change is applied while an old app bundle is still being served, or a tab is still open from
   before #2574, an applicator's Jobs list comes back empty until the new bundle loads. #2574 has
   been on staging since 2026-11-26; the release must ship #2574's frontend no later than this
   migration.
2. MED: the migration and its reverse script refuse to run outside one transaction, but that
   refusal is one statement. A person running either file by hand in plain `psql` without
   `ON_ERROR_STOP` could see the later policy statements run anyway. The apply workflow always
   uses one transaction with `ON_ERROR_STOP`; never run these files by hand another way.
4. LOW: the browser test checks four screens as one whole-job applicator. Per-location dispatch,
   field-sheet print, the loader worksheet and attachments are covered by the database proof's
   reads, not clicked through in the browser.
8. LOW: a correctly run, approved reverse of the lockdown also re-opens crew price reads; that is
   its purpose, and it requires Mason's yes under the contract's Undo / recovery rule.
