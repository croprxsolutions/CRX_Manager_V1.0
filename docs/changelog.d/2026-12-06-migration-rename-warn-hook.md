## 2026-12-06 — Warning when an agent renames a migration on an open PR

New shared hook `.claude/hooks/migration-rename-warn.mjs` (Claude and Codex). A `git mv`, `mv`, `Move-Item` or `Rename-Item` of a file under `supabase/migrations/` on a branch with an open PR now prints: "Renumbering is the merge captain's job. Leave the red stamp check." It only warns; nothing is blocked. The open-PR lookup runs only after a migration rename is spotted and stays silent when `gh` is missing. Retro R13 (PR #3145 lost a Sol round, a stamp collision and about an hour to hand renumbering).
