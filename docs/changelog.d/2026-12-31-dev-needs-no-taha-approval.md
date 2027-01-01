## 2026-12-31 - Pull requests into Dev no longer wait for Taha

Rule: `docs/manual/decision-log.d/2026-12-31-dev-needs-no-taha-approval.md`.

- **Merge check** (`pr-merge-guard.mjs`): the Taha lane block now runs for `staging` only. On a pull request into `Dev` it refuses guard files (`devGuardFileProblem` in `taha-lane-lib.mjs`) with a message that says Mason merges them by hand and that no Approve from Taha is needed. A file list that is unreadable, empty or 250 files or longer still refuses.
- **`.github/` changes into `Dev`:** still refused, and the message now names Max's Approve and a person's merge instead of Taha's.
- **`npm run pr-readiness`:** a pull request into `Dev` prints a `GUARD FILES` line instead of the `TAHA LANE` line, and never waits on a `ready-for-taha` label.
- **Asking Taha after a clean Sol** (`taha-ready-after-sol.mjs`): skipped for a pull request into `Dev`.
- **One merge per command:** a merge that shares its command with a change to a pull request is refused, for every branch. Run the edit on its own first.
- **Taha's own work:** a pull request into `Dev` from a `taha/` branch counts as his, whoever opened it, so a person merges it.
- **Not changed:** required checks, the Sol proof, change requests, unanswered teammate comments, Taha's own pull requests, and everything about `staging` and `main`.

A session uses the guards of the folder it started in, so this reaches a folder once it has this commit.
