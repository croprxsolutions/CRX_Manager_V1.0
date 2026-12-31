## 2026-12-31 — New bugs go to a private list, not to GitHub issues

- At Max's request, the [project board](https://github.com/orgs/croprxsolutions/projects/1) is the only place for active bugs and tasks. Agents create no board tasks and no issues; they add findings to Mason's private list, which Mason sends to Max weekly ([decision](../manual/decision-log.d/2026-12-23-open-work-lives-in-github-issues.md)).
- The known-issues worker loop is off, and `npm run known-issues-queue` only says so.
- Guard messages that told agents to write a `known-issues.d` file now name the list. What any guard blocks is unchanged. The Follow-ups parser also accepts the list as a home.

- Review fixes: the Follow-ups parser no longer counts a line that says an item is not on the list, and one older "each with its issue" instruction now says "each with its home".
- Second review fixes: the two reviewer charters now send unchanged-code findings to the private list, and the stop reminder says where a new bug goes.
- The close-out also checks that an older known-issues.d home exists.
- PR comments: the list wording is accepted more naturally while denials are still refused; the stop reminder pairs each file with its own description; the review brief names the list.
- Final review fixes: the gauntlet audit sends new findings to the list, the search instructions include older notes and the board, and the migration guard message points to the list too.
