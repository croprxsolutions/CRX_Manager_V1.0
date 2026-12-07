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

const renames = (segment) => RENAME_RE.test(segment) && MIGRATIONS_RE.test(segment);
const unquote = (word) => word.replace(/^(["'])(.*)\1$/, "$2");
const CD_RE = /^\s*(?:cd|chdir|pushd|set-location|sl)\s+(?:-(?:literalpath|path)\s+)?("[^"]*"|'[^']*'|\S+)\s*$/i;
const GIT_C_RE = /(?:^|\s)-C\s+("[^"]*"|'[^']*'|\S+)/g;

export function renamesMigration(command) {
  return shellSegments(String(command || "")).some(renames);
}

// The folder the first migration rename runs in (Codex P2 on #3228): an earlier
// `cd`/`Set-Location`/`pushd` segment, then `git -C <dir>` options, applied in order
// to the tool's cwd, so the PR lookup asks about the worktree actually being changed.
export function renameDir(command, cwd) {
  let dir = cwd || process.cwd();
  for (const segment of shellSegments(String(command || ""))) {
    if (renames(segment)) {
      const gitOptions = /^\s*git\s((?:\s*(?:-C|-c)\s+(?:"[^"]*"|'[^']*'|\S+)|\s*--?[\w-]+)*)\s+mv\s/i.exec(segment)?.[1] || "";
      for (const m of gitOptions.matchAll(GIT_C_RE)) dir = path.resolve(dir, unquote(m[1]));
      return dir;
    }
    const cd = CD_RE.exec(segment);
    if (cd) dir = path.resolve(dir, unquote(cd[1]));
  }
  return dir;
}

async function ghOpenPr(dir) {
  const { stdout } = await run("gh", ["pr", "view", "--json", "number,state"], { cwd: dir, timeout: GH_TIMEOUT_MS, windowsHide: true });
  return JSON.parse(stdout);
}

// Returns the warning text, or "" (no migration rename, no open PR, or gh unavailable).
export async function renameWarning(command, dir, { view = ghOpenPr } = {}) {
  if (!renamesMigration(command)) return "";
  try {
    const pr = await view(renameDir(command, dir));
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
