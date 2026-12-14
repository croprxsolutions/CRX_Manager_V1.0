## 2026-12-13 — Scheduling from quotes

Scheduling a pass keeps the rule from #3886: only an admin or the booking's own rep can schedule it. If a pass uses different pricing and stock units, the app asks staff to correct the pass before scheduling. Existing quotes and jobs stay as saved.

Release follow-up for #3546 under ship Step 5. Recheck the actor contract for the private scheduling function and the cost-exposure fingerprints for every changed caller against the release database. Keep the price-lock assertion and actor-bound receipt wrapper intact. An unmatched fingerprint blocks release until independently reviewed. No feature-branch exception.
