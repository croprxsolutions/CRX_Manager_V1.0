#!/usr/bin/env node
// PreToolUse(Bash) guard: block a push to main whose diff touches migrations /
// edge-functions / money-RLS code unless a fresh independent Codex verdict was
// recorded THIS session. This turns Mason's recurring "has codex reviewed all of
// these?" into a gate, not a hope. Non-risky pushes pass (auto-push stays intact).
//
// Proof: .claude/session-state/codex-review-<sha>.json with
//   { "codex_ran": true, "verdict": "clean", "head_sha": "<HEAD>", "timestamp": "<ISO>" }
// written by the /codex-review skill after the headless codex CLI returns.
//
// Non-pushes and ordinary non-production pushes pass. Ambiguous push context,
// force intent, and broad multi-ref modes fail closed.

import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  ALL_CONTENT_MAX_BYTES,
  MAIN_REF,
  allContentDiffArgs,
  allContentIsRisky,
  changedFilesArgs,
  contentDiffArgs,
  contentIsRisky,
  describeRiskyContent,
  expandNestedCommands,
  gitPushCwd,
  isGitPush,
  mainPushSource,
  nestedTooDeepDenial,
  proofValid,
  pushContextIsAmbiguous,
  pushIsForced,
  pushRewriteHint,
  pushUsesBulkMode,
  shellSegments,
  environmentSelectsDifferentRepo,
  destinationLooksLikeUrl,
  pushDestinationToken,
  repoIsGuardedApp,
  urlIsGuardedApp,
  riskyFiles,
  pushParseCostExceeded,
  PUSH_PARSE_COST_BUDGET,
  MAX_INSPECTABLE_COMMAND_LENGTH,
  MAX_HOOK_INPUT_LENGTH,
  readHookInputBounded,
  fileNameForMessage,
  sanitizeForMessage,
  splitChangedFiles,
} from "./codex-push-lib.mjs";
import { claimOrRefuse, claimsFileFor } from "./pr-claim-lib.mjs";

function passthrough() { process.exit(0); }               // emit nothing → normal flow (git push is allow-listed)
function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  process.exit(0);
}

let payload;
const input = await readHookInputBounded();
if (input.failed) {
  // An unread tool call is an uninspected one: refuse it rather than allow it.
  deny(`CODEX GATE: this tool call's hook input could not be read (${sanitizeForMessage(input.failed)}), so it is refused. Retry the command; if this repeats, the hook's input pipe is broken.`);
}
// Measured while reading, before decoding: JSON.parse on an unbounded input is
// itself a way to outrun the hook limit, and a killed hook allows the command.
if (input.tooLarge) {
  deny(`CODEX GATE: this tool call is too large to inspect safely (its hook input is over ${MAX_HOOK_INPUT_LENGTH.toLocaleString("en-US")} bytes). A guard that runs out of time lets the command through, so it is refused instead. Split it into smaller commands, or move long text into a file.`);
}
const rawInput = input.text;
try { payload = JSON.parse(rawInput); } catch { passthrough(); }

const cmd = String(payload?.tool_input?.command || "");
// First, before any parser: a hook killed at its time limit allows the command.
if (pushParseCostExceeded(cmd)) {
  deny(`CODEX GATE: this command is too large to inspect safely (it is over ${MAX_INSPECTABLE_COMMAND_LENGTH.toLocaleString("en-US")} characters, or its \`git\` count times its length is over ${PUSH_PARSE_COST_BUDGET.toLocaleString("en-US")}). A guard that runs out of time lets the command through, so it is refused instead. Split it into smaller commands, or move long text into a file.`);
}
// A push handed to another program as one argument — `bash -c "git push …"`,
// `cmd /c "…"`, `pwsh -Command "…"`, `pwsh -EncodedCommand <base64>`, `eval`,
// or `Invoke-Expression`/`Start-Process` — is text the parsers below do not read
// as a push; the base64 form in particular passed this guard untouched (measured
// on PR #630's head, 2026-09-24). An agent never needs that shape to push, so it
// is refused rather than analysed.
// A hook that throws emits no decision, and that ALLOWS — so an unexpected
// failure here denies instead of skipping every check below.
let nestedCommands;
try {
  nestedCommands = expandNestedCommands(cmd, { grouping: false });
} catch (error) {
  deny(`CODEX GATE: could not unwrap the commands nested in this one, so it is denied (fail closed). ${error?.message || error}`);
}
if (nestedCommands.tooDeep) deny(nestedTooDeepDenial("CODEX GATE"));
if (nestedCommands.commands.some((inner) => isGitPush(inner))) {
  deny("CODEX GATE: this command runs a git push inside another shell or an evaluator (bash -c, cmd /c, pwsh -Command or -EncodedCommand, eval, Invoke-Expression, Start-Process). The review gate reads the outer command's text, so it cannot prove where a push carried that way would go. Run the push as its own plain command: `git -C <repo> push <remote> <refspec>`.");
}
// Landing claim (pr-claim-lib.mjs, fail open): a Sol run claims its branch, and a
// second session's Sol run on a branch another session is landing is refused.
let segmentsForClaim = [];
try { segmentsForClaim = shellSegments(cmd); } catch { /* fail open; the push checks below parse it themselves */ }
// All Git commands together stop 7 s after this process started, well inside the hook's 15 s: a hook killed
// at its limit allows the push, while a Git command that fails in the push checks refuses it.
const GIT_DEADLINE_MS = 7_000;
for (const segment of segmentsForClaim) {
  if (performance.now() > GIT_DEADLINE_MS) break; // fail open here; the push checks below then refuse a push
  const run = segment.match(/^\s*node(?:\.exe)?(?:\s+-\S+)*\s+("?)([^\s"]*write-codex-push-proof\.mjs)\1(.*)$/i);
  // A directory change in the command could point the run at another checkout: skip (fail open).
  if (!run || /--dry-run|--help|(?:^|\s)-h\b/.test(run[3]) || /\b(?:cd|pushd|Set-Location|sl)\b/i.test(cmd)) continue;
  let refusal = "";
  try {
    // The proof script reviews its working directory (resolveRepoRoot(process.cwd())), wherever the script file lives.
    const dir = path.resolve(payload?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd());
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    refusal = claimOrRefuse({ file: claimsFileFor(dir), branch, sessionId: payload?.session_id, action: "Sol review", cwd: dir });
  } catch { /* fail open */ }
  if (refusal) deny(refusal);
}
if (!isGitPush(cmd)) passthrough();
if (pushContextIsAmbiguous(cmd)) {
  deny(`CODEX GATE: directory-changing or GIT_DIR/GIT_WORK_TREE-prefixed pushes cannot be bound safely to the inspected worktree. Use \`git -C <repo> push\`.${pushRewriteHint(cmd)}`);
}
// Claude's shell cwd can persist across tool calls. The hook payload's cwd is
// therefore the authoritative repository context for this specific push; the
// session-wide CLAUDE_PROJECT_DIR is only a fallback.
const projectDir = path.resolve(
  payload?.cwd || payload?.tool_input?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd(),
);
// Reads Git objects and their history as they are stored. `asPushed` keeps the shell's own
// settings: only for naming the commit a push will send, so the guard judges that same commit.
function git(args, cwd, { asPushed = false, maxBuffer = 1024 * 1024 } = {}) {
  const left = Math.floor(GIT_DEADLINE_MS - performance.now());
  if (left <= 0) throw new Error("this command takes too long to inspect; push one branch at a time");
  const env = { ...process.env, ...(asPushed ? {} : { GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "/dev/null" }) };
  // Windows ignores the case of these names.
  for (const key of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|PREFIX|DIFF_OPTS)$/i.test(key)) delete env[key];
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: Math.min(5000, left),
    maxBuffer,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

// An inherited GIT_DIR or GIT_WORK_TREE sends the push to one repository while every lookup below reads
// another — the `git()` helper strips exactly these variables so it sees the real
// checkout, which is precisely what makes the two disagree (Codex's twenty-second
// 2026-07-30 review). Stripping them for our own reads is right; continuing as if
// the push would do the same is not.
const inheritedSelectors = environmentSelectsDifferentRepo(process.env);
if (inheritedSelectors.length > 0) {
  deny(`CODEX GATE: this shell already selects a different repository (${inheritedSelectors.join(", ")}), so the push would act on that repository while this guard inspects the working directory's own checkout. Unset them and use \`git -C <repo> push\`.`);
}
// Inspect every push in a chained/multiline command. A harmless first push must
// not hide a later main-bound push. Single `|` splits too (Codex round-4):
// both sides of a pipeline execute.
// Quote-aware, so a separator inside a quoted value cannot manufacture a phantom
// segment boundary (Codex round 9).
const pushCommands = shellSegments(cmd)
  .map((segment) => segment.trim())
  .filter((segment) => isGitPush(segment));

for (const pushCmd of pushCommands) {
  if (/--git-dir|--work-tree/i.test(pushCmd)) {
    deny("CODEX GATE: pushes using explicit --git-dir/--work-tree contexts are denied because the guard cannot safely bind them to the inspected worktree. Use `git -C <repo> push` instead.");
  }
  if (pushUsesBulkMode(pushCmd)) {
    deny("CODEX GATE: bulk push modes (`--all`/`--branches`/`--mirror`/`--prune`) can alter multiple remote refs and are always blocked. Push one explicit branch/refspec instead.");
  }
  if (pushIsForced(pushCmd)) {
    deny("CODEX GATE: force-pushing any branch rewrites shared history and requires Mason's explicit approval. Use a normal push or a compensating commit.");
  }

  const pushRepoDir = gitPushCwd(pushCmd, projectDir, cmd);
  // Checked first: Node reports a missing cwd as `spawnSync git ENOENT`, which
  // read as "git is not installed" and hid the real problem.
  let isFolder = false;
  try { isFolder = statSync(pushRepoDir).isDirectory(); } catch { /* missing */ }
  if (!isFolder) {
    deny(`CODEX GATE: this push runs in ${sanitizeForMessage(pushRepoDir, 200)}, which is not an existing folder (or is written with a shell variable the guard cannot read), so it cannot be bound to a repository and is denied. Use \`git -C <existing repo folder> push\`.`);
  }
  let branch = "";
  try {
    branch = git(["rev-parse", "--abbrev-ref", "HEAD"], pushRepoDir);
  } catch (error) {
    deny(`CODEX GATE: could not determine the repository/branch selected by this push, so it is denied. ${error?.message || error}`);
  }

  // Ordinary pushes take no landing claim (Mason, 2026-11-23): only a Sol run and
  // a merge claim a branch, so a hand-off or a fix push never trips over it.
  const srcRef = mainPushSource(pushCmd, branch);
  if (!srcRef) continue;
  if (srcRef === "DELETE") {
    deny("CODEX GATE: `git push origin :main` DELETES the production main branch. Never do this. If a bad commit landed, use the /rollback runbook (compensating commit / Vercel promote-previous) instead.");
  }

  // Everything above here (force-push, bulk modes, deleting main) is destructive
  // in ANY repository and stays global. What follows is the risky-file / Codex
  // proof gate, and that one is specific to the CRX Manager production app: it
  // reasons about supabase migrations, RLS policies, and money code that only
  // exist here. On 2026-07-29 it blocked a snapshot push to the private
  // masonwells1/CRX_Backups repo because a MARKDOWN NOTE was named
  // `project_policy-grantee-disk-vs-live-drift.md` and the path pattern
  // `/policy|grant/i` is unanchored. Scope the gate to the app repo rather than
  // loosening the patterns, so its strength here is unchanged.
  //
  // "Is this the app repo?" is answered twice and the gate fires if either says
  // yes. Codex's 2026-07-30 pre-push review found that asking only about the
  // checkout's configured remotes is a bypass: `git push
  // git@github.com:masonwells1/CRX_Manager_V1.0.git HEAD:main` writes straight
  // to production from a checkout whose configured remote is something else.
  // So: (1) resolve the push's ACTUAL destination URL, and (2) keep the
  // configured-remotes check as a second line of defence. Both fail CLOSED.
  let destinationUrls = [];
  try {
    const destinationToken = pushDestinationToken(pushCmd);
    if (destinationToken && destinationLooksLikeUrl(destinationToken)) {
      destinationUrls = [destinationToken];
    } else {
      // No destination named → git resolves its own default, in this order.
      const config = (key) => { try { return git(["config", "--get", key], pushRepoDir); } catch { return ""; } };
      const remoteName = destinationToken
        || config(`branch.${branch}.pushRemote`)
        || config("remote.pushDefault")
        || config(`branch.${branch}.remote`)
        || "origin";
      destinationUrls = git(["remote", "get-url", "--push", "--all", remoteName], pushRepoDir)
        .split(/\r?\n/)
        .map((url) => url.trim())
        .filter(Boolean);
    }
  } catch (_error) {
    // Fail CLOSED: urlIsGuardedApp("") is true, so an unresolvable destination
    // gates the push instead of waving it through.
    destinationUrls = [""];
  }
  let remoteList = "";
  try {
    remoteList = git(["remote", "-v"], pushRepoDir);
  } catch (_error) {
    // Fail CLOSED: repoIsGuardedApp("") is true, so a broken remote lookup
    // gates the push instead of waving it through.
    remoteList = "";
  }
  if (
    !destinationUrls.some((url) => urlIsGuardedApp(url)) &&
    !repoIsGuardedApp(remoteList)
  ) continue;

  let baseSha = "";
  try {
    // Capture the exact origin/main the diff is gated against, so the proof can
    // be bound to the SAME base it was reviewed on (a moved base forces a fresh
    // review). `--verify` prints the resolved sha on success.
    baseSha = git(["rev-parse", "--verify", "--quiet", MAIN_REF], pushRepoDir);
  } catch (error) {
    deny(`CODEX GATE: could not resolve origin/main for the selected push repository, so the push is denied. ${error?.message || error}`);
  }

  let srcSha = "";
  try {
    srcSha = git(["rev-parse", "--verify", srcRef === "HEAD" ? "HEAD" : srcRef], pushRepoDir, { asPushed: true });
  } catch (error) {
    deny(`CODEX GATE: could not resolve the exact ref being pushed to main, so the push is denied. ${error?.message || error}`);
  }

  let files = [];
  try {
    files = splitChangedFiles(git(changedFilesArgs(`${baseSha}...${srcSha}`), pushRepoDir));
  } catch (error) {
    deny(`CODEX GATE: could not inspect the main-bound diff, so the push is denied. ${error?.message || error}`);
  }

  const risky = riskyFiles(files);
  let contentFlagged = false;
  let contentDiffText = "";
  if (risky.length === 0) {
    try {
      contentDiffText = git(contentDiffArgs(`${baseSha}...${srcSha}`), pushRepoDir);
      contentFlagged = contentIsRisky(contentDiffText);
      if (!contentFlagged) {
        contentDiffText = git(allContentDiffArgs(`${baseSha}...${srcSha}`), pushRepoDir, { maxBuffer: ALL_CONTENT_MAX_BYTES });
        contentFlagged = allContentIsRisky(contentDiffText);
      }
    } catch (error) {
      deny(`CODEX GATE: could not inspect the full main-bound diff for money/security risk, so the push is denied. ${error?.message || error}`);
    }
  }
  if (risky.length === 0 && !contentFlagged) continue;

  const headSha = srcSha;
  const stateDir = path.join(pushRepoDir, ".claude", "session-state");
  let valid = false;
  try {
    if (existsSync(stateDir)) {
      for (const f of readdirSync(stateDir)) {
        // Charset must be no wider than review-proof-guard's path matcher, or a
        // forged proof named outside the matcher (e.g. with a space) could be
        // written unguarded yet still load here (Codex round-5).
        if (!/^codex-review-[A-Za-z0-9_.-]+\.json$/.test(f)) continue;
        let data;
        try { data = JSON.parse(readFileSync(path.join(stateDir, f), "utf8")); } catch { continue; }
        if (proofValid(data, headSha, Date.now(), baseSha)) { valid = true; break; }
      }
    }
  } catch { /* unreadable means no proof */ }
  if (valid) continue;

  const riskyDescription = risky.length > 0
    ? `changes ${risky.length} risky file(s) that need an independent Codex verdict FIRST:\n` +
      risky.slice(0, 6).map((f) => "  " + fileNameForMessage(f)).join("\n") +
      (risky.length > 6 ? `\n  ... and ${risky.length - 6} more` : "")
    : describeRiskyContent(contentDiffText.length > 1024 * 1024 ? "" : contentDiffText); // naming the words in a huge change is slow

  deny(
    `CODEX GATE: this push to main ${riskyDescription}\n\n"Review is queued/scheduled" is NOT reviewed. Before pushing:\n` +
    `  1. Run: node scripts/write-codex-push-proof.mjs — it runs an independent read-only Codex review of this exact HEAD (origin/main...HEAD) and requires a machine verdict.\n` +
    `  2. If Codex flags blockers, fix them and re-run until it reports clean; only a clean verdict on a stable, clean worktree mints the proof.\n` +
    `  3. On success it writes the HEAD-bound proof {codex_ran:true, verdict:"clean", head_sha:"${headSha || "<HEAD>"}", timestamp:"<ISO>"} for you — never hand-write it (review-proof-guard blocks that).\n` +
    `  4. Retry the push.\n` +
    `If the Codex CLI is unavailable, PARK the change and tell Mason — do not self-certify. (Proof is bound to this exact HEAD and to origin/main; it lasts 24 hours on an unchanged head and base, and a moved base forces a fresh review.)`
  );
}

passthrough();
