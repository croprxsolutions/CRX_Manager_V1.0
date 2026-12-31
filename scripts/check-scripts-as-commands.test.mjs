#!/usr/bin/env node
// Runs each hook and check script as a command and compares its answers, then imports it and expects silence.
// Works on copies, so no link ever points at the real checkout.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratchHookEnvironment } from '../.claude/hooks/git-test-env.mjs';
import { tempDir } from './lib/test-temp-dir.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = tempDir('crx-check-commands-');
const scratch = path.join(temp, 'scratch');
const env = scratchHookEnvironment(scratch);
delete env.CRX_PHASE3_PRIVATE_ARTIFACT_DIR;
env.CRX_HOOK_TIMING_DIR = path.join(temp, 'hook-timing');
const git = (...args) => {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: scratch, env, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};
const writeIn = (folder, file, text) => {
  mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  writeFileSync(path.join(folder, file), text);
};
const write = (file, text) => writeIn(scratch, file, text);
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
const session = 'made-up-session';
write('.claude/session-state/pr-claims.json', JSON.stringify({ 'claude/made-up': { session, action: 'merge', at: new Date().toISOString() } }));

const withPath = (value) => ({ ...Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'PATH')), PATH: value });
const noTools = withPath(scratch); // no git, gh or npm lookup
// A stand-in gh: Node under that name, so `gh pr view` runs the file `pr` in the folder it starts in.
const tools = path.join(temp, 'tools');
const ghFolder = path.join(temp, 'open-pr');
mkdirSync(tools);
if (process.platform === 'win32') copyFileSync(process.execPath, path.join(tools, 'gh.exe'));
else symlinkSync(process.execPath, path.join(tools, 'gh'));
writeIn(ghFolder, 'pr', 'console.log(JSON.stringify({ number: 1, state: "OPEN" }));\n');
const standInGh = withPath([tools, env.PATH ?? env.Path].join(path.delimiter));

const json = JSON.stringify;
const shellCall = (command, cwd = scratch) => json({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: session });
// The Stop hook speaks once per session, so every run is a new session with its own waiting PR.
let stops = 0;
const stopCall = () => {
  const id = `stop-${stops += 1}`;
  write(`.claude/session-state/staging-proof-pending-${id}.json`, '[1]');
  return json({ hook_event_name: 'Stop', cwd: scratch, session_id: id });
};

const zero = '0'.repeat(40);
const pushed = `refs/heads/x ${head} refs/heads/x ${zero}\n`;
const denied = /"permissionDecision":"deny"/;
const cases = [
  { script: 'scripts/check-taha-branch-push.mjs', input: `refs/heads/x ${head} refs/heads/taha/made-up ${zero}\n`, env: noTools, status: 1, output: /push blocked: taha\/made-up/ },
  { script: 'scripts/prepush-needs-build.mjs', input: pushed, status: 0, output: /^build$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--map'], input: pushed, status: 0, output: /^check$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--pins'], input: pushed, status: 0, output: /^check$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--freshness'], input: pushed, status: 0, output: /^check$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--registry'], input: pushed, status: 0, output: /^check$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--freshness-files'], input: pushed, status: 0, output: /^supabase\/migrations\/20260102000000_made_up\.sql$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--edge-tests'], input: pushed, status: 0, output: /^src\/made-up\.test\.ts$/m },
  { script: 'scripts/prepush-needs-build.mjs', args: ['--all-deletes'], input: `(delete) ${zero} refs/heads/x ${head}\n`, status: 0, output: /^deletes$/m },
  { script: 'scripts/check-staged-smoke-chains.mjs', status: 1, output: /scripts\/smoke\/made-up\.sql/ },
  { script: 'scripts/check-migration-hard-rules.mjs', args: ['--base', base, '--head', head], status: 1, output: /public\.made_up/ },
  { script: 'scripts/check-migration-drift.mjs', status: 2, output: /pass --live or --rows/ },

  { script: '.claude/hooks/merge-guard-launcher.mjs', input: 'not a tool call', status: 0, output: denied },
  { script: '.claude/hooks/sql-column-check.mjs', input: json({ tool_name: 'mcp__supabase__execute_sql', tool_input: { query: 'select m.nope from made_up m' } }), status: 0, output: denied },
  { script: '.claude/hooks/prompt-router.mjs', input: json({ prompt: 'skip coderabbit', cwd: scratch, session_id: session }), status: 0, output: /CODERABBIT SKIP NOT RECORDED/ },
  { script: '.claude/hooks/posttool-router.mjs', input: json({ tool_name: 'MultiEdit', tool_input: { file_path: 'src/pages/MadeUp.tsx' }, cwd: scratch }), env: { ...env, CRX_AGENT_SURFACE: 'codex' }, status: 0, output: /UI reminder/ },
  { script: '.claude/hooks/staging-proof-reminder.mjs', input: stopCall, env: noTools, status: 0, output: /"decision":"block"/ },
  { script: '.claude/hooks/migration-rename-warn.mjs', input: shellCall('git mv supabase/migrations/1_a.sql supabase/migrations/2_a.sql', ghFolder), env: standInGh, status: 0, output: /Renumbering is the merge captain's job/ },
  { script: '.claude/hooks/ready-claim-warning.mjs', input: json({ tool_input: { message: '#11 READY' }, cwd: scratch, session_id: session }), env: standInGh, status: 0, output: /LANDING CLAIM STILL HELD/ },
  { script: '.codex/hooks/production-action-guard.mjs', input: shellCall('gh pr merge 1 --squash'), env: standInGh, status: 0, output: denied },
  { script: '.codex/hooks/codex-hook-adapter.mjs', status: 1, output: /hook script path is required/ },

  // The copies have no node_modules, so a check that runs must fail.
  { script: 'scripts/typecheck.mjs', status: 1, output: /Cannot find module/ },
  { script: 'scripts/lint.mjs', status: 1, output: /Cannot find module/ },
  { script: 'scripts/npm-audit-gate.mjs', env: noTools, status: 2, output: /failed closed/ },
  { script: 'scripts/classify-ci-scope.mjs', args: ['--made-up'], status: 2, output: /failed closed/ },
  { script: 'scripts/run-correction-guards.mjs', args: ['made-up'], status: 1, output: /0 of 1 guard suites passed/ },
  { script: 'scripts/run-agent-workflow-tests.mjs', status: 1, output: /FAILED: node scripts\/made-up-suite\.mjs/ },
  { script: 'scripts/validate-sql-migrations-scan.mjs', input: 'supabase/migrations/20260102000000_made_up.sql\n', status: 0, output: /^COUNTS 0 0$/m },
  { script: 'scripts/sync-agent-workflows.mjs', args: ['--made-up'], status: 2, output: /Usage:/ },
  { script: 'scripts/pr-readiness.mjs', status: 2, output: /usage:/ },
  { script: 'scripts/guard-claim-audit.mjs', args: ['--report'], status: 0, output: /guard-claim audit/ },
  { script: 'scripts/agent-health-check.mjs', env: noTools, status: 1, output: /required check\(s\) failed/ },
  { script: 'scripts/write-codex-push-proof.mjs', args: ['--made-up'], status: 2, output: /Unknown argument/ },
  { script: 'scripts/luna-review.mjs', args: ['--made-up'], status: 2, output: /DID NOT RUN/ },
  { script: 'scripts/run-claude-review.mjs', args: ['--made-up'], status: 1, output: /Unknown argument/ },
  { script: 'scripts/next-migration-stamp.mjs', args: ['--made-up'], status: 2, output: /usage:/ },
  { script: 'scripts/staging-db-readonly.mjs', status: 1, output: /usage:/ },
  { script: 'scripts/install-git-hooks.mjs', env: noTools, status: 0, output: /could not set core\.hooksPath/ },
  { script: 'scripts/smoke/run-smoke.mjs', args: ['--spec', 'other'], status: 2, output: /no spec covers/ },
  { script: 'scripts/smoke/check-smoke-not-null-inserts.mjs', status: 0, output: /PASS: 1 live smoke chains/ },
  { script: 'scripts/regenerate-schema-registry.mjs', args: ['--staging'], status: 1, output: /--staging needs/ },
  // Its run-sweeps.mjs is a stand-in that fails, so it stops before it would ask for a login.
  { script: 'scripts/db-invariant-sweeps/run-live.mjs', env: noTools, status: 3, output: /made-up stop/ },
  { script: 'scripts/verify-supplier-pricing-phase3-classification-manifest.mjs', status: 1, output: /snapshot path required/ },
  { script: 'scripts/verify-supplier-pricing-phase3-owner-decision-sheet.mjs', status: 1, output: /snapshot path required/ },
];

const scripts = [...new Set(cases.map((c) => c.script))];
const folders = {};
const copied = (source) => statSync(source).isDirectory() || (/\.(?:mjs|json)$/.test(source) && !source.endsWith('.test.mjs'));
// "older": the scripts as an older Node reads them, which has no import.meta.main.
for (const node of ['current', 'older']) {
  const folder = path.join(temp, node);
  for (const part of ['.claude/hooks', '.codex/hooks', '.github/scripts', 'scripts']) {
    cpSync(path.join(repoRoot, part), path.join(folder, part), { recursive: true, filter: copied });
  }
  writeIn(folder, '.claude/schema-registry.json', json({ columns: { made_up: ['id'] } }));
  writeIn(folder, 'supabase/migrations/20260101000000_made_up.sql', 'select 1;\n');
  for (const kind of ['skills', 'commands']) mkdirSync(path.join(folder, '.claude', kind));
  writeIn(folder, 'scripts/smoke/smoke-specs.json', json({ specs: { live: { chain: 'made-up.sql', covers: ['made_up'], area: ['billing'] } } }));
  writeIn(folder, 'scripts/smoke/made-up.sql', 'select 1;\n');
  writeIn(folder, 'scripts/made-up-suite.mjs', 'process.exit(1);\n');
  writeIn(folder, 'scripts/db-invariant-sweeps/run-sweeps.mjs', "console.error('made-up stop');\nprocess.exit(1);\n");
  // No copy can find the real Codex app or a real database login.
  writeIn(folder, 'scripts/lib/local-codex.mjs', "export function localCodexExecutable() { throw new Error('made-up stop'); }\n");
  writeIn(folder, 'scripts/lib/supabase-credential.mjs', "export const CREDENTIAL_TARGET = 'made-up';\nexport function readCredentialToken() { throw new Error('made-up stop'); }\n");
  writeIn(folder, 'package.json', json({ scripts: {
    'made-up': 'node scripts/made-up-suite.mjs',
    'test:agent-workflows': 'node scripts/run-agent-workflow-tests.mjs',
    'test:agent-workflows:suites': 'node scripts/made-up-suite.mjs',
  } }));
  if (node === 'older') {
    for (const script of scripts) {
      const source = readFileSync(path.join(folder, script), 'utf8');
      writeFileSync(path.join(folder, script), source.replace('import.meta.main ??', 'undefined ??'));
    }
  }
  symlinkSync(folder, `${folder}-second`, 'junction');
  folders[`its first name, ${node} Node`] = folder;
  folders[`its second name, ${node} Node`] = `${folder}-second`;
  folders[`its long name, ${node} Node`] = path.toNamespacedPath(folder);
}

const run = (file, { args = [], input = '', env: caseEnv = env }) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [file, ...args], { cwd: scratch, env: caseEnv });
  const result = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (chunk) => { result.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { result.stderr += chunk; });
  child.on('error', reject);
  child.on('close', (status) => resolve({ ...result, status }));
  child.stdin.on('error', () => {}); // a script may exit without reading its input
  child.stdin.end(typeof input === 'function' ? input() : input);
});

const failures = [];
const jobs = cases.flatMap((c) => Object.entries(folders).map(([name, folder]) => async () => {
  const { status, stdout, stderr } = await run(path.join(folder, c.script), c);
  if (status !== c.status || !c.output.test(`${stdout}${stderr}`)) {
    failures.push(`${c.script} ${c.args?.[0] ?? ''} by ${name}: exit ${status}, not ${c.status} with ${c.output}: ${stdout}${stderr}`);
  }
}));
// Imported by another command, a script does nothing, even with input it would speak up about.
for (const node of ['current', 'older']) {
  cases.forEach((c, index) => {
    const importer = path.join(temp, node, `importer-${index}.mjs`);
    writeFileSync(importer, `await import(${json(pathToFileURL(path.join(temp, node, c.script)).href)});\nconsole.log('imported');\n`);
    jobs.push(async () => {
      const { status, stdout, stderr } = await run(importer, c);
      if (status !== 0 || stdout !== 'imported\n' || stderr) failures.push(`${c.script} ${c.args?.[0] ?? ''} imported, ${node} Node: exit ${status}: ${stdout}${stderr}`);
    });
  });
}
await Promise.all(Array.from({ length: 4 }, async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await job(); }));
assert.equal(failures.length, 0, `${failures.length} wrong answers:\n${failures.join('\n')}`);

// The older-Node copies really took the other branch.
for (const script of scripts) {
  assert.match(readFileSync(path.join(temp, 'older', script), 'utf8'), /undefined \?\? (?:Boolean|isEntryPoint)\(/, `${script} asks Node whether it is the command`);
}

console.log(`check-scripts-as-commands: ${cases.length} checks answer the same by ${Object.keys(folders).length} folder names`);
