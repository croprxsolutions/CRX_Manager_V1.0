## 2026-12-06 — Mixer tablet recipe panel: shared tank hidden by billing (mr-d)

**Severity:** MED. **Area:** Field app mixer tablet (`/mixer`, still switched off). **Status:** OPEN. **Owner:** field app orchestrator (builds). **Tracked:** the mixer recipe PR #3202 (mr-a, b, c, e, f, g and h fixed 2026-12-10).

- **Shared tank hidden by billing (mr-d, Sol r3).** Once field billing is on, billing one job on a shared tank can hide that tank from the still-open job, so the tablet proposes that job's original plan even if the last tank used a substitute. This depends on the field billing workflow, which is not built yet. Next: decide with that workflow how a partly billed shared tank shows on the tablet.
