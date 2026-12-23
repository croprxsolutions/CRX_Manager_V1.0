## 2026-12-22 — #2952 part 2 screens: not needed (PR B parked)

**Decision (Mason, 2026-12-22):** Do not switch the screens and printouts to the label values a sprayed job kept. "Just log product and we know what the label is"; labels hardly ever change.
**Why:** Seven review rounds kept finding new edge cases (crew papers for unsprayed fields, unit spellings, a zero maximum). That complexity is not worth it for a rare event.
**What this forbids/implies:** PR B (branch `claude/epa-job-label-readers-2952`) is parked unmerged, and the planned watchdog and PR C follow-ups are dropped. PR A's kept columns (`job_product_epa`, migration 20270430090000, on staging) stay as a record only; no screen reads them beyond what KI-195 already did.
