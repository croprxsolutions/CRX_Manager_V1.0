#!/usr/bin/env node
// Tests the cross-worktree migration stamp check through the real pre-commit
// entry point (scripts/validate-sql.sh), in a scratch repo with two worktrees.
// Run: node scripts/check-migration-stamp-collision.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchHookEnvironment } from "../.claude/hooks/git-test-env.mjs";
import { tempDir } from "./lib/test-temp-dir.mjs";

const VALIDATOR = fileURLToPath(new URL("./validate-sql.sh", import.meta.url));
let pass = 0;

const root = tempDir("stamp-collision-");
const env = scratchHookEnvironment(root);
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};
const write = (dir, name, body) => {
  mkdirSync(join(dir, "supabase/migrations"), { recursive: true });
  writeFileSync(join(dir, "supabase/migrations", name), body);
};
const validate = (cwd) => spawnSync("bash", [VALIDATOR], { cwd, env, encoding: "utf8" });

try {
  const main = join(root, "main");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "user.email", "t@example.test");
  git(main, "config", "user.name", "t");
  write(main, "20260101000000_base.sql", "select 1;\n");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "base");
  const a = join(root, "wt-a");
  const b = join(root, "wt-b");
  git(main, "worktree", "add", "-q", "-b", "a", a);
  git(main, "worktree", "add", "-q", "-b", "b", b);

  // Today's real collision: two sessions pick the same stamp, different names.
  write(a, "20261102220000_fix_1a.sql", "select 'a';\n");
  write(b, "20261102220000_fix_2.sql", "select 'b';\n");
  git(b, "add", "supabase/migrations/20261102220000_fix_2.sql");
  let r = validate(b);
  assert.notEqual(r.status, 0, "reused stamp in another worktree must block the commit\n" + r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /20261102220000_fix_1a\.sql/, "refusal names the other file");
  assert.match((r.stdout + r.stderr).replace(/\\/g, "/"), /wt-a/, "refusal names the other worktree");
  assert.match(r.stdout + r.stderr, /npm run next-migration-stamp/, "refusal names the command that picks a free stamp");
  assert.match(r.stdout + r.stderr, /restamp-migration\.mjs 20261102220000/, "refusal names the one-command rename for this stamp");
  pass++;

  // Same stamp, same name, different content: refused while Dev, staging and main cannot all be read (none exists here).
  write(a, "20261102230000_same.sql", "select 'a';\n");
  write(b, "20261102230000_same.sql", "select 'b';\n");
  git(b, "reset", "-q");
  git(b, "add", "supabase/migrations/20261102230000_same.sql");
  r = validate(b);
  assert.notEqual(r.status, 0, "same name with different content must block\n" + r.stdout);
  pass++;

  // A unique stamp passes.
  git(b, "reset", "-q");
  write(b, "20261102233000_unique.sql", "select 'u';\n");
  git(b, "add", "supabase/migrations/20261102233000_unique.sql");
  r = validate(b);
  assert.equal(r.status, 0, "unique stamp must pass\n" + r.stdout + r.stderr);
  pass++;

  // The identical file (same name, same content, e.g. one from main) in both worktrees passes.
  git(b, "reset", "-q");
  write(a, "20261102240000_shared.sql", "select 'shared';\r\n");
  write(b, "20261102240000_shared.sql", "select 'shared';\n");
  git(b, "add", "supabase/migrations/20261102240000_shared.sql");
  r = validate(b);
  assert.equal(r.status, 0, "identical file in both worktrees must pass\n" + r.stdout + r.stderr);
  pass++;

  // Two new files sharing a stamp in the same commit collide too (Luna review).
  git(b, "reset", "-q");
  write(b, "20261102250000_one.sql", "select 1;\n");
  write(b, "20261102250000_two.sql", "select 2;\n");
  git(b, "add", "supabase/migrations/20261102250000_one.sql", "supabase/migrations/20261102250000_two.sql");
  r = validate(b);
  assert.notEqual(r.status, 0, "same stamp twice in one commit must block\n" + r.stdout);
  pass++;

  // A modified (not newly added) migration is not stamp-checked.
  git(b, "reset", "-q");
  write(a, "20260101000000_other.sql", "select 'x';\n");
  write(b, "20260101000000_base.sql", "select 2;\n");
  git(b, "add", "supabase/migrations/20260101000000_base.sql");
  r = validate(b);
  assert.equal(r.status, 0, "edited existing migration is not stamp-checked\n" + r.stdout + r.stderr);
  pass++;

  // Renaming a committed migration onto another worktree's stamp is a rename, not an add (Codex App P2).
  git(b, "reset", "-q");
  write(a, "20261102260000_taken.sql", "select 'a';\n");
  write(b, "20261102255000_mine.sql", "select 'mine';\n");
  git(b, "add", "supabase/migrations/20261102255000_mine.sql");
  git(b, "commit", "-q", "-m", "mine");
  git(b, "mv", "supabase/migrations/20261102255000_mine.sql", "supabase/migrations/20261102260000_mine.sql");
  r = validate(b);
  assert.notEqual(r.status, 0, "renamed migration onto a used stamp must block\n" + r.stdout + r.stderr);
  pass++;

  // Merging staging stages its landed migrations as ADDED; a stale draft in another worktree must not block them.
  git(b, "reset", "-q", "--hard");
  const landed = "20261102270000_landed.sql";
  write(main, landed, "select 'final';\n");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "landed");
  git(main, "update-ref", "refs/remotes/origin/staging", "HEAD");
  write(a, landed, "select 'old draft';\n");
  write(b, landed, "select 'final';\r\n");
  git(b, "add", `supabase/migrations/${landed}`);
  r = validate(b);
  assert.equal(r.status, 0, "migration identical to origin/staging must pass\n" + r.stdout + r.stderr);
  pass++;

  // The same for a migration that is only in Dev so far, on a branch that carries Dev (staging lacks its fork point).
  git(main, "update-ref", "refs/remotes/origin/Dev", "HEAD");
  const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  git(main, "update-ref", "refs/remotes/origin/staging", git(main, "commit-tree", "-m", "staging without it", emptyTree).trim());
  r = validate(b);
  assert.equal(r.status, 0, "migration identical to origin/Dev must pass\n" + r.stdout + r.stderr);
  git(main, "update-ref", "-d", "refs/remotes/origin/staging");
  assert.notEqual(validate(b).status, 0, "a Dev copy does not count for a branch that is not known to carry Dev");
  git(main, "update-ref", "-d", "refs/remotes/origin/Dev");
  assert.notEqual(validate(b).status, 0, "with neither ref holding it, the stale draft blocks");
  git(main, "update-ref", "refs/remotes/origin/staging", "HEAD");
  pass++;

  // The same name with content that differs from origin/staging is still checked.
  git(b, "reset", "-q");
  write(b, landed, "select 'rewritten';\n");
  git(b, "add", `supabase/migrations/${landed}`);
  r = validate(b);
  assert.notEqual(r.status, 0, "changed copy of a landed migration must still block\n" + r.stdout);
  pass++;

  // A NEW file reusing a landed stamp is still blocked.
  git(b, "reset", "-q");
  rmSync(join(b, "supabase/migrations", landed));
  write(b, "20261102270000_new.sql", "select 'new';\n");
  git(b, "add", "supabase/migrations/20261102270000_new.sql");
  r = validate(b);
  assert.notEqual(r.status, 0, "new file reusing a landed stamp must block\n" + r.stdout);
  pass++;

  // Two drafts of one migration, in no shared branch: a warning, and the commit goes on (Mason, 2027-01-01).
  for (const ref of ["staging", "main", "Dev"]) git(main, "update-ref", `refs/remotes/origin/${ref}`, "HEAD");
  const draft = "20261102280000_draft.sql";
  git(b, "reset", "-q");
  rmSync(join(b, "supabase/migrations/20261102270000_new.sql"));
  write(a, draft, "select 'first draft';\n");
  write(b, draft, "select 'second draft';\n");
  git(b, "add", `supabase/migrations/${draft}`);
  r = validate(b);
  assert.equal(r.status, 0, "another draft of the same migration must not block\n" + r.stdout + r.stderr);
  assert.match(r.stdout, /WARNING: supabase\/migrations\/20261102280000_draft\.sql has other content in worktree .*wt-a/, "the warning names the file and the worktree");
  pass++;

  // A branch that cannot be read, or that has the file: refused as before. Checked for each of the three.
  const head = git(main, "rev-parse", "HEAD").trim();
  write(main, draft, "select 'landed';\n");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "draft landed");
  const landedDraft = git(main, "rev-parse", "HEAD").trim();
  rmSync(join(main, "supabase/migrations", draft));
  for (const ref of ["staging", "main", "Dev"]) {
    git(main, "update-ref", "-d", `refs/remotes/origin/${ref}`);
    assert.notEqual(validate(b).status, 0, `origin/${ref} cannot be read: must block`);
    git(main, "update-ref", `refs/remotes/origin/${ref}`, landedDraft);
    assert.notEqual(validate(b).status, 0, `origin/${ref} has another version: must block`);
    git(main, "update-ref", `refs/remotes/origin/${ref}`, head);
  }
  pass++;

  // The same number under another name stays refused, also beside a draft that only warns.
  write(a, "20261102280000_other.sql", "select 'other';\n");
  r = validate(b);
  assert.notEqual(r.status, 0, "a different migration with the same number must block\n" + r.stdout);
  assert.match(r.stdout, /already used by 20261102280000_other\.sql/);
  pass++;
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`check-migration-stamp-collision: ${pass} passed`);
