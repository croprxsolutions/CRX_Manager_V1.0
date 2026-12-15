# Cloud 84 • CRX Manager staging fixes

## Driver

Mason requested blind Codex reviews for the 84 groups, starting with ten. Run only when assigned. Read [ship](../../.claude/commands/ship.md), [collaboration](../workflows/AGENT_COLLABORATION.md) and the current contract first. Use one GPT-6.3 Astra High coordinator and up to three concurrent subagents total. Use fresh contexts for reviewers, never a fork of the builder's conversation. The coordinator owns the ledger, evidence and handoffs. Every completed assignment frees a slot for an eligible review or the next disjoint investigation. No background scheduler.

## Scope before assigning, publishing and landing

Use the policy and register from freshly fetched **origin/staging**, never a candidate's copy. Start campaign work only once this procedure has landed. Verify all of these conditions independently.

- Mason's authorized Codex Cloud task, upstream `croprxsolutions/CRX_Manager_V1.0`, new Codex-only feature branch `codex/b84-<lead>` from current staging, PR by `masonwells1` in that repo targeting `staging`. Use one lead from the register, an optional descriptive suffix after a hyphen, and record every included issue. Before opening, verify the intended author and destination. Recheck actual GitHub metadata after opening and immediately before merge.
- Verify the original issue scope, decisions, GitHub activity and full diff including both sides of renames. Each change must be necessary to the registered application fix, its tests, migration, rollback or related documentation. A branch name, label, issue reference or self-reported verdict alone never qualifies. Exclude policy, review tooling, hooks, CI, deployment configuration, unrelated work, unknown authorship and any change to this procedure.
- No release, hotfix, back-merge, production target, outside contributor, Taha PR, current or former Mason hold or mixed-author branch. Respect every ownership, plan, approval and release freeze requirement. A missing fact or changed scope stops this route. Leave other work under its original rules. Never start a Claude session from this mission. A required non-Codex action parks the campaign item.

## Granularity

One independently reversible correction per PR. Record each ticket separately even where one cause explains several reports. Treat the first row as intake priority. Check all ten before expanding. Verify the rest in order, passing blocked items only after recording the blocker, responsible party and next trigger. Recheck overlaps before any write and push. Do not reopen a settled business choice.

Each comma-separated entry is a group. The first number is the lead. Slashes join related reports.

| Order | Issue groups |
| --- | --- |
| 1–10 | 3874, 3698, 3963/3806/3269, 3922, 3840, 3838, 3801, 3700, 3960, 3792 |
| 11–20 | 3591/3599, 3958, 3597/3606, 3598, 3588/3615, 3894/3852/3733, 3956/3891/3845/3614/3732, 3893/3646/3617, 3892/3616/3645/3504, 3846 |
| 21–30 | 3853/3848, 3957/3933/3605/3586, 3863, 3950, 3953, 3952, 3951, 3861, 3731, 3755/3756 |
| 31–40 | 3932, 3926/2261, 3831/3832/3753, 3654, 3677/3931, 3847, 3949, 3699, 3701, 3581 |
| 41–50 | 3966, 3921, 3967, 3929, 3925, 3713, 3706, 3859, 3858, 3807 |
| 51–60 | 3482/3449, 3483, 3250, 3492, 3491, 3094, 2931, 3046, 3612, 3839/3782 |
| 61–70 | 3901, 3918, 3765, 3764, 3783, 3773, 3767/3775, 3762, 3758, 3757 |
| 71–80 | 3759, 3763, 3904/3784, 3475, 3474, 3375, 3376, 3903/3817, 3793/3896, 3795 |
| 81–84 | 3085, 3842, 3834, 3835 |

## Worktree

Use a clean, isolated cloud checkout per writer on the exact fetched staging base. Record the real path, branch, owner and SHA. Confirm the selected host supports the repository rules, required tools, Git hooks, workspace isolation, real model identities and independent review captures. If the checkout is dirty or occupied, preserve it and restart in a fresh isolated cloud task on current staging. Never relocate a local worktree. Do not rely on the desktop checkout, a default branch or a previously prepared snapshot. No secrets in prompts or artifacts. If isolation or a required tool is unavailable, park the affected step.

Claim the actual files, fixtures, contracts and test resources before writing. Serialize shared screens, databases, migrations and landings. Begin independent reproduction with 3698, 3922 and 3792 if free. Check payment work before 3874. Pair report checks 3840 and 3838. Keep 3700 with the field invoice owner and coordinate 3963 with existing completion work. Use Luna xhigh for routine builds and Sol xhigh for complex changes per [model tuning](../reference/codex-model-tuning.md).

## Verification loop

1. Refresh issue status, ownership, existing PRs and accepted constraints. Observe the failure on unchanged staging with invented inputs and a passing control. Distinguish an already fixed case from insufficient evidence. Avoid speculative fixes.
2. For risky changes follow [plan-contract](../../.claude/commands/plan-contract.md) in full. In Step 3 give the same cold packet and prompt to a fresh GPT-6.3 Astra High reviewer, or GPT-6.2 Sol High if Astra authored the plan. Require a different model from the plan author. Retain the original findings, evidence, business decisions and recheck limit. An incomplete challenge stops implementation.
3. Demonstrate the regression before and after the smallest correction. Repeat the control. Verify the real path, including persisted rows, errors, retries and totals as applicable. Preserve rollback. Run ship checks, including all applicable independent specialist reviews from the required isolated read-only parent.
4. Run the workflow checks below when ship Step 3 requires them. Retain Luna, Terra, independent Sol on the computer for listed files, GitHub review, claim, CI and all other proof requirements. Only the real trusted wrappers can produce their evidence. A cloud opinion is never a Sol receipt. If proof cannot be produced, stop before the step that needs it.
5. The Codex owner handles CI and review replies on the original branch. Do not route to a Claude watcher. A handoff needs release of the prior claim and confirmed acceptance by one authorized Codex lander who can inspect the original evidence. Never transfer a live action.

### Staging workflow review

**Host prerequisite.** The current staging helper uses [Windows Credential Manager on Mason's computer](../../scripts/lib/supabase-credential.mjs). A cloud-only task that needs it must park here unless a separately authorized, reviewed staging-only capability becomes available under the trusted policy. Never copy credentials, dispatch to a desktop without authorization, query production or substitute synthetic evidence for required database reads. Park any plan dependent on unavailable live evidence before implementation.

Confirm before dispatch that the parent **and each reviewer** lack all production access and write-capable connectors. The Claude lock hook alone does not isolate Codex. Require evidence of that restriction for each actual session. Allow the trusted helper's staging lock maintenance only, including refresh on reads. Reviewers must have no source or database write capability. If the host cannot isolate these operations, park.

Use [review-workflow](../../.claude/commands/review-workflow.md) with staging as the sole target. Replace only the Claude runtime and its project-root check with verified Codex Cloud sessions rooted in the dedicated review checkout. Pin the clean review source checkout to the exact candidate head. Use trusted staging tools and instructions, and read candidate code only as data. Bind the fresh map and each layer and skeptic result to that head and staging database target. Confirm the clean revision before and after each run. Discard all workflow evidence on a changed head or target. Keep Step 0 with the isolation below, ground rules, fixed staging helper, layer prompts, result schemas, severity treatment and synthesis from the trusted [workflow](../../.claude/workflows/review-workflow.js). Never use a production connector.

For Step 0 use a separate disposable copy of the exact candidate tree. From that copy run Node on the trusted staging checkout’s absolute `scripts/generate-workflow-map.mjs` path. Never execute the candidate package script. Allow only the generated `docs/app-workflow-map.html` output to differ. Verify every other input is unchanged and preserve the map hash, output and revision. Replace every reference to the tracked map in the layer and skeptic prompts with the absolute read-only path of this generated copy. Every reviewer must verify and report its SHA-256 before use. Reject a stale path, missing hash or mismatch. Never stage the generated file for review.

Replace every relative staging-helper invocation with the absolute path of the fixed helper in one dedicated trusted staging checkout. The helper resolves its lock relative to its own script. The coordinator and every reviewer must use that same helper and lock, independently of the candidate source directory. Never run candidate tooling. Keep the trusted lock directory available only for the documented helper operations. Refuse concurrent owners or any unverified lock.

Wait for staging database runs to finish. Require each layer and skeptic to capture the same applied revision and relevant definition fingerprints before and after its reads. Recheck after all waves and before landing. A changed schema, active apply, missing capture or inconsistent fingerprint invalidates the workflow review. Repeat on a stable schema. Distinguish the staging baseline from the proposed schema. If behavior depends on unapplied migrations, also verify the candidate against an authorized isolated test database with those migrations applied and proof of its revision. Never infer candidate behavior from a staging marker or apply to staging manually. Missing proof parks the change. After merge require the normal staging database run and verify against the actual applied schema.

The coordinator confirms the checkout, acquires its own staging lock, verifies the staging ref, retains each actual query result privately and releases its own lock in cleanup even on failure. Require a successful staging read with the expected marker from **each** layer and substantive evidence for each claim. A connectivity probe alone proves no business behavior. Use separate fresh read-only Sol High sessions for graph connections, lifecycle reconciliation, cross-entity flows and invariants, in waves of at most three. Do not share findings between layers.

Give every BLOCKER or HIGH to **two** fresh independent Sol High skeptics. Each checks the source and runs its own staging reads. Preserve both votes and evidence. An absent, malformed or inconclusive vote makes the finding UNVERIFIED and blocks progress. With two complete votes, either VERIFIED confirms the finding. Only two REFUTED votes disprove it. Missing isolation, malformed findings, failed evidence or incomplete layers block progress. Keep partial findings and all MED/LOW items. Follow ship for disposition and rechecks.

## Delivery gate

Follow the [blind final review and replay in ship](../../.claude/commands/ship.md#blind-final-review-for-staging). Keep all ship approvals and the pinned staging merge. No direct protected pushes, production access, live dry runs, applies, deployments, data deletion or permission changes. No campaign work may go to a Claude watcher. For a Taha wait, record the actual deadline and responsible Codex owner instead of the watcher or Claude Monitor handoff. Resume on the authorized Codex task’s next wake after expiry or a qualifying approval. Without a wake the item stays parked. Recheck the hold, scope, claims and all evidence before landing. No timer or early merge.

## Definition of done

Record every issue with its owner, revision, proof, review status and next action in a private ledger. Only count a fix delivered after the pinned merge, ship Step 8 verification and direct observation of the corrected behavior on the deployed staging revision. Without authorized access or observed behavior keep it merged awaiting verification even if deployment checks pass. Distinguish already fixed with evidence, unconfirmed, parked, open PR and merged awaiting verification. Checkpoint at every transition and stop immediately on a hold. The mission ends when all reports are accounted for. Any unresolved work remains visible as incomplete. To retire the route, stop assignments and retire campaign routing by reviewed policy change. Preserve ship’s general staging pair and replay. Outstanding branches must requalify under the effective rules.
