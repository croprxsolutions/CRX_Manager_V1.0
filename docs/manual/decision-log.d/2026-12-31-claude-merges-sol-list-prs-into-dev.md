## 2026-12-31 — Claude may merge a Sol-list PR into Dev once its Sol proof is clean

**Decision (Mason, 2026-12-31, chat):** asked whether Claude may merge money, stock, database and login PRs into `Dev` itself once Sol reviews count there, with every check passing first, Mason chose "Claude may merge".
**Why:** a person had to merge them only because the Sol proof tool could not review against `Dev` (#4756). It now can, so the merge check itself refuses a missing or outdated Sol review.
**What this forbids/implies:** supersedes the "a person still merges a Sol-list PR" part of the 2026-12-30 entry. Codex still merges nothing. A person still merges a `.github/` change, a catch-up from `staging` and Taha's own PRs, and everything into `staging` and `main`. Taha's or Max's Approve is still needed where it was. A `skip` of a Sol finding still does not work for a PR into `Dev`.
