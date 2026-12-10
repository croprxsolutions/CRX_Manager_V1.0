## 2026-12-10 — Existing job editor follow-ups found during #3330

- **Rep job edit ownership.** Confirm which staff may edit another rep's job, then enforce that rule. This was also recorded during #3331.
- **Recipe cost units.** Use the product's stock cost and the recipe line's unit when setting the initial costing method for an admin recipe import.
- **Crop program cost precision.** Carry the catalog cost through to the total when an admin imports a crop program.
- **Edits made during a save.** Keep a later edit visible when an earlier successful save reloads the job.
- **Retry after changing a pending save.** Resolve the earlier save's receipt before replacing its retry key.
- **Canceled recipe import.** Keep the current chemical lines if a canceled recipe import finishes after the dialog closes.
- **Cost read ownership.** Keep the current load's retry panel when an older cost read finishes.
