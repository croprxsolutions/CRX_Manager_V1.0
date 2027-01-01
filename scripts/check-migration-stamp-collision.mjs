#!/usr/bin/env node
// Pre-commit (via scripts/validate-sql.sh): refuse a newly ADDED migration whose
// 14-digit version stamp is already used by a different file in this or any
// other local worktree of this repo. Parallel sessions picked the same stamp twice on
// 2026-11-02; the apply-time ordering re-check catches it far later.
// An identical file (same name, same content) elsewhere is fine — that is the
// same migration checked out twice, e.g. one already on main.
// The same name with other content is an older or newer draft of the same migration,
// normal in stacked work: a warning (Mason, 2027-01-01), as long as Dev, staging and
// main can all be read and none has that file. Otherwise it is refused.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWorktreePorcelain, normPath } from "../.claude/hooks/worktree-awareness-lib.mjs";
import { carriesDev, DEV_BASE } from "./lib/dev-base.mjs";

const DIR = "supabase/migrations";
const STAMP = /^(\d{14})_.*\.sql$/;
const lf = (s) => s.replace(/\r\n/g, "\n");

function git(args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

const added = git(["diff", "--cached", "--no-renames", "--name-only", "--diff-filter=A", "--", DIR]);
const top = git(["rev-parse", "--show-toplevel"]);
const porcelain = git(["worktree", "list", "--porcelain"]);
if (added === null || top === null || porcelain === null) {
  // Fail-open only when git itself cannot answer; the apply-time ordering check still runs.
  console.log("WARNING: migration stamp check skipped — git unavailable.");
  process.exit(0);
}

// A copy in Dev has landed only for a branch cut from Dev; one moved to staging still meets staging's stamps.
const landedOn = ["origin/staging", "origin/main", ...(carriesDev((a) => (git(a) ?? "").trim()) ? [DEV_BASE] : [])];
const mine = added.split("\n").map((p) => p.trim())
  .filter((p) => STAMP.test(p.slice(DIR.length + 1)))
  // An unreadable staged blob stays null, so it never matches and is refused.
  .map((p) => ({ name: p.slice(DIR.length + 1), content: git(["show", `:${p}`])?.replace(/\r\n/g, "\n") ?? null }))
  // Merging staging or Dev stages its migrations as ADDED; one identical to its base has already landed,
  // so an old draft in a stale worktree must not block it. Unreadable refs fall through to the check.
  .filter((m) => m.content === null || !landedOn.some((ref) => {
    const landed = git(["show", `${ref}:${DIR}/${m.name}`]);
    return landed !== null && lf(landed) === m.content;
  }));
if (mine.length === 0) process.exit(0);

const drafts = new Map(); // asked once per file, however many worktrees hold it
const isDraft = (name) => {
  if (!drafts.has(name)) {
    drafts.set(name, ["origin/staging", "origin/main", DEV_BASE].every((ref) =>
      git(["ls-tree", "--full-tree", "--name-only", ref, "--", `${DIR}/${name}`])?.trim() === ""));
  }
  return drafts.get(name);
};

const self = normPath(top.trim());
let collisions = 0;
for (const wt of parseWorktreePorcelain(porcelain)) {
  const isSelf = normPath(wt.path) === self;
  const dir = join(wt.path, DIR);
  if (!existsSync(dir)) continue; // pruned/missing worktree
  const files = readdirSync(dir);
  for (const m of mine) {
    const stamp = m.name.slice(0, 14);
    for (const f of files) {
      if (!f.startsWith(stamp + "_") || !f.endsWith(".sql")) continue;
      // Own copy on disk may differ from the index (partial staging), so skip it by name.
      if (f === m.name && (isSelf || lf(readFileSync(join(dir, f), "utf8")) === m.content)) continue;
      if (f === m.name && m.content !== null && isDraft(f)) {
        console.log(`WARNING: ${DIR}/${f} has other content in worktree ${wt.path}`);
        console.log("  Two drafts of one migration; this commit goes on. Check that yours is the one to keep, and leave the other worktree's copy alone.");
        continue;
      }
      console.log(`BLOCKED: ${DIR}/${m.name}`);
      console.log(`  Version stamp ${stamp} is already used by ${f} in worktree ${wt.path}`);
      console.log("  Pick a new, later stamp (rename the file) before committing: `npm run next-migration-stamp` prints a free one.");
      console.log(`  Already committed on this branch? \`node scripts/restamp-migration.mjs ${stamp}\` renames it, its migrations.d record and the record's sha256 pin in one step.`);
      collisions++;
    }
  }
}
process.exit(collisions > 0 ? 1 : 0);
