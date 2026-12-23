## 2026-12-22 - Eleven quote and booking smoke chains run again

Eleven older chains stopped before reaching what they check, because later migrations changed the calls they make: `draw_down_quote` now needs the quote version the screen loaded, planned holds follow the section's booking level, and a non-finite rate is refused by a named constraint. They now make today's calls and check the same rules as before. The six chains of #2488 lose one: `smoke-booking-live-job-guard` passes. Tests only: no app or database change.
