## 2026-11-29 — The below-cost prompt binds "Approve and Retry" to the list it showed (#2617, screen part)

- When the database's below-cost refusal carries `shown` (from `20270315073100`, live on staging), the approved retry now sends the typed reason followed by ` [shown:<fingerprint>]`. The database saves only if the below-cost lines are still the ones the admin saw. Without `shown` (an older database, or blend's $0-line prompt) the reason goes as before, with no marker.
- If the lines changed between the prompt and the retry, the database refuses with the new list. The screen now shows the prompt again with that list and a warning that nothing was saved, instead of the raw error. Going back sends nothing more.
- Order notes (`create_direct_order`, `bulk_import_order`) drop any older "Below-cost approved:" line before the new one is added. The database reads the first such line, so a stale line without a marker can no longer win (contract item 21).
- Files: `src/lib/belowCostApproval.ts`, `src/contexts/BelowCostApprovalContext.tsx`, `src/types/index.ts`, and their tests. Plan: `docs/plans/2026-11-26-below-cost-retry-binding-CONTRACT.md`.
