// This comparison proof creates an invented catalog, so it runs only in disposable PostgreSQL.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildContainer, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

try {
  buildContainer();
  seedUsers();
  const chain = readFileSync(new URL('./smoke-cmp2-manual-label.sql', import.meta.url), 'utf8');
  const result = psql(chain, { allowFailure: true });
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\s*$/m);
  console.log('CMP2_MANUAL_LABEL_PROOF_PASS');
} finally {
  removeContainer();
}
