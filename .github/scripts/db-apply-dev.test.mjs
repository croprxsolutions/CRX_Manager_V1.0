// The Dev database job must stay on the CRX Dev database: its own project, environment and secret only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { refuseTarget } from './db-apply.mjs';

const DEV_REF = 'duqbejgonfvkqdkyzupk';
const workflow = readFileSync(new URL('../workflows/db-apply-dev.yml', import.meta.url), 'utf8');
const code = workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
const pooler = (ref) => `postgresql://postgres.${ref}:x@aws-1-us-west-2.pooler.supabase.com:5432/postgres`;

test('the job names only the CRX Dev project, environment and database secret', () => {
  assert.deepEqual([...code.matchAll(/TARGET_REF: (\S+)/g)].map((m) => m[1]), [DEV_REF]);
  assert.deepEqual([...code.matchAll(/environment: (\S+)/g)].map((m) => m[1]), ['dev-db']);
  assert.deepEqual([...new Set([...code.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))].sort(), ['DEV_DB_URL', 'SLACK_ALERTS_WEBHOOK_URL']);
  assert.doesNotMatch(code, /RENAME_RESTAMPS|pull_request_target/);
});

test('it writes only on a push to Dev with the switch on', () => {
  assert.match(code, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/Dev'/);
  assert.match(code, /if: vars\.DEV_DB_JOB == 'on'\n\s+shell: bash\n\s+env:\n\s+DB_URL: \S+ secrets\.DEV_DB_URL \}\}\n\s+ALLOW_OUT_OF_ORDER: '1'\n\s+run: node \.github\/scripts\/db-apply\.mjs apply/);
});

test('the script accepts CRX Dev and refuses staging and live under this target', () => {
  assert.equal(refuseTarget(pooler(DEV_REF), DEV_REF), null);
  for (const ref of ['fsnjredpmakbmhwowjjt', 'rhyzpcqhnizqbxphqdkr']) assert.ok(refuseTarget(pooler(ref), DEV_REF));
});
