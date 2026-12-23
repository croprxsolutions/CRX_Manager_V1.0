## 2026-12-23 - Agent instructions match the current shipping rules

Older wording in eight agent commands and skills contradicted rules Mason had since changed. It now matches `AGENTS.md` and `ship.md`:

- `preflight` and `create-migration` no longer say only Mason commits; commits follow `ship.md` Step 7. Preflight itself still only reports.
- `create-migration` and `new-rpc` ask for Mason's approval for migrations that are destructive, use dynamic SQL or cannot be read, and no others, as required by `ship.md` Step 5 since 2026-11-11.
- `agent-pair-review`, `claude-review` and `codex-to-claude-handoff` point to the landing rules instead of saying every migration needs Mason.
- `explain-migration` no longer tells Mason that every migration waits for his go-ahead.
- `run-loop` states the 20MB warning and 40MB hand-off limits used by the session-size hook.

No hook, script, check or approval gate changed.
