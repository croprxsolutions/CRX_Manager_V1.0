## 2026-12-23 — New known issues go to GitHub

- Agents and people now record a new problem as a GitHub issue, not as a file in `docs/manual/known-issues.d/` ([decision](../manual/decision-log.d/2026-12-23-open-work-lives-in-github-issues.md)).
- `npm run known-issues-queue` and the known-issues worker loop read open issues labelled `fix soon`. When unsure they still skip.
- No guard changed. The follow-ups check already accepts an issue number.
- **Replaced 2026-12-31:** do not file issues or run the loop. See `2026-12-31-findings-go-to-private-list.md`.
