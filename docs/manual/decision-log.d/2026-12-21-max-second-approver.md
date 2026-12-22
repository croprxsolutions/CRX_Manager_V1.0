## 2026-12-21 — Max is the second approver beside Taha

**Decision (Mason, 2026-12-21):** Max (`kalin-mv`) may give the `Ready to merge: <sha>` go-ahead for a live database change, and may approve pull requests that change the safety rules (hooks, guards, `.github/`). Taha keeps both.
**Why:** both checks accepted only Taha's account, so live database changes and guard changes would have had no human approver after he leaves around New Year.
**What this forbids/implies:** Max's Approve counts only on the exact head, only when the PR touches none of Taha's areas, and never over Taha's standing Request changes. The 4-hour hold, the `taha-unavailable` and `hotfix-backport` labels and Taha's areas stay his until the Taha rules are removed after his final release. Sol, green checks, apply proofs and the destructive-migration approval are unchanged. The lane block's own files are still merged by hand.
