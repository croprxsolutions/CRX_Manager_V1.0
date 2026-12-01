## 2026-12-01 — Sol round 3 on #2832 (Office post version, nightly B18)

**Decision (Taha, 2026-12-01):** "B18: Sol r3 on the fix OK", then "fix HIGH 1, accept HIGH 2 as Q-A, no r4, full Sol proof judges". Round 3 reviewed only the round-2 fix (the lock before the checks).
**Why:** HIGH 1 was real (the lock reset `search_path`, so a drift in that one setting passed the check after it): fixed, red first. HIGH 2 needs an apply path outside the supported ones (autocommit or plain `psql -f` without `ON_ERROR_STOP`): accepted by Taha, 1 Dec (Q-A), the same as A1.
**What this forbids/implies:** `20270411100000_office_reads_invoice_post_version.sql` and its reverse are applied only as one transaction that stops at the first error (`psql -1 -v ON_ERROR_STOP=1` or the Supabase migration runner). No advisory Sol round 4; the full Sol proof on the PR head decides the merge.
