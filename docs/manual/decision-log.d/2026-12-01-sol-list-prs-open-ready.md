## 2026-12-01 — Sol-list PRs open ready too, not as drafts

**Decision (Mason, 2026-12-01, in chat, approving a retro's fixes):** "yes do all you recommend". Every PR opens ready, Sol-list PRs included; only an owner hold (`[HOLD FOR MASON]`) opens as a draft. Supersedes the Sol-list part of the 2026-11-02 entry.
**Why:** the draft blocked nothing: the merge gate refuses a Sol-list PR without a clean Sol proof whether or not it was a draft, and the Sol pre-flight already needs an open, ready PR with the Codex App done on its head. Agents may not run `gh pr ready`, so Mason had to click Ready on every database PR.
**What this forbids/implies:** no `--draft` in agent PR instructions (`ship.md` Step 8, the known-issues worker brief). Every merge gate is unchanged. The Windows CI jobs now run from the first push of a Sol-list PR.
