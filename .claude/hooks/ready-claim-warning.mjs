#!/usr/bin/env node
// PreToolUse on cross-session messages: WARN (never block) when this session sends a
// READY hand-off for a PR that the merge captain will bounce (Mason chose warnings over
// blocks for this kind of hook: PR #3006, and the 2026-12-06 retro). On 2026-12-06 #3169
// bounced twice: first no Sol proof for its exact head (the last commit was notes-only),
// then the landing claim was still held. Two checks, each independent:
//   1. Landing claim still held by this session (readyClaimWarning in pr-claim-lib.mjs).
//   2. No clean Sol proof (.claude/session-state/codex-review-<head sha>.json, judged by the
//      gate's proofValid) for the PR's exact head, while the PR's diff touches the Sol list
//      (the gate's solRiskOnGitHub). Asks GitHub for the PR and its diff.
// Known gaps: a READY written to an inbox FILE (Write/Edit or a shell command) is not
// checked; only the first 3 PR numbers in the message are checked for Sol proof; if GitHub
// cannot return the PR in time there is no Sol warning (silent); a Sol proof of an EARLIER
// commit that the merge gate would still accept does not silence the warning (the captain's
// readiness check wants the exact head).
//   3. A teammate comment (Taha's review) with no reply carrying its link (the merge gate's
//      readTeammateComments). Added 2026-12-07: #1989, #3174 and #3179 each went to the captain
//      without `pr-readiness`, and each bounced for this; the written rule failed three times.
//      Gaps: same first-3-PRs limit; runs last on its own 7 s budget, so with slow GitHub a
//      later PR may go unchecked; silent when unreadable or truncated.
// @proven-by .claude/hooks/pr-claim-lib.test.mjs
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claimsFileFor, readyClaimWarning, READY_MESSAGE_RE, PR_NUMBER_RE } from "./pr-claim-lib.mjs";
import { proofSearchDirs, proofValid } from "./codex-push-lib.mjs";
import { solRiskOnGitHub } from "./sol-risk-lib.mjs";
import { readTeammateComments } from "./teammate-comments-lib.mjs";

// Under the settings.json timeout (30 s): gh can take 5-7 s a call on this PC, and this makes two.
const GH_BUDGET_MS = 20_000;
// The teammate check runs after the Sol check and must finish by 26 s after start, leaving
// 4 s of the 30 s timeout for startup, the proof reader's overrun and printing (Terra round 2).
const TEAMMATE_BUDGET_MS = 7_000;
const HOOK_DEADLINE_MS = 26_000;
const HOOK_START = Date.now();
const SHA_RE = /^[0-9a-f]{40}$/;

/**
 * Warning for a READY whose PR head has no clean Sol proof while its diff touches the Sol list.
 * "" = nothing to say. `gh(args)` returns stdout or throws; `readProof(sha)` returns the parsed
 * proof or null. Fails silent on any error before the Sol-list check.
 */
export function readySolProofWarning({ message, gh, readProof, now = Date.now() }) {
  return readyPrNumbers(message).map((number) => prSolProofWarning({ number, gh, readProof, now })).filter(Boolean).join("\n\n");
}

// shortcut: at most 3 PRs per READY message (GitHub calls each); a longer list is not checked past the third.
function readyPrNumbers(message) {
  const text = String(message || "");
  if (!READY_MESSAGE_RE.test(text)) return [];
  return [...new Set([...text.matchAll(new RegExp(PR_NUMBER_RE.source, "gi"))].map((m) => /\d{2,}/.exec(m[0])[0]))].slice(0, 3);
}

/** Warning for a READY whose PR has a teammate comment with no reply carrying its link. Silent on any error. */
export function readyTeammateWarning({ message, gh }) {
  return readyPrNumbers(message).map((number) => {
    try {
      const comments = readTeammateComments(gh, { owner: "croprxsolutions", name: "CRX_Manager_V1.0", number: Number(number) })?.comments ?? [];
      if (!comments.length) return "";
      return (
        `UNANSWERED TEAMMATE COMMENT: PR #${number} has ${comments.length} teammate comment(s) with no reply carrying its link:\n` +
        comments.map(({ login, url }) => `  @${login}: ${url}`).join("\n") +
        `\nThe merge captain will bounce it. Answer each on the PR with its link (gh pr comment ${number} --body-file <file>), ` +
        `then run \`npm run -s pr-readiness -- ${number}\` and clear every NOT READY line. (Warning only; the message still goes through.)`
      );
    } catch {
      return "";
    }
  }).filter(Boolean).join("\n\n");
}

function prSolProofWarning({ number, gh, readProof, now }) {
  try {
    const pr = JSON.parse(String(gh(["pr", "view", number, "--json", "state,headRefOid,baseRefOid,headRefName"])));
    const head = String(pr?.headRefOid || "").toLowerCase();
    if (pr?.state !== "OPEN" || !SHA_RE.test(head)) return "";
    // Like the merge gate (pr-merge-guard.mjs), any valid proof in any worktree counts (Codex bot on #3196).
    const proofs = [].concat(readProof(head) ?? []);
    if (proofs.some((candidate) => proofValid(candidate, head, now))) return "";
    const proof = proofs[0];
    const risk = solRiskOnGitHub({ baseSha: pr.baseRefOid, headSha: head, repo: undefined, gh });
    if (risk.risky !== true) return "";
    const branch = /^[\w./-]+$/.test(String(pr.headRefName || "")) ? pr.headRefName : "<branch>";
    const why = proof ? `the proof there is not a clean Sol (verdict ${JSON.stringify(String(proof.verdict ?? "none"))}, or not Sol high, or over 24 h old)` : "there is none";
    return (
      `SOL PROOF MISSING: PR #${number}'s head ${head.slice(0, 12)} needs a clean Sol proof ` +
      `(.claude/session-state/codex-review-${head}.json) and ${why}; the PR touches the Sol list (${risk.reason}), ` +
      `so the merge captain will bounce it. If the commits after your Sol-reviewed head are notes-only, run the ` +
      `codex-review gate with \`--carry-post-apply\` (\`--carry-forward\` is only for staging merges); otherwise run Sol on this head. ` +
      `Then, if this session holds its landing claim, release it LAST: \`node scripts/pr-claim.mjs release ${branch}\` ` +
      `(\`node scripts/pr-claim.mjs list\` shows who holds it; never release another session's claim). (Warning only; the message still goes through.)`
    );
  } catch {
    return "";
  }
}

// The merge gate's proof search: every readable proof of `sha` in this checkout and every worktree of it.
function proofReader(root) {
  const dirs = proofSearchDirs(root, () => {
    const run = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"], { encoding: "utf8", timeout: 3_000, windowsHide: true });
    if (run.status !== 0) throw new Error("git worktree list failed");
    return run.stdout;
  });
  return (sha) => dirs.flatMap((dir) => {
    try { return [JSON.parse(readFileSync(path.join(dir, `codex-review-${sha}.json`), "utf8"))]; } catch { return []; }
  });
}

function ghRunner(cwd, budgetMs = GH_BUDGET_MS) {
  const deadline = Date.now() + budgetMs;
  return (args) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("ran out of time");
    const run = spawnSync("gh", args, { cwd, encoding: "utf8", timeout: left, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    if (run.error || run.status !== 0) throw new Error(String(run.error?.message || run.stderr || "gh failed").trim().split(/\r?\n/)[0]);
    return run.stdout;
  };
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) {
  try {
    const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
    const cwd = payload.cwd || process.cwd();
    const message = payload.tool_input?.message;
    let reader = null;
    const warnings = [
      readyClaimWarning({ file: claimsFileFor(cwd), sessionId: payload.session_id, message }),
      // The worktree list is built once, on first need (up to 3 s), so the hook stays inside its 30 s timeout.
      readySolProofWarning({ message, gh: ghRunner(cwd), readProof: (sha) => (reader ??= proofReader(cwd))(sha) }),
      // Runs after the Sol check on its own budget, so a slow comment read never silences a Sol warning (Terra).
      readyTeammateWarning({ message, gh: ghRunner(cwd, Math.min(TEAMMATE_BUDGET_MS, HOOK_START + HOOK_DEADLINE_MS - Date.now())) }),
    ].filter(Boolean);
    if (warnings.length) {
      const warning = warnings.join("\n\n");
      // No permissionDecision: the normal permission flow still decides, and the message goes through.
      process.stdout.write(JSON.stringify({
        systemMessage: warning,
        hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: warning },
      }));
    }
  } catch { /* fail silent: a warning never stops a message */ }
}
