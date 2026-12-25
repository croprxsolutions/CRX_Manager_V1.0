// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/typecheck.mjs is a Node script behind `npm run typecheck`.
// @ts-expect-error -- it deliberately has no declaration file.
import { CACHE_DIR, cacheKey, typecheck } from '../../scripts/typecheck.mjs';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'crx-typecheck-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const shared = () => path.join(root, CACHE_DIR, `app-${cacheKey(root)}.tsbuildinfo`);
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

// Stands in for tsc: records its arguments and writes the record it was told to write.
function fakeTsc(status = 0) {
  const calls: { args: string[]; before: string | null }[] = [];
  const spawn = (_node: string, args: string[]) => {
    const at = args.indexOf('--tsBuildInfoFile');
    const file = at === -1 ? null : args[at + 1];
    calls.push({ args, before: file && existsSync(file) ? readFileSync(file, 'utf8') : null });
    if (file) writeFileSync(file, `run ${calls.length}`);
    return { status };
  };
  return { calls, spawn };
}

describe('npm run typecheck wrapper', () => {
  it('checks from zero in CI, even when a record exists', () => {
    mkdirSync(path.dirname(shared()), { recursive: true });
    writeFileSync(shared(), 'restored from a shared cache');
    const tsc = fakeTsc();
    typecheck({ root, env: { CI: 'true' }, spawn: tsc.spawn });
    expect(tsc.calls[0].args.slice(1)).toEqual(['--noEmit', '-p', 'tsconfig.app.json']);
  });

  it('hands the previous record to the next run and leaves no temp file', () => {
    const tsc = fakeTsc();
    typecheck({ root, env: {}, spawn: tsc.spawn });
    typecheck({ root, env: {}, spawn: tsc.spawn });
    expect(tsc.calls.map((call) => call.before)).toEqual([null, 'run 1']);
    expect(tsc.calls[0].args).toContain('--incremental');
    expect(readFileSync(shared(), 'utf8')).toBe('run 2');
    expect(readdirSync(path.dirname(shared()))).toEqual([path.basename(shared())]);
  });

  it('starts from zero when a declaration that reaches other files, the config or a package changes', () => {
    const tsc = fakeTsc();
    const changes: [string, string][] = [
      ['src/augment.ts', "export {};\ndeclare module './types' { interface Row { extra: string } }"],
      ['src/globals.ts', 'export {};\ndeclare global { interface Window { extra: string } }'],
      ['src/shim.d.ts', "declare module 'some-package';"],
      ['src/commented.ts', "export {};\ndeclare /* why */ module './types' { interface Row { more: string } }"],
      ['src/script.ts', 'const everywhere = 1;'],
      ['tsconfig.app.json', '{}'],
      ['package-lock.json', '{}'],
      ['node_modules/.package-lock.json', '{}'],
    ];
    typecheck({ root, env: {}, spawn: tsc.spawn });
    for (const [file, text] of changes) {
      write(file, text);
      typecheck({ root, env: {}, spawn: tsc.spawn });
    }
    expect(tsc.calls.map((call) => call.before)).toEqual(Array(changes.length + 1).fill(null));
  });

  it('keeps the record when an ordinary source file changes', () => {
    write('src/page.ts', 'export const a = 1;');
    const tsc = fakeTsc();
    typecheck({ root, env: {}, spawn: tsc.spawn });
    write('src/page.ts', 'export const a = 2;');
    typecheck({ root, env: {}, spawn: tsc.spawn });
    expect(tsc.calls[1].before).toBe('run 1');
  });

  it('keeps the record of another branch for a week, then removes it', () => {
    const tsc = fakeTsc();
    typecheck({ root, env: {}, spawn: tsc.spawn });
    const first = shared();
    write('tsconfig.app.json', '{"other":"branch"}');
    typecheck({ root, env: {}, spawn: tsc.spawn });
    rmSync(path.join(root, 'tsconfig.app.json'));
    typecheck({ root, env: {}, spawn: tsc.spawn });
    expect(tsc.calls.map((call) => call.before)).toEqual([null, null, 'run 1']);

    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    utimesSync(first, old, old);
    write('tsconfig.app.json', '{"other":"branch"}');
    typecheck({ root, env: {}, spawn: tsc.spawn });
    expect(tsc.calls[3].before).toBe('run 2');
    expect(existsSync(first)).toBe(false);
  });

  it('returns the exit code of tsc, and a failure when tsc never ran', () => {
    expect(typecheck({ root, env: {}, spawn: fakeTsc(2).spawn })).toBe(2);
    expect(typecheck({ root, env: {}, spawn: () => ({ status: null }) })).toBe(1);
  });
});
