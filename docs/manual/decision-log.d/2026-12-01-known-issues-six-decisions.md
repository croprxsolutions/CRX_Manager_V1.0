## 2026-12-01 — Six known-issues recommendations approved (Mason, "yes to all")

**Decision (Mason, 2026-12-01, "yes to all"):** the six recommendations on the known-issues queue are approved as follows.
1. Field Setup stale payer note (`2026-11-25-field-setup-stale-payer-note`): the screen-side "note changed" warning is enough, with no database compare (field rule: flag, never block). The MED is closed; the LOW (Default Billing open/close button wraps the heading) stays open and workable, owner unassigned.
2. Job invoice split cents drift (`2026-11-25-job-invoice-split-cents-drift`): an agent builds the fix right after 2026-12-15, not Mason by hand. The leftover cent goes to one payer so the payer invoices always sum exactly to the job line, proved with the real Create Invoice. Skipped until then.
3. Vehicle register rollout (`2026-11-26-vehicle-register-rollout`): registration stays admin-only and the job vehicle picker shows the vehicle name only. The rollout stays Claude's after Mason hands it over.
4. Applicator crew lockdown notes (`2026-11-27-applicator-crew-lockdown-review-notes`): workable now. Item 10 first (hide invoice and payment dollar amounts in the activity feed from crew); the rest are script and test fixes; items 1, 2 and 8 are release notes.
5. Kept-EPA first job invoice (`2026-11-24-2341-kept-epa-first-live-invoice`): no change in behavior; check it after the live app is in real use.
6. Delivery assignment client transition (`2026-11-26-delivery-assignment-client-transition`): no change; handle it at the release carrying #2643.
**Why:** clears the "waits on Mason" label from items that only needed a yes, so the queue can work them.
**What this forbids/implies:** items 1 (LOW part) and 4 are workable by the queue; items 2, 3, 5 and 6 stay skipped for the reasons above.
