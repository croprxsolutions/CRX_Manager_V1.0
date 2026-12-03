## 2026-12-03 - Delivery edit: a save keeps tote numbers and line notes, can clear fields, and refuses an older form (#2921, #2922, #2923)

- Migration `20270416080000_edit_delivery_save_keeps_what_it_should` (not applied): `edit_delivery` gains `p_clear_fields` and `p_expected_updated_at`. A save that re-creates the lines now carries each line's tote number and note across (matched by order item and product; an ambiguous match leaves them empty, never guessed). "Use farm address" and an emptied time, window or notes are really cleared. A form opened before another save is refused whole (`DELIVERY_CHANGED`, nothing saved) instead of restoring the older load.
- The Delivery screen sends both. Record: `docs/reference/migrations.d/20270416080000_edit_delivery_save_keeps_what_it_should.md`. Proof: `scripts/smoke/prove-edit-delivery-save-keeps-real-schema.mjs`.
- Apply order: the migration first, then the screen (a screen sending the new arguments before the migration would fail).
