#!/usr/bin/env node
// PreToolUse(Bash|PowerShell): WARN (never block) when a command renames or moves a file
// under supabase/migrations/ on a branch that already has an open PR. Renumbering a
// migration by hand cost PR #3145 a Sol round, a stamp collision and about an hour; the
// merge captain renumbers, the red stamp check is left alone (retro R13, Mason 2026-12-06).
// Fails silent when gh is missing, slow, or finds no open PR: the lookup runs only after a
// migration rename is spotted, so every other command pays nothing.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { shellSegments } from "./codex-push-lib.mjs";

const run = promisify(execFile);
const GH_TIMEOUT_MS = 6_000;
export const WARNING = "Renumbering is the merge captain's job. Leave the red stamp check.";

// shortcut: spots `git mv`, `mv`, `Move-Item`, `Rename-Item`, `ren` by name only; a rename
// hidden behind a script or `git rm` + `git add` gets no warning; widen if that ever happens.
const RENAME_RE = /^\s*(?:git\s+(?:(?:-C|-c)\s+(?:"[^"]*"|'[^']*'|\S+)\s+|--?[\w-]+\s+)*mv|mv|move-item|rename-item|ren|move)\s/i;
const MIGRATIONS_RE = /supabase[\\/]+migrations[\\/]/i;

export function renamesMigration(command) {
  return shellSegments(String(command || "")).some((s) => RENAME_RE.test(s) && MIGRATIONS_RE.test(s));
}

async function ghOpenPr(dir) {
  const { stdout } = await run("gh", ["pr", "view", "--json", "number,state"], { cwd: dir, timeout: GH_TIMEOUT_MS, windowsHide: true });
  return JSON.parse(stdout);
}

// Returns the warning text, or "" (no migration rename, no open PR, or gh unavailable).
export async function renameWarning(command, dir, { view = ghOpenPr } = {}) {
  if (!renamesMigration(command)) return "";
  try {
    const pr = await view(dir);
    return pr?.state === "OPEN" ? `⚠️ PR #${pr.number} is open. ${WARNING}` : "";
  } catch {
    return "";
  }
}

function payload() {
  if (globalThis.__CRX_ROUTED_HOOK_PAYLOAD) return globalThis.__CRX_ROUTED_HOOK_PAYLOAD;
  if (!process.argv[1] || path.resolve(process.argv[1]) !== fileURLToPath(import.meta.url)) return null;
  try { return JSON.parse(readFileSync(0, "utf8")); } catch { return null; }
}

const input = payload();
const command = input?.tool_input?.command;
if (command) {
  const warning = await renameWarning(command, input?.cwd || input?.tool_input?.cwd || process.cwd());
  if (warning) process.stdout.write(JSON.stringify({ systemMessage: warning, hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: warning } }));
}
