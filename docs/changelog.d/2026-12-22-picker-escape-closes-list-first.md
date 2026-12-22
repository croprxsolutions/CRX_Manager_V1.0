## 2026-12-22 - Escape closes a search list before the window around it (#4293)

In a dialog, pressing Escape while a search list was open closed the whole dialog. Now the first Escape closes only the list (results, "Type to search" or a failed search) and the next one closes the dialog. With no list showing, Escape closes the dialog at once, as before. Applies to every record search box and to the shared searchable dropdown; the combobox already worked this way. Decision: `docs/manual/decision-log.d/2026-12-22-escape-closes-search-list-first.md`.
