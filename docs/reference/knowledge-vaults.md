# Knowledge vaults

Routed from `AGENTS.md` (Start and Route › research, app history and CRX decisions; Knowledge Vaults).

- Business context (customers, suppliers, past decisions, the "why") lives in Mason's Obsidian vaults, not in this repo. Read the vault's `index.md` first, then the notes it points to. Code, migrations and live data win over notes.
- `C:\Users\mason\Documents\CRX Notes` (`croprxsolutions/crx-notes`) is the shared CRX app-knowledge vault. Its `CLAUDE.md` holds the Ingest/Query/Lint workflows; never bypass its privacy guard.
- `C:\Users\mason\Documents\Obsidian Vault` is private: read-only from this repo, and none of its private facts (customer names, money, contacts, account numbers) go into code, commits, PRs or this public repo.
- Skip local vault access where these paths are unavailable. The conversation guidance below still applies, but the nightly job only reads supported sessions on Mason's computer.

## CRX Manager decisions in Codex and Claude

Mason chose the existing nightly capture on 2026-12-20. Leave automatic filing to that job. This rule does not change FarmRx, the schedule, vault permissions or required repository records.

- When a lasting choice genuinely needs Mason, prefer a short plain-chat question for a single decision where allowed. Put the CRX Manager topic, options, recommendation and practical effect in the last assistant text block before his reply. Use plain language and a concrete example. Keep that block under 1,500 characters and avoid intervening status messages.
- The local digest pairs typed replies with preceding text when available. It skips tool results, including card-only answers. Keep required cards, grouped business questions and visual examples. For a lasting choice made only through a card, note the capture gap in the recap. Never ask again just for capture.
- Briefly confirm what Mason chose, why if stated, and what it affects. Distinguish agreement from release. A later recap alone cannot ensure capture. Never infer approval from silence, routine progress or someone else's preference.
- Keep CRX Notes summaries limited to non-sensitive app decisions. General app rules about money are fine. Exclude private business, personal, financial, infrastructure and security details. Respect read-only requests. No automatic closeout writes, index or log updates, vault pushes or job runs. Only report a note as saved after verifying it in CRX Notes.
