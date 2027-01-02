## 2026-12-22 - Safe-save trial, database part: "did my save happen?"

- `20270502130000_safe_save_request_status.sql` (not applied when written) adds `get_request_status`, a read-only lookup a screen can call when the reply to a recipe or delivery save is lost. It answers only about the signed-in person's own request, returns only the saved record's id, and writes nothing.
- The receipts of those two saves (`save_blend_recipe`, `create_delivery_with_items`) are kept for 30 days instead of 24 hours, so repeating the same request later returns the first answer instead of making a second record. Every other save's receipt lasts exactly as long as it did before.
- No screen changes yet. Recipes and New Delivery start using it in the next pull request.
- Proof: `scripts/smoke/prove-safe-save-request-status-real-schema.mjs`. Contract: `docs/plans/2026-12-22-safe-save-trial-CONTRACT.md`.
