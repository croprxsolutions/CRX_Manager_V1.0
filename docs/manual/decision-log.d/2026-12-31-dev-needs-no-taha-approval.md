## 2026-12-31 — A pull request into Dev needs no approval from Taha, and Claude merges it once the gates pass

**Decision (Mason, 2026-12-31, chat):** "we dont need taha review, deve environment we need no approval it is ours". Asked whether to open a pull request so the merge check stops asking for Taha on `Dev`, he said "yes fix guard in fresh session", and then: "also need to figure out why you cant merge, we need to give claude full authoriy to merge by itself into dev environment".
**Why:** Max gave `Dev` to Mason on 2026-12-24 with no approval needed from Taha or Max's team (`2026-12-30-all-agent-work-goes-to-dev.md`), but the merge check still treated it like `staging`.
**What this forbids/implies:**

- On a pull request into `Dev`, nothing asks for or waits on Taha: no Approve, no `taha override` code, no review request, no `ready-for-taha` label from an agent's computer, no 4-hour hold. This supersedes the "Taha's areas keep the same gates as staging" answer of 2026-12-27 and the Approve line in `2026-12-31-claude-merges-sol-list-prs-into-dev.md`, for `Dev` only.
- Claude merges app, database, money, stock and login pull requests into `Dev` itself once every check and review gate passes.
- Guard files (hooks, hook settings, `.husky/` and the live-apply script) also need no Approve from Taha, but Mason merges those pull requests by hand, so an agent never lands a change to its own guards. This line, the `.github/` line and the catch-up line below are the merge captain's reading, not Mason's words; he is being told about them.
- A `.github/` change still needs Max's Approve and a person's merge. Taha's own pull requests and a catch-up from `staging` stay a person's merge. Codex still merges nothing.
- `staging` and `main` are unchanged: no agent merges there, and every Taha rule stays.
