import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const lanePath = process.platform === 'win32' ? root.toLowerCase() : root;
process.env.CRX_LOCAL_APP_PROFILE = 'screen-walk';
process.env.CRX_LOCAL_APP_LANE = createHash('sha256').update(lanePath).digest('hex').slice(0, 8);
const target = await import('../local-app/target.mjs');
const { localSql } = await import('../local-app/e2e/local-db.ts');
target.assertCleanEnvironment();

const statePath = resolve(root, 'scripts/local-app', target.STATE_FOLDER, 'local.env');
const raw = readFileSync(statePath, 'utf8');
const state = Object.fromEntries(raw.split(/\r?\n/).filter(line => line.includes('=') && !line.startsWith('#')).map(line => {
  const equals = line.indexOf('=');
  return [line.slice(0, equals), line.slice(equals + 1)];
}));
target.assertLocalState(state);

const sqlPath = new URL('./prove-usable-po-receipts-local.sql', import.meta.url);
let sql = readFileSync(sqlPath, 'utf8').replace(/^\\set ON_ERROR_STOP on\s*$/m, '');
sql = sql.replace('BEGIN;', "BEGIN;\nSET LOCAL crx.local_receipts_proof = 'local-docker-verified';");
for (const stamp of ['20270424080000', '20270424090000']) {
  const migrationPath = resolve(root, 'supabase/migrations', `${stamp}_${stamp === '20270424080000' ? 'require_usable_po_receipts' : 'label_short_receiving_notice'}.sql`);
  const migration = readFileSync(migrationPath, 'utf8');
  sql = sql.replace(`\\ir ../../supabase/migrations/${stamp}_${stamp === '20270424080000' ? 'require_usable_po_receipts' : 'label_short_receiving_notice'}.sql`, migration);
}

const output = localSql(sql);
assert.match(output, /USABLE_PO_RECEIPTS_PROOF_PASS$/);
process.stdout.write('USABLE_PO_RECEIPTS_PROOF_PASS\n');
