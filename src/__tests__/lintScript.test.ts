// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/lint.mjs is a Node script behind `npm run lint`.
// @ts-expect-error -- it deliberately has no declaration file.
import { CACHE_DIR, KEY_DIRS, KEY_FILES, cacheKey, lint } from '../../scripts/lint.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
let root: string;

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'crx-lint-'));
  for (const file of KEY_FILES) write(file, file);
  write('eslint-local-rules/rules/one.cjs', 'one');
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function fakeEslint(status = 0) {
  const calls: string[][] = [];
  const spawn = (_node: string, args: string[]) => {
    calls.push(args);
    const at = args.indexOf('--cache-location');
    if (at !== -1) writeFileSync(args[at + 1], `run ${calls.length}`);
    return { status };
  };
  return { calls, spawn };
}

describe('npm run lint wrapper', () => {
  it('lints from zero in CI', () => {
    const eslint = fakeEslint();
    lint({ root, env: { CI: 'true' }, spawn: eslint.spawn });
    expect(eslint.calls[0].slice(1)).toEqual(['.', '--max-warnings=0', '--concurrency=4']);
  });

  it('keeps one cache, named after the current rules', () => {
    const eslint = fakeEslint();
    lint({ root, env: {}, spawn: eslint.spawn });
    write('eslint-local-rules/rules/one.cjs', 'changed');
    lint({ root, env: {}, spawn: eslint.spawn });
    expect(eslint.calls[1]).toContain('content');
    expect(readdirSync(path.join(root, CACHE_DIR))).toEqual([`${cacheKey(root)}.json`]);
  });

  it('uses four threads only when there is no cache to start from', () => {
    const eslint = fakeEslint();
    lint({ root, env: {}, spawn: eslint.spawn });
    lint({ root, env: {}, spawn: eslint.spawn });
    expect(eslint.calls.map((args) => args.includes('--concurrency=4'))).toEqual([true, false]);
    expect(eslint.calls.every((args) => args.includes('--cache'))).toBe(true);
  });

  it('starts a new cache when a rule, the config, a package or Node changes', () => {
    const keys = [cacheKey(root)];
    for (const file of [...KEY_FILES, 'eslint-local-rules/rules/one.cjs', 'eslint-local-rules/rules/two.cjs']) {
      write(file, `changed ${file}`);
      keys.push(cacheKey(root));
    }
    keys.push(cacheKey(root, 'v0.0.0'));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('returns the exit code of eslint, and a failure when eslint never ran', () => {
    expect(lint({ root, env: {}, spawn: fakeEslint(1).spawn })).toBe(1);
    expect(lint({ root, env: {}, spawn: () => ({ status: null }) })).toBe(1);
  });

  it('drops the cache and lints from zero when ESLint fails to run', () => {
    lint({ root, env: {}, spawn: fakeEslint().spawn });
    const calls: string[][] = [];
    const spawn = (_node: string, args: string[]) => {
      calls.push(args);
      return { status: args.includes('--cache') ? 2 : 0 };
    };
    expect(lint({ root, env: {}, spawn })).toBe(0);
    expect(calls[1]).not.toContain('--cache');
    expect(calls[1]).toContain('--concurrency=4');
    expect(existsSync(path.join(root, CACHE_DIR, `${cacheKey(root)}.json`))).toBe(false);
  });

  it('covers every local file the config and local rules load', () => {
    const rules = readdirSync(path.join(repo, 'eslint-local-rules'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.cjs'))
      .map((file) => `eslint-local-rules/${file.replaceAll('\\', '/')}`);
    for (const file of ['eslint.config.js', 'eslint-local-rules.cjs', ...rules]) {
      const loads = readFileSync(path.join(repo, file), 'utf8').matchAll(/(?:\brequire\(\s*|\bimport\(\s*|^\s*(?:import|export)\b[^'"\n]*|^\s*\}\s*from\s*)['"](\.[^'"]+)['"]/gm);
      for (const [, target] of loads) {
        const loaded = path.posix.join(path.posix.dirname(file), target);
        const covered = KEY_FILES.includes(loaded) || KEY_DIRS.some((dir: string) => loaded.startsWith(`${dir}/`));
        expect(covered, `${file} loads ${loaded}; add it to scripts/lint.mjs KEY_FILES`).toBe(true);
      }
    }
  });

  it('turns on no type-aware rule', () => {
    // Type-aware rules read other files, so a cached answer for one file could be out of date.
    const config = readFileSync(path.join(repo, 'eslint.config.js'), 'utf8');
    expect(config).not.toMatch(/projectService|parserOptions|TypeChecked|eslint-plugin-import/);
  });

  it('no local rule reads another file or the environment', () => {
    // A rule that did would give a cached answer that the cache key cannot see.
    for (const file of readdirSync(path.join(repo, 'eslint-local-rules/rules'))) {
      const source = readFileSync(path.join(repo, 'eslint-local-rules/rules', file), 'utf8');
      expect(source, file).not.toMatch(/['"](?:node:)?(?:fs|fs\/promises|child_process)['"]|process\.env|parserServices/);
    }
  });
});
