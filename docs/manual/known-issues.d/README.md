# `docs/manual/known-issues.d/` is closed to new entries

Since 2026-12-23 a new known issue is a **GitHub issue**, not a file here (Mason, 2026-12-22;
[decision](../decision-log.d/2026-12-23-open-work-lives-in-github-issues.md)).

- **Search first:** `gh issue list --state open --search "<words>"`.
- **Create:** `gh issue create`, in plain English, with one `topic:` label. Add `fix soon` for wrong
  money, stock, customer data, permissions or legal spray records. Add `not now` only for something
  cosmetic, rare or nice to have, never for those.
- **This repo is public.** No customer names, dollar amounts or private notes. Never describe how to
  use an unfixed security or permission hole: tell Mason privately instead.
- **Close it** once the fix is live. The fixing PR says `Part of #<issue>`.

The entries still in this folder are being moved to issues and then removed. `README.md` is never
read as an entry.
