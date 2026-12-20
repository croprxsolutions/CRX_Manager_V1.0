# Knowledge vaults

Routed from `AGENTS.md` (Start and Route › research and past app context; Knowledge Vaults).

- Business context (customers, suppliers, past decisions, the "why") lives in Mason's Obsidian vaults, not in this repo. Read the vault's `index.md` first, then the notes it points to. Code, migrations and live data win over notes.
- `C:\Users\mason\Documents\CRX Notes` (`croprxsolutions/crx-notes`) is the shared CRX app-knowledge vault. Its `CLAUDE.md` holds the Ingest/Query/Lint workflows; never bypass its privacy guard.
- `C:\Users\mason\Documents\Obsidian Vault` is private: read-only from this repo, and none of its private facts (customer names, money, contacts, account numbers) go into code, commits, PRs or this public repo.
- Cloud sessions and other machines lack these paths; skip this there.

## CRX Manager decisions in Codex and Claude

Mason chose the existing nightly capture on 2026-12-20. Leave automatic filing to that job. This rule does not change FarmRx, the schedule, vault permissions or required repository records.

- When a lasting decision genuinely needs Mason, put the CRX Manager topic, the concrete choice and its effect together in a short question. Make each option self-contained so a brief reply has context. The local digest pairs Mason's words with the preceding assistant text when available. Tool prompts and later recaps alone may be missed. Never ask again just for capture.
- When Mason settles a decision, briefly confirm what he chose, why if stated, and what it affects in the conversation. Distinguish a decision from implementation or release. Do not infer approval from silence, a routine go-ahead or another person's preference.
- Keep shared summaries limited to non-sensitive app decisions. Exclude private business, personal, financial, infrastructure and security details. Do not write notes, update the index or log, push a vault or start the job as an automatic closeout step. Respect read-only requests. Only claim a note was saved after verifying it in CRX Notes.
