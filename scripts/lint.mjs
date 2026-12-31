#!/usr/bin/env node
// `npm run lint`: the same `eslint . --max-warnings=0`, but a repeat run on this computer reuses ESLint's
// cache, so only files whose content changed are linted again. CI (the CI environment variable) always
// lints from zero: it restores node_modules from a shared cache, so a cache saved there could come from
// another branch.
//
// ESLint keys each cached result on the file's content and the config's settings, NOT on the source of
// eslint-local-rules/ or on which package versions are installed. So the cache file is named after a hash
// of those: change any of them and every file is linted again.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CACHE_DIR = 'node_modules/.cache/lint';
// Everything besides the linted file that can change a lint result. scripts/lint.test.mjs fails if the
// config or a local rule starts reading a file that is not listed here.
export const KEY_FILES = ['eslint.config.js', 'eslint-local-rules.cjs', 'package.json', 'package-lock.json',
  'node_modules/.package-lock.json', 'scripts/lint.mjs'];
export const KEY_DIRS = ['eslint-local-rules'];
const STALE_TEMP_MS = 60 * 60 * 1000;
// Lint threads for a run that has every file to read (CI, or no cache yet). With a cache, starting the
// threads costs more than linting the few changed files, and ESLint prints a warning about it.
const FULL_RUN = ['--concurrency=4'];

export function cacheKey(root, nodeVersion = process.version) {
  const files = [...KEY_FILES];
  for (const dir of KEY_DIRS) {
    for (const entry of readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
    }
  }
  const hash = createHash('sha256').update(nodeVersion);
  for (const file of files.sort()) {
    const content = readFileSync(path.join(root, file));
    hash.update(`\0${file}\0${content.length}\0`).update(content);
  }
  return hash.digest('hex').slice(0, 32);
}

// Caches for other keys, and temp files left by an interrupted run.
function removeOld(dir, keep, now = Date.now()) {
  for (const name of readdirSync(dir)) {
    if (name === keep) continue;
    try {
      const file = path.join(dir, name);
      if (!name.endsWith('.tmp') || now - statSync(file).mtimeMs > STALE_TEMP_MS) rmSync(file);
    } catch { /* another run removed it */ }
  }
}

// Each run works on its own copy of the cache and renames it into place at the end, so two lints in one
// folder, or a run stopped halfway, never leave a half-written cache. Any problem with the cache only
// means a full lint.
export function lint({ root, args = [], env = process.env, spawn = spawnSync }) {
  const eslint = [path.join(root, 'node_modules/eslint/bin/eslint.js'), '.', '--max-warnings=0'];
  const run = (extra) => spawn(process.execPath, [...eslint, ...extra, ...args], { cwd: root, stdio: 'inherit' }).status ?? 1;
  if (env.CI) return run(FULL_RUN);

  let shared;
  let own;
  let threads = [];
  try {
    const dir = path.join(root, CACHE_DIR);
    const name = `${cacheKey(root)}.json`;
    shared = path.join(dir, name);
    own = path.join(dir, `${name}.${process.pid}.tmp`);
    mkdirSync(dir, { recursive: true });
    removeOld(dir, name);
    rmSync(own, { force: true });
    try {
      copyFileSync(shared, own);
    } catch (error) {
      // No cache yet is the normal first run.
      if (error.code !== 'ENOENT') throw error;
      threads = FULL_RUN;
    }
  } catch {
    return run(FULL_RUN);
  }
  const status = run([...threads, '--cache', '--cache-strategy', 'content', '--cache-location', own]);
  // 0 is clean and 1 is lint problems. Anything else is ESLint failing to run, which a damaged cache can
  // cause, so drop the cache and lint from zero.
  if (status > 1) {
    rmSync(own, { force: true });
    rmSync(shared, { force: true });
    return run(FULL_RUN);
  }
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
  process.exit(lint({ root, args: process.argv.slice(2) }));
}
