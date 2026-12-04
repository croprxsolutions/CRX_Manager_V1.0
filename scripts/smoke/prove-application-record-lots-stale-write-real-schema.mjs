#!/usr/bin/env node
/** Reproduce #2951 before the migration and exercise the fixed RPC after it in disposable PostgreSQL. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildContainer, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const migration = '20270417025000_reject_stale_application_record_lots.sql';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const chain = read('./smoke-application-record-lots-stale-write.sql');

function expectRollback(message) {
  const result = psql(chain, { allowFailure: true });
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.ok(result.stderr.split(/\r?\n/).some((line) => line.match(/^ERROR:\s+/) && line.endsWith(message)), result.stderr);
  console.log(message);
}

try {
  buildContainer({ stopBefore: migration });
  seedUsers();
  expectRollback('LOT_SAVE_BEFORE_REPRODUCED');
  psql('BEGIN;\n' + read('../../supabase/migrations/' + migration) + '\nCOMMIT;');
  expectRollback('SMOKE_PASS_ROLLBACK');
  console.log('APPLICATION_RECORD_LOTS_STALE_WRITE_PROOF_PASS');
} finally {
  removeContainer();
}
