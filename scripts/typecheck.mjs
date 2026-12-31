#!/usr/bin/env node
// `npm run typecheck`: the same `tsc --noEmit -p tsconfig.app.json`, but a repeat run on this computer
// reuses TypeScript's own incremental record (.tsbuildinfo), so only changed files are checked again.
// CI (the CI environment variable) always checks from zero: it restores node_modules from a shared
// cache, so a record saved there could come from another branch.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CACHE_DIR = 'node_modules/.cache/typecheck';
const STALE_TEMP_MS = 60 * 60 * 1000;
// Long enough that switching between branches with different keys keeps both records (about 0.6 MB each).
const STALE_RECORD_MS = 7 * 24 * 60 * 60 * 1000;
const KEY_FILES = ['tsconfig.app.json', 'package-lock.json', 'node_modules/.package-lock.json', 'scripts/typecheck.mjs'];
// Folders the type check can read source from.
const SOURCE_DIRS = ['src', 'supabase/functions', 'tests', 'scripts', '.claude/hooks'];

// A file that can change the types of files that never import it: a declaration file, a `declare
// global`/`module`/`namespace` block, or a script with no import or export.
function isAmbient(file, text) {
  return /\.d\.[cm]?ts$/.test(file) || /\bdeclare(?:\s|\/\*[\s\S]*?\*\/|\/\/.*\n)+(global|module|namespace)\b/.test(text)
    || !/^\s*(import|export)\b/m.test(text);
}

// TypeScript's incremental check can miss errors that a new or changed ambient declaration causes in an
// unchanged file (seen here with a new `declare module` file). So the record is named after a hash of
// every ambient file, the config and the installed packages: change any and the next run starts from zero.
export function cacheKey(root) {
  const hash = createHash('sha256');
  const add = (file, content) => hash.update(`\0${file}\0${content.length}\0`).update(content);
  for (const file of KEY_FILES) {
    if (existsSync(path.join(root, file))) add(file, readFileSync(path.join(root, file)));
  }
  for (const dir of SOURCE_DIRS) {
    if (!existsSync(path.join(root, dir))) continue;
    const entries = readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.([cm]?ts|tsx)$/.test(entry.name))
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .sort();
    for (const file of entries) {
      const text = readFileSync(path.join(root, file), 'utf8');
      if (isAmbient(file, text)) add(file, text);
    }
  }
  return hash.digest('hex').slice(0, 32);
}

// Old records for other keys, and temp files left by an interrupted run.
function removeOld(dir, keep, now = Date.now()) {
  for (const name of readdirSync(dir)) {
    if (name === keep) continue;
    try {
      const file = path.join(dir, name);
      if (now - statSync(file).mtimeMs > (name.endsWith('.tmp') ? STALE_TEMP_MS : STALE_RECORD_MS)) rmSync(file);
    } catch { /* another run removed it */ }
  }
}

// Each run works on its own copy of the record and renames it into place at the end, so two type checks
// in one folder, or a run stopped halfway, never leave a half-written record. Any problem with the
// record only means a full check.
export function typecheck({ root, args = [], env = process.env, spawn = spawnSync }) {
  const tsc = [path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', 'tsconfig.app.json'];
  const run = (extra) => spawn(process.execPath, [...tsc, ...extra, ...args], { cwd: root, stdio: 'inherit' }).status ?? 1;
  if (env.CI) return run([]);

  let shared;
  let own;
  try {
    const dir = path.join(root, CACHE_DIR);
    const name = `app-${cacheKey(root)}.tsbuildinfo`;
    shared = path.join(dir, name);
    own = path.join(dir, `${name}.${process.pid}.tmp`);
    mkdirSync(dir, { recursive: true });
    removeOld(dir, name);
    rmSync(own, { force: true });
    try {
      copyFileSync(shared, own);
    } catch (error) {
      // No record yet is the normal first run.
      if (error.code !== 'ENOENT') throw error;
    }
  } catch {
    return run([]);
  }
  const status = run(['--incremental', '--tsBuildInfoFile', own]);
  try {
    renameSync(own, shared);
  } catch {
    rmSync(own, { force: true });
  }
  return status;
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  process.exit(typecheck({ root, args: process.argv.slice(2) }));
}
