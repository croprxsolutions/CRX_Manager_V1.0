## 2026-12-23 — Field proof covers product wanted after a tank is mixed

- `scripts/smoke/prove-field-work-entries-real-schema.mjs`: two new cases, TU1 (yard top-up, before any spraying) and TU2 (mid-tank). Both show that adding to the mixed tank is refused and changes nothing, and that the allowed way, a new tank that takes the leftover, closes and files exactly the product that went in. This is Mason's "Block adds after mixing" (2026-12-06).
- Both new cases run after every migration on staging, Field 2.5 included.
- Rescued from `claude/field22-taha-meds`, rewritten for today's rule. Not carried over: its two migrations, its 5% refusal (replaced by a flag), and its cases for additions to a mixed tank, which can no longer happen.
- `docs/manual/known-issues.d/2026-12-23-field-close-extra-field-and-two-tank-rate.md` records the two findings that are still true.
- Tests and docs only; no app or database change.
- The proof itself runs again on current staging: it now records each migration it applies (a newer migration's preflight looks for them), and its test products start with the no-cost mark off, so their first use does not trip the newer unit check.
