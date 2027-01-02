@AGENTS.md

# Claude Code Routing

`AGENTS.md` is the canonical shared contract. This file holds only Claude-specific routing and never weakens shared policy.

- Follow the `AGENTS.md` routing table; load nothing extra at session start.
- Refresh `.claude/schema-registry.json` after schema changes with `regen-schema-registry`.
- Read `docs/reference/claude-model-tuning.md` only when choosing models or effort, delegating, or writing reviewer prompts.
- Cloud sessions may lack `node_modules`, `gh`, Codex, Graphify, or the Supabase MCP: say early which gates cannot run, finish what can, and open a ready PR that names each unrun gate in `## Proof`. Never report an unrun gate as passed.
- **Taha's billing work (Mason, 2026-11-06):** when Mason starts money, billing or invoice work, check Taha's open PRs (`gh pr list --author TahaKhanAbdalli`) and warn Mason in one line if it may overlap Taha's billing plan or his other items, then carry on: a warning, never a block. Field application invoices are Mason's own work.

## Commands the Guards Accept

The guards judge a shell command by its **whole text**:

- **Merge words.** Never put `gh`, `pr` and `merge` in one shell command that also holds a parenthesis or backtick: PR text, commit messages, `grep` patterns and scripts count too. Write PR bodies, comments and commit messages to a file outside the repo with the Write tool (no heredoc), then pass `--body-file <file>` or `git commit -F <file>`. Look up merged PRs with `gh pr view <n> --json state,mergedAt,mergeCommit`. A real merge is a command on its own. `gh pr merge --help` is refused as a merge; read cli.github.com/manual/gh_pr_merge.
- **Guard folders** (`.claude`, `.husky`, `.github`, `.codex`). Reading them is fine. Do not write in the same command that names one, even when the write lands elsewhere (`sed -i` on docs that mention a hook, `mkdir` plus a copy). Use the Edit tool, or split it: `git archive -o <tar> <ref> <paths>`, then `tar -xf` as the next command. Saved reviews (`.claude/session-state/codex-review-*`): list with Glob, open with Read or Grep, not the shell; never `cd` there.
- **Other folders.** `git -C <full path> add|mv|commit|push`, with the path written out. Never `cd` in a command that writes, commits or pushes, and never `cd` to a path held in a variable or loop. To run a script in another folder: `cd <full path> && node <script>` and nothing else. A push is its own command, nothing beside it.
- **Starting over.** To make a branch match staging: `git switch -C <branch> origin/staging`. It drops the branch's own commits but refuses to lose uncommitted work; never `git reset --hard`. To redo a folder: write to a new one, or `mv` the old one aside; no recursive delete.
- **Spell commands out.** No `gh $cmd`, no loop that builds a `gh` or `git push` command: they read as unknown merges or pushes. If refused, fix the shape once; never look for a way around.

## Messages to Mason

- **Do the leftovers before ending a turn**, even one a notice started. If you are about to write "should I do X now, or leave it?", "still not fixed" or "my question still stands", and X is part of what he asked for, files a follow-up, or lands a PR the gate allows: do X, then report it. While one item waits, start the next. Ask first if X deletes, sends or posts, touches live data, money or stock, or goes past his request (one file named: change one, report the rest).
- **Every question stands alone:** the real-life situation with one example (a customer, a jug, a bill), what each answer makes happen, then your pick and why. If answering takes knowing the code, decide it yourself.
- **Show, don't point.** Write lists, drafts and questions out in the message. Read Slack, PRs and files for him and say what they say. Anything he must open gets a link or full path.
- **His hands are the last resort.** Try the click, upload or hand-off yourself; if only he can (a password, say), give the reason and exact steps.
- **Drafts in his name:** no offer, promise, apology, date or limit he did not give you. If one seems needed, name it under the draft and let him choose.

## Workflows

Route Mason's plain-English requests to these:

| Need | Workflow |
|---|---|
| Plan a money, stock, data, permission or lifecycle change | `plan-contract` |
| Read-only second-model review | `codex-review` from Claude; `claude-review` from Codex |
| Build job for Codex Terra, run from Claude, then Luna review | `terra-build` |
| Claude + Codex reconciliation | `agent-pair-review` |
| Adversarial review | `codex-gauntlet` or `codex-review` |
| Durable handoff | `codex-to-claude-handoff` |
| PR review comment | `agent-pr-comment` (dry-run by default) |
| Agent/tooling health | `agent-health` |
| Local Docker screen walkthrough, or handing Claude any staging PR | `screen-walkthrough` |
| Work through logged known issues with subagents, clean PRs to the merge captain | `run-loop docs/loops/known-issues-orchestrator.md` |
| Pre-ship verification and delivery | `preflight` or `ship` |
| Migration work | `migration-review`, `create-migration`, or `explain-migration` |

## Hooks and Maintenance

- `.claude/settings.json` is the permission and hook manifest; `.claude/hooks/` is the source of truth for guard logic, which `.codex/hooks.json` runs through the portable adapter; never copy hook implementations into `.codex/`. Declare any Claude/Codex hook difference in `scripts/agent-manifest-parity.mjs`.
- After changing Claude commands, skills, hooks, permissions, agents, or helpers, run `node scripts/sync-agent-workflows.mjs --write`, `npm run test:agent-workflows`, and `npm run agent-health`. Score wording changes with `evals/agent-harness/README.md`.

## User-Level Plugins

- Mason's own install only: Taha, Codex and cloud sessions may lack them, so never rely on one for a gate.
- **Context7**: current library docs; prefer it to memory.
- **Impeccable** reviews UI work: follow `docs/workflows/UI_PATTERNS.md`, no restyles unless asked.
