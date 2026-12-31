#!/usr/bin/env node
// Runs each check script as a command and compares its answers, then imports it and expects silence.
// Works on copies, so no link ever points at the real checkout.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchHookEnvironment } from '../.claude/hooks/git-test-env.mjs';
import { tempDir } from './lib/test-temp-dir.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = tempDir('crx-check-commands-');
const scratch = path.join(temp, 'scratch');
const env = scratchHookEnvironment(scratch);
const git = (...args) => {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: scratch, env, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};
const write = (file, text) => {
  mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
  writeFileSync(path.join(scratch, file), text);
};
const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };

mkdirSync(scratch);
git('init', '-q', '-b', 'main');
write('README.md', 'base\n');
const base = commit('base');
git('update-ref', 'refs/remotes/origin/main', base);
write('supabase/migrations/20260102000000_made_up.sql', 'create table public.made_up (id bigint);\n');
write('docs/reference/migrations.d/20260102000000_made_up.md', 'made-up record\n');
write('supabase/functions/made-up/index.ts','export {};\n');
write('src/made-up.test.ts', "readFileSync('supabase/functions/made-up/index.ts');\n");
const head = commit('candidate');
write('scripts/smoke/smoke-specs.json', JSON.stringify({ specs: { live: { chain: 'made-up.sql' } } }));
write('scripts/smoke/made-up.sql', 'delete from public.made_up;\n');
git('add', '-A');

const zero = '0'.repeat(40);
const pushed = `refs/heads/x ${head} refs/heads/x ${zero}\n`;
const noTools = { ...Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'PATH')), PATH: scratch }; // no gh lookup
const cases = [
  { script: 'check-taha-branch-push.mjs', input: `refs/heads/x ${head} refs/heads/taha/made-up ${zero}\n`, env: noTools, status: 1, output: /push blocked: taha\/made-up/ },
  { script: 'prepush-needs-build.mjs', input: pushed, status: 0, output: /^build$/m },
  { script: 'prepush-needs-build.mjs', args: ['--map'], input: pushed, status: 0, output: /^check$/m },
  { script: 'prepush-needs-build.mjs', args: ['--pins'], input: pushed, status: 0, output: /^check$/m },
  { script: 'prepush-needs-build.mjs', args: ['--freshness'], input: pushed, status: 0, output: /^check$/m },
  { script: 'prepush-needs-build.mjs', args: ['--registry'], input: pushed, status: 0, output: /^check$/m },
  { script: 'prepush-needs-build.mjs', args: ['--freshness-files'], input: pushed, status: 0, output: /^supabase\/migrations\/20260102000000_made_up\.sql$/m },
  { script: 'prepush-needs-build.mjs', args: ['--edge-tests'], input: pushed, status: 0, output: /^src\/made-up\.test\.ts$/m },
  { script: 'prepush-needs-build.mjs', args: ['--all-deletes'], input: `(delete) ${zero} refs/heads/x ${head}\n`, status: 0, output: /^deletes$/m },
  { script: 'check-staged-smoke-chains.mjs', status: 1, output: /scripts\/smoke\/made-up\.sql/ },
  { script: 'check-migration-hard-rules.mjs', args: ['--base', base, '--head', head], status: 1, output: /public\.made_up/ },
  { script: 'check-migration-drift.mjs', status: 2, output: /pass --live or --rows/ },
];

const scripts = [...new Set(cases.map((c) => c.script))];
const folders = {};
// "older": the scripts as an older Node reads them, which has no import.meta.main.
for (const node of ['current', 'older']) {
  const folder = path.join(temp, node);
  mkdirSync(path.join(folder, 'scripts'), { recursive: true });
  cpSync(path.join(repoRoot, '.claude', 'hooks'), path.join(folder, '.claude', 'hooks'), { recursive: true });
  for (const script of scripts) {
    const source = readFileSync(path.join(repoRoot, 'scripts', script), 'utf8');
    writeFileSync(path.join(folder, 'scripts', script), node === 'older' ? source.replace('import.meta.main ??', 'undefined ??') : source);
  }
  symlinkSync(folder, `${folder}-second`, 'junction');
  folders[`its first name, ${node} Node`] = folder;
  folders[`its second name, ${node} Node`] = `${folder}-second`;
  folders[`its long name, ${node} Node`] = path.toNamespacedPath(folder);
}

for (const { script, args = [], input = '', env: caseEnv = env, status, output } of cases) {
  for (const [name, folder] of Object.entries(folders)) {
    const result = spawnSync(process.execPath, [path.join(folder, 'scripts', script), ...args], { cwd: scratch, env: caseEnv, input, encoding: 'utf8' });
    const label = `${script} ${args[0] ?? ''} by ${name}`;
    assert.equal(result.status, status, `${label} must exit ${status}: ${result.stdout}${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, output, label);
  }
}

// Imported by another command, a script does nothing, even with input it would speak up about.
for (const node of ['current', 'older']) {
  for (const { script, args = [], input = '', env: caseEnv = env } of cases) {
    const file = path.join(temp, node, 'scripts', script);
    const importer = path.join(temp, node, 'importer.mjs');
    writeFileSync(importer, `await import(${JSON.stringify(pathToFileURL(file).href)});\nconsole.log('imported');\n`);
    const result = spawnSync(process.execPath, [importer, ...args], { cwd: scratch, env: caseEnv, input, encoding: 'utf8' });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, 'imported\n', ''], `${script} ${args[0] ?? ''} imported, ${node} Node`);
  }
}
// The older-Node copies really took the other branch.
for (const script of scripts) {
  assert.match(readFileSync(path.join(temp, 'older', 'scripts', script), 'utf8'), /undefined \?\? Boolean\(/, `${script} asks Node whether it is the command`);
}

console.log(`check-scripts-as-commands: ${cases.length} checks answer the same by ${Object.keys(folders).length} folder names`);
