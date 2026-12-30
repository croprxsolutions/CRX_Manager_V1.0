// The Dev function deploy must stay on the CRX Dev project: its own ref, environment and token only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(`../workflows/${name}`, import.meta.url), 'utf8');
const code = read('functions-dev.yml').split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join('\n');
const all = (pattern) => [...new Set([...code.matchAll(pattern)].map((m) => m[1]))].sort();

test('it names only the CRX Dev project, environment and token', () => {
  assert.deepEqual(all(/PROJECT_REF: (\S+)/g), ['duqbejgonfvkqdkyzupk']);
  assert.deepEqual(all(/environment: (\S+)/g), ['dev-db']);
  assert.deepEqual(all(/secrets\.(\w+)/g), ['DEV_SUPABASE_ACCESS_TOKEN', 'SLACK_ALERTS_WEBHOOK_URL']);
  assert.doesNotMatch(code, /fsnjredpmakbmhwowjjt|rhyzpcqhnizqbxphqdkr|pull_request_target/);
});

test('it deploys only on a push to Dev', () => {
  assert.match(code, /deploy:\n\s+name: [^\n]+\n\s+if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/Dev'/);
});

test('the same functions skip the user-token check as on staging', () => {
  const list = (text) => /NO_VERIFY_JWT: (.+)/.exec(text)?.[1].trim();
  assert.ok(list(code));
  assert.equal(list(code), list(read('db-apply.yml')));
});
