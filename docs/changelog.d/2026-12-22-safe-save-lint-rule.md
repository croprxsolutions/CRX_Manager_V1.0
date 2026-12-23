## 2026-12-22 - A check that stops new saves from skipping useSafeSave

- A new lint rule, `local-rules/save-through-safe-save`, fails when a screen sends a save without the shared safe-save piece. The 304 places that already did are listed in `eslint-local-rules/saves-outside-safe-save.json`, by file and function. The list can only get shorter: a moved save must come off it.
- Nothing changes on any screen.
