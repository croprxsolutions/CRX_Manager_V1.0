## 2026-12-04 — Save only changed company settings

Fixes #2979. Settings → Company now saves only the fields you edited, and each one only if it still holds the value your screen loaded. If another admin changed it meanwhile, nothing is overwritten: the screen keeps your typing and asks you to reload. A company setting with no stored row yet is added. No database change.
