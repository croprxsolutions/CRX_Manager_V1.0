# Branch cleanup: record and preservation plan (2026-12-23)

Follows the review request in `2026-12-23-branch-cleanup-codex-review.md`.

**Codex review, as reported by Mason:** `gpt-6.2-sol` at high effort, 19 commits verified against `origin/staging` `3b63191458ad159cf7718e2b4454d6e63036d160`. Result: 15 DELETE, 4 HOLD.

**Status: DONE.** All 15 approved branches were deleted on 2026-12-23 from Mason's computer, after a cloud session was refused with HTTP 403. None were skipped. Remote branches went from 66 to 51.

A separate check from the cloud session afterwards found all 15 gone, no other branch missing, and all 11 GitHub recovery copies at the listed commits. `main`, `staging`, `release/next`, the 13 `taha/` branches and the four HOLD branches were still there, with the HOLD branches at their recorded commits.

## Deleted branches

Just before deletion, all 15 matched the reviewed commit, had no open PR and had no local worktree with uncommitted or active work.

**Recovery** is where the exact commit can still be found. `refs/pull/N/head` is GitHub's own copy from the old PR.

| Branch | Commit | Recovery |
|---|---|---|
| `codex/4045-discount-confirmation` | `ddc240842ac28831048ac03546cc603adc1e0c70` | `refs/pull/4252/head` |
| `codex/4053-check-display` | `e40c36f38a5ea1107ea1a17f45d8bf3e614d1f62` | `refs/pull/4255/head` |
| `codex/4056-allocation-entry` | `b152276fe366370c343eb46740157ee142b21ba0` | `refs/pull/4216/head` |
| `codex/4063-undo-focus` | `e37e595e17f7f658de53c3746e71d11efd74c3a5` | `refs/pull/4228/head` |
| `codex/4205-partial-focus` | `274044de666e14ecc3744871d085ab0fe555784f` | `refs/pull/4238/head` |
| `codex/4207-check-receipt` | `e5a43dc28d463749b577bcdf9b93a11a2c5ab303` | `refs/pull/4245/head` |
| `codex/4236-match-during-search` | `ba95bacb4e8259bae58bde52cb13f9c2dcd0ebfe` | `refs/pull/4253/head` |
| `codex/4251-payment-limit` | `50d58f235a370e272998e1d6788ae63cc1f85533` | `refs/pull/4269/head` |
| `codex/4254-payoff-cents` | `435ccc19d198695027f4f49f81a2943d2485e305` | `refs/pull/4260/head` |
| `codex/4258-invoice-discount-warning` | `fd4b7e88d80c7ab5da5020107157b83d460c8bb7` | `refs/pull/4270/head` |
| `claude/next-work-1220` | `c867e901de35463997e8bdc964bf0e4dfc3f2452` | `refs/pull/4198/head` |
| `claude/dispatch-db-fixes` | `acb2484232b1162172fe745806d31b40ff3a39f2` | backup file |
| `ki/gh-2921-delivery-edit` | `847a1284eb6c9247e79c7b564b5a7e66467a33ad` | backup file |
| `parked/2026-12-06/rate-check-size-label-max` | `019e7628e49dd0a2b35975f3d37a08a0bb3ef924` | backup file |
| `fix/gh-2952-part2-epa-clear-trigger` | `c4b7a04803d86ff5fbbf55f774cae1454821f737` | backup file |

There are two separately made backup files, neither of them in this repo:

- Mason's Google Drive: `crx-four-branch-backup-2026-12-23.bundle`, SHA-256 `24cf9ffeef5a84d8087344fbb3cdbf4b42ff0d8fee49e10faf68aade92116e76`. The original was tested by restoring all four commits into a fresh copy. The uploaded copy was checked by size only.
- Mason's computer: `C:\CRX_Backups\2026-12-23-four-branches\crx-four-branch-backup-local-2026-12-23.bundle`, SHA-256 `a3ede6a78fea9dc51275b37d2e599c424c04527cb69c125c9aeb5c1945f648c1`. The session there reported that `git bundle verify` passed and that it lists the four exact commits.

Archive tags were tried first and none reached GitHub. The pre-push guard refused three (their old code fails today's code-health check), and GitHub refused the fourth with the same 403. The guard was not bypassed.

## How it was deleted

One normal `git push origin --delete`, with no force-push and no guard bypass. Local branches and worktrees, app code, the database, production and permissions were not changed.

## Preservation plan for the four HOLD branches

Nothing here revives an abandoned fix. Each branch can be retired once its items are saved in staging and checked.

### 1. `claude/field22-taha-meds` (`d00f70842e3d24500e9c05add2492552a0c5c46b`)

| Rescue | Where it belongs |
|---|---|
| The check that every named extra field has an active pass can satisfy itself, so it never fails | An issue, or a new `docs/manual/known-issues.d/` note, after rechecking it on current staging |
| A pass has one gallons-per-acre rate even when it sprays two tanks, and correcting it is a whole-pass edit | The same note |
| Yard top-up test cases that still match today's rules | `scripts/smoke/prove-field-work-entries-real-schema.mjs`, rewritten for current behaviour |

**Source:** `docs/manual/known-issues.d/2026-12-05-field-2.2-close-check-gaps.md` on the branch. Codex reports that its other two gaps (zero-acre planned field, empty product list) were addressed by #4479, which has merged.

**Retire:** both migrations, including the 5% refusal rule that flagging replaced. Mason's later decision to block additions after mixing stands.

### 2. `claude/lane-c3-completion-lock-order` (`c2eef765d311c231a547bbb636667cb4a6434268`)

| Rescue | Where it belongs |
|---|---|
| The database race test, `scripts/smoke/prove-one-lock-order-real-schema.mjs` | The same path in staging, after it runs against the current schema |
| The proposed rule that a follow-up delivery needs a live, completed source delivery | Its own issue. It changes behaviour, so it needs Mason's answer first |

**Retire:** the lock-order change (#2190, closed as not planned).

### 3. `claude/offline-job-lock-no-key` (`0fba27d6c7579c357e0f7878b45bf88440cc9925`)

| Rescue | Where it belongs |
|---|---|
| The simultaneous-completion test, `scripts/smoke/prove-offline-job-lock-no-key-update-real-schema.mjs` | The same path in staging, changed to test current behaviour without the migration |
| The review findings and the reason it was parked | A short note linked from #2257, taken from the branch's contract |
| The rollback script | Referenced in that note only. It is useful only with the migration |

**Retire:** migration `20270225120000_offline_job_lock_no_key_update.sql`. It has a known lock flaw and must not ship.

### 4. `fix/main-folder-auto-sync-staging` (`f541ac769fe80db3ac9eac317b409d97e4641a72`)

| Rescue | Where it belongs |
|---|---|
| The warning when the main checkout is behind `origin/staging` | `.claude/hooks/session-staleness.mjs`, in a small new PR rebuilt on current code |
| Its tests | `.claude/hooks/session-staleness.test.mjs` |
| Mason's 2026-11-22 decision: warn only, never update automatically | `docs/manual/decision-log.d/` |

**Retire:** the whole branch once that PR lands. This is the best one to do first: it is small, and Codex found the main checkout five commits behind staging during its review.
