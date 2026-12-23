# Safe-save rollout, Inventory page: follow-ups (2026-12-23)

- **Release and Delete: a small tidy-up of the two functions**, in a migration of its own. LOW; stock is not affected. The details are in the owner's private hand-over note.
- **At the release that carries `safe_save_inventory_operations`:** re-key `manual_inventory_add` in `scripts/db-invariant-sweeps/allowlist.json`, and refresh the generated types, `.claude/schema-registry.json` and the list of live functions.
- **Two comments go out of date with that migration:** the header of `src/hooks/useSafeSave.ts` says the lookup and the trigger each name their operations; they share one list, `_safe_save_id_field`. `src/lib/idempotency.ts` says `retire_inventory_item` and `save_blend_recipe` match on the key alone; both match the person and the content too.
- **A dismissed line leaves a small record in the browser tab** until the tab is closed. LOW; nothing reads it again. The fix belongs in `src/hooks/useSafeSave.ts`: a way to drop a slot.
- **An item deleted a moment ago can be pressed again while the list is still reloading.** LOW and older than this work: the database refuses it as not found.
