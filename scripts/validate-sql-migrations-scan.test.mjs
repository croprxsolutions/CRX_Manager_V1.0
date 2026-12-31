#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanMigration } from './validate-sql-migrations-scan.mjs';

const summary = (text, options, name = 'supabase/migrations/20990101000000_x.sql') =>
  scanMigration(name, text, options).map(finding => `${finding.level}: ${finding.lines[0]}`);
const one = (text, expected) => assert.deepEqual(summary(text), [expected], text);
const clean = text => assert.deepEqual(summary(text), [], text);

// Each check fires on the bad form.
one('SELECT 1 FROM idempotency_keys\nwhere key = p_idempotency_key;', "VIOLATION: Uses 'WHERE key = p_idempotency_key'");
one('insert into idempotency_keys ( key, result) values (1);', "VIOLATION: Uses 'INSERT INTO idempotency_keys (key, ...'");
one('INSERT INTO idempotency_keys (idempotency_key) VALUES (1)\nON CONFLICT (key) DO NOTHING;', "VIOLATION: Uses 'ON CONFLICT (key)'");
one('INSERT INTO idempotency_keys (\n  idempotency_key,\n  entity_type\n) VALUES (1, 2);', "VIOLATION: Uses 'entity_type/entity_id' as idempotency_keys columns");
one('SELECT 1 FROM idempotency_keys WHERE entity_id = 4;', "VIOLATION: Uses 'entity_type/entity_id' as idempotency_keys columns");
one('SELECT 1 FROM idempotency_keys;\nSELECT result_id;', "VIOLATION: Uses 'result_id' column");
one('SELECT pg_get_functiondef(1);', 'VIOLATION: Uses pg_get_functiondef() — bakes in existing bugs.');
one('UPDATE public.payments SET amount = 1, updated_at = now();', "VIOLATION: References updated_at on 'payments' — that column does NOT exist.");
one('CREATE FUNCTION f() SECURITY DEFINER AS $$ $$;', 'WARNING: Has SECURITY DEFINER without SET search_path.');
one('SELECT customer_name FROM invoices;', "WARNING: References 'customer_name' — verify this is a joined alias, not a direct column.");

// And stays quiet on the good form.
clean('SELECT 1 FROM idempotency_keys WHERE idempotency_key = p_idempotency_key;');
clean('-- pg_get_functiondef and customer_name in a comment\n   -- WHERE key = p_idempotency_key');
clean('UPDATE payments SET amount = 1;\nUPDATE orders SET updated_at = now();');
clean("COMMENT ON FUNCTION f() IS 'was SECURITY DEFINER once';");
clean('CREATE FUNCTION f() SECURITY DEFINER SET search_path = public AS $$ $$;');
clean('SELECT 1 FROM idempotency_keys;\nINSERT INTO activity_feed (entity_type) VALUES (1);');
clean('');
assert.deepEqual(summary('SELECT pg_get_functiondef(1);', {}, 'supabase/migrations/20260707011000_start_complete_job_null_actor_guard.sql'), []);
assert.deepEqual(summary('SELECT pg_get_functiondef(1);', { idempotencyOnly: true }), []);

// A match near the top of a large file must not depend on timing, as it did
// when the shell piped the whole file into `grep -q`.
const filler = 'SELECT 1; '.repeat(8).concat('\n').repeat(20_000);
one(`SELECT pg_get_functiondef(1);\n${filler}`, 'VIOLATION: Uses pg_get_functiondef() — bakes in existing bugs.');
clean(`CREATE FUNCTION f() SECURITY DEFINER SET search_path = public AS $$ $$;\n${filler}`);

// The command line fails closed instead of reporting a clean scan.
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'validate-sql-migrations-scan.mjs');
const run = input => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
assert.notEqual(run('').status, 0, 'an empty file list must fail');
assert.notEqual(run('supabase/migrations/does-not-exist.sql\n').status, 0, 'an unreadable file must fail');

console.log('validate-sql-migrations-scan.test.mjs: ALL PASSED');
