#!/usr/bin/env node
// Bash safety guard for CRX Manager.
// Deterministic replacement for the prompt-hook version that overreached.
//
// Behavior:
//   - Block known dangerous patterns (force push, hard reset, --no-verify, rm -rf src, etc.)
//   - Block MODIFY of EXISTING files in supabase/migrations/ ONLY when target exists
//     (creating new files is allowed)
//   - Do NOT block writes to docs/
//   - Also check `npm run <script>`'s RESOLVED script body from package.json
//     (recursing into scripts it calls, max depth 3) against the same patterns —
//     otherwise a dangerous command hidden behind an innocuous-looking npm script
//     name sails straight through (2026-07-13 audit finding, FIX 2).
//
// The dangerous-command pattern table lives in bash-safety-lib.mjs, SHARED with
// mcp-tool-guard.mjs (Desktop Commander start_process/interact_with_process runs
// the exact same shell commands and used to skip every one of these checks).

import { readFileSync } from "node:fs";
import { checkCommandDeep, checkMigrationModify, checkAskDeep, codexExecStdinWarning } from "./bash-safety-lib.mjs";
import { envDumpProblem } from "./env-dump-lib.mjs";
import { literalReadOnlySearch } from "./read-only-search-lib.mjs";
import { commandWithoutTextHeredocs } from "./codex-push-lib.mjs";

function out(decision, reason, systemMessage) {
  const payload = decision === "block"
    ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }
    : decision === "ask"
      ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } }
      // No objection prints nothing ("allow" would pre-approve the call and skip the
      // normal permission prompt); an advisory rides along as a systemMessage only.
      : systemMessage ? { systemMessage } : null;
  if (payload) process.stdout.write(JSON.stringify(payload));
  process.exit(0);
}

let payload;
try {
  payload = JSON.parse(readFileSync(0, "utf8"));
} catch {
  out("allow");
}

const rawCmd = payload?.tool_input?.command || "";
if (!rawCmd) out("allow");
// Here-document text that only `cat`/`tee` write is not a command
// (2026-11-07). Bash only: PowerShell has no here-documents.
const cmd = payload?.tool_name === "Bash" ? commandWithoutTextHeredocs(rawCmd) : rawCmd;
// A plain search runs nothing, so a quoted pattern such as 'rm -rf' or
// 'git reset --hard' is text, not the command it names (2026-10-27).
if (literalReadOnlySearch(cmd)) out("allow");

const cwd = process.cwd();

try {
  const reason = checkCommandDeep(cmd, cwd);
  if (reason) out("block", reason);

  const envReason = envDumpProblem(cmd);
  if (envReason) out("block", envReason);

  const migReason = checkMigrationModify(cmd, cwd);
  if (migReason) out("block", migReason);

  const askReason = checkAskDeep(cmd, cwd);
  if (askReason) out("ask", askReason);

  out("allow", null, codexExecStdinWarning(cmd));
} catch (err) {
  // FAIL-OPEN, but loud: a broken hook must never brick the session.
  process.stderr.write(`bash-safety.mjs internal error (allowing): ${err && err.message ? err.message : err}\n`);
  out("allow");
}

out("allow");
