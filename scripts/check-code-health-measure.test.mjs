// The local measurement cache: it must notice every change and drop anything it cannot trust.
// Imported by check-code-health.test.mjs, so `npm run check:code-health` runs it.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cacheSignature, measureSource } from './check-code-health-measure.mjs';

const project = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'code-health-')));
try {
  const cacheDirectory = path.join(project, 'cache');
  const measure = (options = { cacheDirectory }) =>
    measureSource(project, { ...options, eslintOptions: { overrideConfigFile: true } });
  const put = (name, text) => writeFileSync(path.join(project, name), text);
  const cacheFile = (suffix) => path.join(cacheDirectory, readdirSync(cacheDirectory).find((name) => name.endsWith(suffix)));
  mkdirSync(path.join(project, 'src'));
  put('src/a.jsx', 'export const A = () => <div />;\n');
  put('src/b.js', 'export function b(one, two) { return one + two; }\n');
  const clean = { size: {}, nativeControls: {} };
  assert.deepEqual(await measure(), clean, 'a clean project measures clean, cold');
  assert.deepEqual(await measure(), clean, 'and warm');

  put('src/a.jsx', 'export const A = () => <select />;\n');
  put('src/b.js', 'export function b(a, c, d, e, f, g) { return a + c + d + e + f + g; }\n');
  const dirty = {
    size: { 'src/b.js': { 'max-params b': 1 } },
    nativeControls: { 'src/a.jsx': { selects: 1, dateTimeInputs: 0 } },
  };
  assert.deepEqual(await measure(), dirty, 'a changed file is measured again');
  assert.deepEqual(await measure(), dirty, 'a warm run reports the same debt');
  assert.deepEqual(await measure({}), dirty, 'and so does a run without the cache');

  // Prove the warm run really reads the cache, then that a damaged one is dropped.
  const summary = cacheFile('.files.json');
  const stored = JSON.parse(readFileSync(summary, 'utf8'));
  stored.files['src/a.jsx'].native = {};
  writeFileSync(summary, JSON.stringify(stored));
  assert.deepEqual(await measure(), dirty, 'an altered cache fails its checksum and everything is measured again');
  for (const suffix of ['.files.json', '.eslint.json']) {
    writeFileSync(cacheFile(suffix), '{not json');
    assert.deepEqual(await measure(), dirty, `a corrupt ${suffix} falls back to a full measure`);
    rmSync(cacheFile(suffix));
    assert.deepEqual(await measure(), dirty, `a missing ${suffix} falls back to a full measure`);
  }
  put('blocked', '');
  assert.deepEqual(await measure({ cacheDirectory: path.join(project, 'blocked') }), dirty,
    'an unusable cache folder does not stop the check');

  const signature = cacheSignature(project);
  assert.notEqual(cacheSignature(project, 'v0.0.0'), signature, 'another Node version starts a new cache');
  for (const name of ['eslint.config.js', 'package-lock.json', 'node_modules/eslint/package.json']) {
    mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    const before = cacheSignature(project);
    put(name, '{"version":"0.0.0"}');
    assert.notEqual(cacheSignature(project), before, `a changed ${name} starts a new cache`);
    rmSync(path.join(project, name));
  }
} finally {
  rmSync(project, { recursive: true, force: true });
}
console.log('PASS - code-health cache notices changes and falls back to a full measure.');
