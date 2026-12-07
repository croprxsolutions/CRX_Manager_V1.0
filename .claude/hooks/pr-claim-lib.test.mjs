// Landing claim: a second session is refused, the first is allowed, release and
// expiry work, and every failure fails open.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync, utimesSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLAIM_TTL_MS, claimOrRefuse, readClaims, readyClaimWarning, releaseClaim } from "./pr-claim-lib.mjs";
import { pushDestinationBranches } from "./codex-push-lib.mjs";
import { scratchHookEnvironment } from "./git-test-env.mjs";
import { tempDir } from "../../scripts/lib/test-temp-dir.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
let passed = 0;
const ok = (value, label) => { assert.ok(value, label); passed += 1; };

// ── library ───────────────────────────────────────────────────────────────────
const dir = tempDir("pr-claim-");
ok(claimOrRefuse({ file: path.join(dir, "state", "pr-claims.json"), branch: "feat/x", sessionId: "A" }) === ""
  && !existsSync(path.join(dir, "state")), "no state folder: nothing is created and nothing is claimed");
mkdirSync(path.join(dir, "state"));
const file = path.join(dir, "state", "pr-claims.json");
const T0 = Date.parse("2026-11-17T12:00:00Z");
const claim = (sessionId, extra = {}) => claimOrRefuse({ file, branch: "feat/x", sessionId, action: "push", now: T0, ...extra });

ok(claim("A") === "", "first session claims a free branch");
ok(readClaims(file)["feat/x"].session === "A", "the claim is recorded for session A");
ok(claim("A", { now: T0 + 60_000 }) === "", "the holder keeps working");
const refusal = claim("B", { now: T0 + 60_000, action: "merge" });
ok(/LANDING CLAIM/.test(refusal) && /session A/.test(refusal), "a second session is refused and told who holds it");
ok(refusal.includes("node scripts/pr-claim.mjs release feat/x"), "the refusal names the one-line release");
ok(claim("B", { now: T0 + 60_000 + CLAIM_TTL_MS }) === "", "a claim older than 2 hours since its last use is ignored");
ok(readClaims(file)["feat/x"].session === "B", "an expired claim is taken over");
ok(claim("A", { now: T0 + 61_000 + CLAIM_TTL_MS }) !== "", "the new holder's claim is then enforced");
ok(releaseClaim(file, "feat/x") === true, "release removes the claim");
ok(claim("A", { now: T0 + 62_000 + CLAIM_TTL_MS }) === "", "after release another session may take over");
ok(claim("B", { branch: "refs/heads/feat/x", now: T0 + 63_000 + CLAIM_TTL_MS }) !== "", "refs/heads/ prefix names the same branch");

// Fail open.
ok(claim("", { now: T0 + 64_000 + CLAIM_TTL_MS }) === "", "no session id never blocks");
ok(claim(undefined) === "" && claim(null) === "", "a missing session id never blocks");
ok(claimOrRefuse({ file: null, branch: "feat/x", sessionId: "B" }) === "", "no claim file (git unresolvable) never blocks");
for (const branch of ["", "HEAD", "main", "staging", "master", "production"]) {
  ok(claimOrRefuse({ file, branch, sessionId: "Z", now: T0 }) === "" && !(branch in readClaims(file)), `"${branch}" is never claimed`);
}
writeFileSync(file, "{ not json");
ok(claim("B", { now: T0 + 65_000 + CLAIM_TTL_MS }) === "", "an unreadable claim file never blocks");
const blocker = path.join(dir, "a-file");
writeFileSync(blocker, "x");
ok(claimOrRefuse({ file: path.join(blocker, "pr-claims.json"), branch: "feat/x", sessionId: "B" }) === "", "an unwritable claim file never blocks");
writeFileSync(file, JSON.stringify({ "feat/x": { session: "A", at: "garbage" } }));
ok(claim("B") === "", "a claim with an unreadable time never blocks");

writeFileSync(file, "{}");
claim("A", { branch: "feat/x;whoami" });
ok(!claim("B", { branch: "feat/x;whoami" }).includes("release feat/x;whoami"), "an unusual branch name is never pasted into a shell command");

// Luna round 1 fixes.
writeFileSync(file, "{}");
ok(claim("A", { record: false }) === "" && !("feat/x" in readClaims(file)), "a check with record:false claims nothing (denied merges)");
writeFileSync(file, JSON.stringify({ "feat/x": { session: "A", at: new Date(T0 + 10 * CLAIM_TTL_MS).toISOString() } }));
ok(claim("B") === "", "a claim dated in the future is ignored, not held forever");
writeFileSync(file, "{}");
ok(claim("A", { branch: "__proto__" }) === "" && claim("B", { branch: "__proto__" }) !== "", "a branch named __proto__ is claimed like any other");
writeFileSync(file, JSON.stringify({ "feat/x": null, "feat/y": { session: "A", at: new Date(T0).toISOString() } }));
ok(!("feat/x" in readClaims(file)) && "feat/y" in readClaims(file), "malformed entries are dropped, good ones kept");
const lock = `${file}.lock`;
writeFileSync(lock, "");
const started = Date.now();
ok(claim("B", { branch: "feat/y" }) === "" && readClaims(file)["feat/y"].session === "A", "a lock held by a live writer fails open after a short wait");
ok(Date.now() - started < 5000, "the lock wait is bounded");
utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000)); // lock age uses the real clock
ok(claim("B", { branch: "feat/y" }) !== "" && !existsSync(lock), "a stale lock from a crashed writer is cleared");

// Push destinations.
assert.deepEqual(pushDestinationBranches("git push origin feat/x", "other"), ["feat/x"]);
assert.deepEqual(pushDestinationBranches("git push", "feat/y"), ["feat/y"]);
assert.deepEqual(pushDestinationBranches("git -C C:/w push -u origin HEAD", "feat/y"), ["feat/y"]);
assert.deepEqual(pushDestinationBranches("git push origin HEAD:refs/heads/feat/z", "feat/y"), ["feat/z"]);
assert.deepEqual(pushDestinationBranches("git push -o ci.skip origin a b:c", "x"), ["a", "c"]);
assert.deepEqual(pushDestinationBranches("git status", "x"), []);
assert.deepEqual(pushDestinationBranches("git push origin 'feat/*:feat/*' b", "x"), ["b"]);
passed += 7;
// Shell redirections are not branches (2026-11-21: `2>` and `>` were claimed as branch names).
for (const [cmd, want] of [
  ["git -C X push -q origin b 2>&1", ["b"]],
  ["git -C X push origin b > out.txt", ["b"]],
  ["git push origin b >> out.txt", ["b"]],
  ["git push origin b >out.txt", ["b"]],
  ["git push origin b 2>/dev/null", ["b"]],
  ["git push origin b 2> err.txt c", ["b", "c"]],
  ["git push origin b &> all.txt", ["b"]],
  ["git push origin b < in.txt", ["b"]],
  ["git push > out.txt origin b", ["b"]],
  ["git push origin b | tee log", ["b"]],
  ["git push origin b && echo ok", ["b"]],
  ["git push origin b; echo ok", ["b"]],
  ["git push origin b&>all.txt c", ["b", "c"]], // `&>` redirects; the push runs on past it
  ["git push origin b &>> all.txt c", ["b", "c"]],
  ["git push origin b <> rw.txt", ["b"]],
  ["git push origin b <<- EOF", ["b"]],
  ["git push origin b & git status", ["b"]], // a lone `&` does end the command
  ["git push origin feat/x>out.txt c", ["feat/x", "c"]], // a redirect glued to a branch
  ["git push origin feat/x2>err.txt", ["feat/x2"]], // digits glued to a word are not a file descriptor
  ["git push origin '>' b", [">", "b"]], // a quoted `>` is a real argument, not a redirection
  ["git push origin 'a>b' c", ["a>b", "c"]],
]) {
  assert.deepEqual(pushDestinationBranches(cmd, "cur"), want, cmd);
  passed += 1;
}

// ── through the real push guard (Claude-only hook) ───────────────────────────
const repo = tempDir("pr-claim-repo-");
const git = (...args) => execFileSync("git", args, { cwd: repo, env: scratchHookEnvironment(repo), stdio: "ignore" });
git("init", "-q", "-b", "feat/land");
git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
mkdirSync(path.join(repo, ".claude", "session-state"), { recursive: true });
const claimsPath = path.join(repo, ".claude", "session-state", "pr-claims.json");

function pushGuard(command, sessionId) {
  const payload = { tool_name: "Bash", tool_input: { command }, cwd: repo };
  if (sessionId !== undefined) payload.session_id = sessionId;
  const res = spawnSync(process.execPath, [path.join(HERE, "codex-push-guard.mjs")], {
    input: JSON.stringify(payload), encoding: "utf8", timeout: 20000, cwd: repo, env: scratchHookEnvironment(repo),
  });
  let reason = "";
  try { reason = JSON.parse(res.stdout).hookSpecificOutput.permissionDecisionReason; } catch { /* allowed */ }
  return reason;
}

// Ordinary pushes take no claim (Mason, 2026-11-23); a Sol run does.
ok(pushGuard("node scripts/write-codex-push-proof.mjs", "A") === "", "session A's Sol run is allowed and claims the branch");
ok(readClaims(claimsPath)["feat/land"]?.session === "A", "the Sol run recorded A's claim in the main checkout's session-state");
ok(pushGuard("git push origin feat/land", "B") === "", "session B may still push to the claimed branch");
ok(readClaims(claimsPath)["feat/land"]?.session === "A", "B's push neither takes nor moves the claim");
ok(/LANDING CLAIM/.test(pushGuard("node scripts/write-codex-push-proof.mjs", "B")), "session B's Sol run on that branch is refused");
ok(/LANDING CLAIM/.test(pushGuard("node --no-warnings scripts/write-codex-push-proof.mjs", "B")), "a Sol run with node options is refused too");
ok(/LANDING CLAIM/.test(pushGuard(`node "${path.join(ROOT, "scripts", "write-codex-push-proof.mjs")}"`, "B")), "a Sol run via another checkout's script path is judged by the folder it runs in");
ok(pushGuard("node scripts/write-codex-push-proof.mjs --dry-run", "B") === "", "a dry run is never refused");
ok(pushGuard("node scripts/write-codex-push-proof.mjs", "A") === "", "the holder's Sol run is allowed");
ok(pushGuard("git push origin other-branch", "B") === "" && !("other-branch" in readClaims(claimsPath)), "a push claims nothing");
ok(pushGuard("git status && npm test", "B") === "", "ordinary commands are never refused");
ok(pushGuard("node scripts/write-codex-push-proof.mjs") === "", "a call with no session id is never refused");
writeFileSync(claimsPath, "garbage");
ok(pushGuard("node scripts/write-codex-push-proof.mjs", "B") === "", "a corrupt claim file never blocks");
writeFileSync(claimsPath, JSON.stringify({ ...JSON.parse(readFileSync(claimsPath, "utf8")), broken: null }));
const listed = spawnSync(process.execPath, [path.join(ROOT, "scripts", "pr-claim.mjs"), "list"], { cwd: repo, encoding: "utf8", env: scratchHookEnvironment(repo) });
ok(listed.status === 0 && /feat\/land: held, session B/.test(listed.stdout), "list shows the claim and skips a malformed one");
const cli = spawnSync(process.execPath, [path.join(ROOT, "scripts", "pr-claim.mjs"), "release", "feat/land"], { cwd: repo, encoding: "utf8", env: scratchHookEnvironment(repo) });
ok(/Released/.test(cli.stdout), "the release command releases the claim");
ok(pushGuard("node scripts/write-codex-push-proof.mjs", "A") === "", "after release, A takes over");

// Codex never runs the hooks that hold the claim check.
const codexHooks = readFileSync(path.join(ROOT, ".codex", "hooks.json"), "utf8");
ok(!/codex-push-guard|pr-merge-guard|pr-claim/.test(codexHooks), "Codex sessions never run the claim check");
// The merge gate keys its claim on the PR's head branch (needs GitHub, so checked by source here).
const mergeGuard = readFileSync(path.join(HERE, "pr-merge-guard.mjs"), "utf8");
ok(/claimOrRefuse\(\{[\s\S]{0,200}branch: pr\.headRefName/.test(mergeGuard), "the merge gate checks the claim on the PR's head branch");

// ── READY warning (ready-claim-warning.mjs; warning only, #3142, #3169) ────────
function readyHook(message, sessionId, toolName = "SendMessage") {
  const payload = { tool_name: toolName, tool_input: { to: "captain", message }, cwd: repo, session_id: sessionId };
  const res = spawnSync(process.execPath, [path.join(HERE, "ready-claim-warning.mjs")], {
    input: JSON.stringify(payload), encoding: "utf8", timeout: 20000, cwd: repo, env: scratchHookEnvironment(repo),
  });
  return { status: res.status, out: res.stdout ? JSON.parse(res.stdout) : null };
}
ok(readClaims(claimsPath)["feat/land"]?.session === "A", "setup: session A holds feat/land");
const warned = readyHook("READY #3169: Sol clean, merge when green", "A");
ok(warned.status === 0 && warned.out?.systemMessage.includes("node scripts/pr-claim.mjs release feat/land")
  && warned.out.hookSpecificOutput.additionalContext === warned.out.systemMessage,
  "the holder sending READY #N is warned with the release command");
ok(!("permissionDecision" in warned.out.hookSpecificOutput) && !("decision" in warned.out), "the warning never blocks or pre-approves the message");
ok(readyHook("PR 3169 is ready for the captain", "A", "mcp__ccd_session_mgmt__send_message").out !== null, "lower-case ready with 'PR 3169' on the app's send tool warns too");
ok(readyHook("READY #3169", "B").out === null, "a session holding no claim gets no warning");
ok(readyHook("status update on #3169, still running Luna", "A").out === null, "a message without READY gets no warning");
ok(readyHook("READY to start on the next task", "A").out === null, "READY with no PR number gets no warning (known gap)");
ok(readyHook("READY #3169").out === null, "no session id: no warning");
ok(readyClaimWarning({ file: claimsPath, sessionId: "A", message: "READY #1" }) === "", "a one-digit number is not a PR");
writeFileSync(claimsPath, "garbage");
const corrupt = readyHook("READY #3169", "A");
ok(corrupt.status === 0 && corrupt.out === null, "a corrupt claim file: silent, message goes through");
const settings = JSON.parse(readFileSync(path.join(ROOT, ".claude", "settings.json"), "utf8"));
const readyWiring = settings.hooks.PreToolUse.find((entry) => entry.hooks.some((h) => h.command.includes("ready-claim-warning.mjs")));
ok(readyWiring && ["SendMessage", "mcp__ccd_session_mgmt__send_message"].every((tool) => new RegExp(`^(?:${readyWiring.matcher})$`).test(tool)),
  "settings.json runs the warning before both message-sending tools");

// ── READY Sol-proof warning (readySolProofWarning; #3169 bounced for no proof on its exact head) ──
const { readySolProofWarning } = await import("./ready-claim-warning.mjs");
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const NOW = Date.parse("2026-12-06T20:00:00Z");
const solProof = (extra = {}) => ({ codex_ran: true, verdict: "clean", head_sha: HEAD, base_sha: BASE, model: "gpt-6.2-sol",
  reasoning_effort: "high", timestamp: new Date(NOW - 60_000).toISOString(), ...extra });
// A fake GitHub: the PR, then base...head with the given changed files.
const fakeGh = (files, pr = {}) => (args) => {
  if (args[0] === "pr") return JSON.stringify({ state: "OPEN", headRefOid: HEAD, baseRefOid: BASE, headRefName: "claude/feat", ...pr });
  if (args[0] === "api") return JSON.stringify({ status: "ahead", ahead_by: 2, head: HEAD, files });
  throw new Error(`unexpected gh ${args.join(" ")}`);
};
const SOL_FILE = [{ filename: "supabase/migrations/20270101000000_x.sql", status: "added" }];
const DOC_FILE = [{ filename: "docs/notes.md", status: "modified" }];
const solWarn = (extra) => readySolProofWarning({ message: "READY #3169, merge when green", gh: fakeGh(SOL_FILE), readProof: () => null, now: NOW, ...extra });
const missing = solWarn();
ok(/SOL PROOF MISSING/.test(missing) && missing.includes(`codex-review-${HEAD}.json`), "Sol-list PR with no proof on its exact head: warned with the proof path");
ok(missing.includes("--carry-post-apply") && missing.includes("--carry-forward` is only for staging merges"), "the warning points at the notes-only carry");
ok(missing.includes("node scripts/pr-claim.mjs release claude/feat") && /LAST/.test(missing)
  && /if this session holds its landing claim/.test(missing), "the warning says to release the claim last, only if this session holds it (Luna round 2)");
ok(/not a clean Sol/.test(solWarn({ readProof: () => solProof({ verdict: "findings" }) })), "a proof whose verdict is not clean: warned");
ok(solWarn({ readProof: () => solProof({ model: "gpt-6-luna" }) }) !== "", "a Luna proof is not a Sol proof: warned");
ok(solWarn({ readProof: (sha) => (sha === HEAD ? solProof() : null) }) === "", "a clean Sol proof of the exact head: no warning");
ok(solWarn({ readProof: () => [solProof({ verdict: "findings" }), solProof()] }) === "",
  "an invalid proof in one worktree and a clean one in another: no warning, like the merge gate (Codex bot)");
ok(/not a clean Sol/.test(solWarn({ readProof: () => [solProof({ verdict: "findings" })] })), "only invalid proofs found: warned");
ok(solWarn({ gh: fakeGh(DOC_FILE) }) === "", "a PR off the Sol list needs no proof: no warning");
ok(solWarn({ message: "status on #3169: Luna running" }) === "", "not a READY: no warning");
let viewing = "";
const twoPrs = (args) => { if (args[0] === "pr") viewing = args[2]; return fakeGh(viewing === "3200" ? SOL_FILE : DOC_FILE)(args); };
ok(/PR #3200's head/.test(solWarn({ message: "READY #3169 and #3200", gh: twoPrs })), "a second PR named in the READY is checked too (Luna round 1)");
ok(solWarn({ gh: fakeGh(SOL_FILE, { state: "MERGED" }) }) === "", "a closed or merged PR: no warning");
ok(solWarn({ gh: () => { throw new Error("offline"); } }) === "", "GitHub unreachable for the PR: silent (named gap)");
ok(/SOL PROOF MISSING/.test(solWarn({ gh: (args) => (args[0] === "pr" ? fakeGh(SOL_FILE)(args) : (() => { throw new Error("slow"); })()) })),
  "PR read but its diff unreadable: warned, like the gate counts it risky");
const hookText = readFileSync(path.join(HERE, "ready-claim-warning.mjs"), "utf8");
ok(/import \{[^}]*solRiskOnGitHub[^}]*\} from "\.\/sol-risk-lib\.mjs"/.test(hookText) && !/SOL_REQUIRED_PATHS/.test(hookText),
  "the hook reuses the gate's Sol-list check instead of copying the list");
ok(Number(readyWiring.hooks.find((h) => h.command.includes("ready-claim-warning.mjs")).timeout) >= 30, "the hook has time for two GitHub calls");

// ── READY teammate-comment warning (readyTeammateWarning; #1989, #3174, #3179 bounced for an unanswered Taha comment) ──
const { readyTeammateWarning } = await import("./ready-claim-warning.mjs");
const TAHA_URL = "https://github.com/croprxsolutions/CRX_Manager_V1.0/pull/3179#issuecomment-7466603592";
const comment = (login, body, url = "") => ({ author: { __typename: "User", login }, body, url });
const page = (nodes) => ({ pageInfo: { hasPreviousPage: false }, nodes });
const prWith = (comments) => () => JSON.stringify({ data: { repository: { pullRequest: {
  author: { login: "masonwells1" }, comments: page(comments), reviews: page([]), reviewThreads: page([]),
} } } });
const tahaReview = comment("TahaKhanAbdalli", "LOW 1: proof not recorded", TAHA_URL);
const teamWarn = (gh, message = "READY #3179, released to the captain") => readyTeammateWarning({ message, gh });
const unanswered = teamWarn(prWith([tahaReview, comment("masonwells1", "Thanks, replies to the two LOWs (no link)")]));
ok(/UNANSWERED TEAMMATE COMMENT/.test(unanswered) && unanswered.includes(TAHA_URL) && unanswered.includes("pr-readiness -- 3179"),
  "READY for a PR whose teammate comment has no reply carrying its link: warned with the link and pr-readiness");
ok(teamWarn(prWith([tahaReview, comment("masonwells1", `${TAHA_URL} both LOWs closed`)])) === "", "a reply carrying the link: no warning");
ok(teamWarn(prWith([tahaReview]), "status on #3179: Luna running") === "", "not a READY: no warning");
ok(teamWarn(() => { throw new Error("offline"); }) === "", "GitHub unreachable: silent (named gap)");
ok(teamWarn(() => JSON.stringify({ errors: [{ message: "x" }] })) === "", "an unusable answer: silent");

console.log(`pr-claim-lib: ${passed} checks passed`);
