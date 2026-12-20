## 2026-12-20 — Keep CRX Manager decision capture nightly

**Decision (Mason, 2026-12-20).** Keep the existing nightly job. Codex and Claude give CRX Manager choices clear context in conversation. FarmRx stays unchanged.

**Why.** A second automatic writer could conflict with nightly updates to CRX Notes.

**What this forbids/implies.** Agents never file decisions to CRX Notes automatically; the nightly job does. Agents still add a `decision-log.d` entry for each lasting decision and keep a pending choice's context in the conversation text the job reads.
