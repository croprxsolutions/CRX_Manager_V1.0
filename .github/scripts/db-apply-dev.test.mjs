// The Dev database job must stay on the CRX Dev database: its own project, environment and secret only.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { refuseTarget } from './db-apply.mjs';

const DEV_REF = 'duqbejgonfvkqdkyzupk';
const workflow = readFileSync(new URL('../workflows/db-apply-dev.yml', import.meta.url), 'utf8');
const code = workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
const pooler = (ref) => `postgresql://postgres.${ref}:x@aws-1-us-west-2.pooler.supabase.com:5432/postgres`;

test('the job names only the CRX Dev project, environment and database secret', () => {
  assert.deepEqual([...code.matchAll(/TARGET_REF: (\S+)/g)].map((m) => m[1]), [DEV_REF]);
  assert.deepEqual([...code.matchAll(/environment: (\S+)/g)].map((m) => m[1]), ['dev-db']);
  assert.deepEqual([...new Set([...code.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))].sort(), ['DEV_DB_URL', 'SLACK_ALERTS_WEBHOOK_URL']);
  assert.doesNotMatch(code, /pull_request_target/);
});

test('it writes only on a push to Dev with the switch on', () => {
  assert.match(code, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/Dev'/);
  assert.match(code, /if: vars\.DEV_DB_JOB == 'on'\n\s+shell: bash\n\s+env:\n\s+DB_URL: \S+ secrets\.DEV_DB_URL \}\}\n\s+ALLOW_OUT_OF_ORDER: '1'\n\s+RENAME_RESTAMPS: '1'\n\s+run: node \.github\/scripts\/db-apply\.mjs apply/);
});

test('the script accepts CRX Dev and refuses staging and live under this target', () => {
  assert.equal(refuseTarget(pooler(DEV_REF), DEV_REF), null);
  for (const ref of ['fsnjredpmakbmhwowjjt', 'rhyzpcqhnizqbxphqdkr']) assert.ok(refuseTarget(pooler(ref), DEV_REF));
});

// A throwaway repo with staging, main and Dev, and a PR branch cut from Dev; returns what the stamp check says.
const MIG = 'supabase/migrations';
function stampCheck({ dev = {}, staging = {}, pr }) {
  const repo = mkdtempSync(path.join(tmpdir(), 'dev-stamps-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] });
  const put = (files) => { for (const [n, sql] of Object.entries(files)) { if (sql === null) rmSync(path.join(repo, MIG, `${n}.sql`)); else writeFileSync(path.join(repo, MIG, `${n}.sql`), sql); } };
  const branch = (name, files) => { git('checkout', '-q', '-b', name, 'root'); put(files); git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', name); git('update-ref', `refs/remotes/origin/${name}`, 'HEAD'); };
  try {
    git('init', '-q', '-b', 'root');
    mkdirSync(path.join(repo, MIG), { recursive: true });
    mkdirSync(path.join(repo, 'supabase/baselines'));
    writeFileSync(path.join(repo, 'supabase/baselines/manifest.json'), '{"migrations_high_water":"20260727174805"}');
    writeFileSync(path.join(repo, 'supabase/baselines/one-shot-migrations.json'), '{"one_shot":{}}');
    put({ '20270101000000_base': 'select 0;' });
    git('add', '-A'); git('commit', '-q', '-m', 'root');
    branch('main', {}); branch('staging', staging); branch('Dev', dev);
    git('checkout', '-q', '-b', 'pr'); put(pr); git('add', '-A'); git('commit', '-q', '-m', 'pr');
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./db-apply.mjs', import.meta.url)), 'stamp-check', 'origin/Dev'], { cwd: repo, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

test('a staging migration older than Dev\'s newest passes, but only byte for byte', () => {
  const dev = { '20270105000000_field': 'select 5;' };
  const staging = { '20270103000000_fix': 'select 3;' };
  assert.equal(stampCheck({ dev, staging, pr: staging }).ok, true);
  assert.match(stampCheck({ dev, staging, pr: { '20270103000000_fix': 'select 33;' } }).out, /not newer than 20270105000000/);
  assert.match(stampCheck({ dev, staging, pr: { '20270104000000_own': 'select 4;' } }).out, /not newer than 20270105000000/);
});

test('a Dev migration staging restamped: the old file must go in the same PR, and nothing else may', () => {
  const dev = { '20270105000000_field': 'select 5;', '20270106000000_other': 'select 6;' };
  const staging = { '20270109000000_field': 'select 5;' };
  assert.equal(stampCheck({ dev, staging, pr: { ...staging, '20270105000000_field': null } }).ok, true);
  assert.match(stampCheck({ dev, staging, pr: staging }).out, /Delete 20270105000000_field\.sql in this PR/);
  assert.match(stampCheck({ dev, staging, pr: { ...staging, '20270105000000_field': null, '20270106000000_other': null } }).out, /20270106000000_other\.sql: an existing migration was edited/);
  // Restamped by the PR itself, not by staging: still refused.
  assert.match(stampCheck({ dev, staging: {}, pr: { ...staging, '20270105000000_field': null } }).out, /20270105000000_field\.sql: an existing migration was edited/);
});
