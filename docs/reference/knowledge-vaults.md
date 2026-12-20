# Knowledge vaults

Routed from `AGENTS.md` (Start and Route › research, app history and asking Mason to decide; Knowledge Vaults).

- Business context (customers, suppliers, past decisions, the "why") lives in Mason's Obsidian vaults, not in this repo. Read the vault's `index.md` first, then the notes it points to. Code, migrations and live data win over notes.
- `C:\Users\mason\Documents\CRX Notes` (`croprxsolutions/crx-notes`) is the shared CRX app-knowledge vault. Its `CLAUDE.md` holds the Ingest/Query/Lint workflows; never bypass its privacy guard.
- `C:\Users\mason\Documents\Obsidian Vault` is private: read-only from this repo, and none of its private facts (customer names, money, contacts, account numbers) go into code, commits, PRs or this public repo.
- Skip local vault access where these paths are unavailable. The conversation guidance below still applies, but the nightly conversation digest covers eligible local Claude Code and interactive Codex desktop or CLI chats on Mason's computer. Slack is a separate source. Flag any known capture gap in the recap, including remote sessions.

## CRX Manager decisions in Codex and Claude

Mason chose the existing nightly capture on 2026-12-20. Leave automatic filing to that job. Check `docs/manual/DECISION_LOG.md` and `decision-log.d/` for settled project choices. This rule does not change FarmRx, the schedule, vault permissions or required repository records.

- When a lasting choice genuinely needs Mason, keep only one plain-chat decision pending at a time. Prefer plain text for a single choice unless a card is required. Put the CRX Manager topic, options, recommendation and practical effect in the last assistant text block before his reply. Use plain language and a concrete example. End the reply with that choice and avoid intervening status messages. Only the last 1,500 characters of that block can be retained.
- The local digest pairs typed replies with preceding text when available. It skips tool results, including card-only answers. Keep required cards, group multiple business questions on one card and include a mockup for visual choices. For a lasting choice made only through a card, flag the gap in the recap. During authorized project changes, record the non-sensitive decision and reason in `docs/manual/decision-log.d/` with the change, checking for an existing entry first. Omit PR numbers from these routine entries. Only an explicit response to a review stop belongs in its separate approval process. If read-only or unsafe to record, say it remains unfiled. Never ask again just for capture.
- Briefly confirm what Mason chose, why if stated, and what it affects. Report implementation and deployment status separately. Agreement alone grants no merge, live apply or release approval. A later recap alone cannot ensure capture. Never infer approval from silence, routine progress or someone else's preference.
- Keep CRX Notes summaries limited to non-sensitive app decisions. General app rules about money are fine. Exclude private business, personal, financial, infrastructure and security details. Respect read-only requests. Do not automatically write to the vault, update its index or log, push it or trigger the job at closeout. Explicitly requested notes still follow the vault workflow. Only report a note as saved after verifying it in CRX Notes.
