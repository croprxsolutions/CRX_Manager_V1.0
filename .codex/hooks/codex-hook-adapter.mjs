#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export function normalizeHookOutput(output, warn = (msg) => process.stderr.write(msg)) {
  const trimmed = output.trim();
  if (!trimmed) return "";

  try {
    const parsed = JSON.parse(trimmed);
    const hookOutput = parsed?.hookSpecificOutput;
    if (hookOutput?.permissionDecision === "allow" && hookOutput.updatedInput === undefined &&
        [undefined, "approve"].includes(parsed.decision)) {
      // Swallowing the allow payload must not swallow its loud fail-open
      // warning (Codex P2 2026-07-13 round 5): the schema-registry hooks
      // attach a systemMessage when they had to skip their check — forward
      // it on stderr so the Codex side still hears it.
      const sysMsg = parsed?.systemMessage ?? hookOutput?.systemMessage;
      if (typeof sysMsg === "string" && sysMsg) warn(`${sysMsg}\n`);
      return "";
    }
    // Codex supports only "allow" and "deny" before a tool runs: any other verdict
    // fails the hook run and the tool call continues (learn.chatgpt.com/docs/hooks,
    // read 2026-12-25). So "ask", or a verdict this adapter does not know, is a
    // refusal here, and it names who can take the step.
    // ("block" and "approve" are the older top-level spellings.)
    const unknown = (value, known) => value !== undefined && !known.includes(value);
    if (unknown(hookOutput?.permissionDecision, ["allow", "deny"]) || unknown(parsed?.decision, ["block", "approve"])) {
      const why = [hookOutput?.permissionDecisionReason, parsed.reason].find((text) => typeof text === "string" && text.trim())?.trim()
        ?? "This step needs a person's approval.";
      const systemMessage = parsed.systemMessage ?? hookOutput?.systemMessage;
      return JSON.stringify({
        ...(typeof systemMessage === "string" && systemMessage ? { systemMessage } : {}),
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `${why} Codex cannot ask for that approval, so it is refused here. ` +
            "Mason does this step himself, or gives his explicit yes in a Claude session, which can then run it.",
        },
      });
    }
    // A warning with no decision at all (review-proof-guard's loud fail-open
    // on unreadable input) goes to the same warn channel, and nothing is
    // forwarded as a decision.
    const keys = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : [];
    if (keys.length === 1 && keys[0] === "systemMessage" && typeof parsed.systemMessage === "string") {
      if (parsed.systemMessage) warn(`${parsed.systemMessage}\n`);
      return "";
    }
  } catch {
    return output;
  }

  return output;
}

export function resolveGitRoot(cwd = process.cwd()) {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

export function resolveSharedHook(root, requestedPath) {
  const hookRoot = path.resolve(root, ".claude", "hooks");
  const target = path.resolve(root, requestedPath);
  const relative = path.relative(hookRoot, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Hook target must be a file under ${hookRoot}.`);
  }
  return target;
}

function readStdin() {
  return new Promise((resolve) => {
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => resolve(input));
  });
}

async function main() {
  const requestedPath = process.argv[2];
  if (!requestedPath) throw new Error("A repository-relative hook script path is required.");

  const root = resolveGitRoot();
  const target = resolveSharedHook(root, requestedPath);
  const input = await readStdin();
  const result = spawnSync(process.execPath, [target], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, CRX_AGENT_SURFACE: "codex" },
    input,
  });

  if (result.stderr) process.stderr.write(result.stderr);
  const normalized = normalizeHookOutput(result.stdout ?? "");
  if (normalized) process.stdout.write(normalized);
  process.exitCode = result.status ?? 1;
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
