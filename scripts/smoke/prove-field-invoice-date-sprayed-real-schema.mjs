#!/usr/bin/env node
/**
 * Real-schema proof for 20270502210000_field_invoice_date_sprayed.sql (#3269; Mason, 2026-12-23: the invoice uses the
 * date sprayed). Builds the production baseline plus every later migration before the candidate in a network-disabled
 * PostgreSQL container, then:
 *   BEFORE (red): the smoke fails, because the draft keeps the planned date.
 *   REFUSALS:     statement by statement, and against a changed Transfer to Invoice or split save body, nothing is created.
 *   APPLY:        it applies once; a second apply is refused.
 *   AFTER:        the smoke passes (rolled back).
 *   REVERSE:      the undo script removes both objects and the smoke fails again.
 *
 * Run: node scripts/smoke/prove-field-invoice-date-sprayed-real-schema.mjs   (needs Docker; never touches live)
 * Prints FIELD_INVOICE_DATE_SPRAYED_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, docker, scalar, ROOT, NAME } from './undo-paths/harness.mjs';

const CANDIDATE = '20270502210000_field_invoice_date_sprayed.sql';
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const MIGRATION = read(`supabase/migrations/${CANDIDATE}`);
const REVERSE = read('scripts/smoke/field-invoice-date-sprayed-reverse.sql');
const SMOKE = read('scripts/smoke/smoke-field-invoice-date-sprayed.sql');

function applyFile(text, name, { oneTransaction = true } = {}) {
  const host = path.join(tmpdir(), `fids-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/fids-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/fids-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const smoke = () => (/ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
  { input: SMOKE, allowFailure: true }).stderr)?.[1] ?? '(no error raised)').trim();
const objects = () => scalar(`SELECT (SELECT count(*) FROM pg_trigger WHERE tgname = 'ab_field_invoice_date_sprayed')
  + (SELECT count(*) FROM pg_proc WHERE proname = '_field_invoice_date_sprayed_20270502');`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();

  const before = smoke();
  assert.match(before, /SMOKE_FAIL: the new draft says/);
  console.log(`[before] ${before}`);

  const auto = applyFile(MIGRATION, 'auto.sql', { oneTransaction: false });
  assert.notEqual(auto.status, 0);
  assert.match(auto.out, /FIELD_INVOICE_DATE_SPRAYED_NOT_IN_TRANSACTION/);
  // The same file, expecting a body the database does not have: what a changed Transfer to Invoice looks like to it.
  const drift = applyFile(MIGRATION.replace('48235b24409328ff4a6c7cf864f9cb87', '0'.repeat(32)), 'drift.sql');
  assert.notEqual(drift.status, 0);
  assert.match(drift.out, /FIELD_INVOICE_DATE_SPRAYED_PREFLIGHT: Transfer to Invoice/);
  const splitDrift = applyFile(MIGRATION.replace('64acc9fc21ce7d251c34cefde4ac3ff9', '0'.repeat(32)), 'split-drift.sql');
  assert.notEqual(splitDrift.status, 0);
  assert.match(splitDrift.out, /FIELD_INVOICE_DATE_SPRAYED_PREFLIGHT: the split save/);
  // The check after the change: a body or mode that is not the reviewed one undoes everything.
  for (const [from, to] of [['c265be1b9963abaecea64bae15667c5a', '0'.repeat(32)], ['LANGUAGE plpgsql\nSECURITY DEFINER', 'LANGUAGE plpgsql']]) {
    assert.ok(MIGRATION.includes(from), from);
    assert.match(applyFile(MIGRATION.replace(from, to), 'post.sql').out, /FIELD_INVOICE_DATE_SPRAYED_POSTFLIGHT: the trigger function/);
  }
  assert.equal(objects(), '0');
  console.log('[refusals] statement by statement, a changed Transfer to Invoice or split save, and a wrong result after the change are refused; nothing created');

  const applied = applyFile(MIGRATION, 'migration.sql');
  assert.equal(applied.status, 0, applied.out);
  assert.equal(objects(), '2');
  const again = applyFile(MIGRATION, 'again.sql');
  assert.notEqual(again.status, 0);
  assert.equal(objects(), '2');
  console.log('[apply] applied once; a second apply is refused');

  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  console.log('[after] SMOKE_PASS_ROLLBACK');

  // The trigger, its function and any schema a case below makes, exactly.
  const installed = () => scalar(`SELECT concat_ws(' | ', (SELECT string_agg(pg_get_triggerdef(oid) || tgenabled::text || tgfoid::regprocedure::text || tgtype, '|') FROM pg_trigger WHERE tgname = 'ab_field_invoice_date_sprayed'),
    (SELECT string_agg(pronamespace::regnamespace::text || md5(prosrc), '|') FROM pg_proc WHERE proname = '_field_invoice_date_sprayed_20270502'), coalesce(to_regnamespace('proof_other')::text, 'no other schema'));`);
  const wanted = installed();
  assert.match(wanted, /^CREATE TRIGGER ab_field_invoice_date_sprayed .*\| public[0-9a-f]{32} \| no other schema$/);
  // The undo, expecting a body the database does not have: what a later change of the function looks like to it.
  assert.match(applyFile(REVERSE.replace('c265be1b9963abaecea64bae15667c5a', '0'.repeat(32)), 'reverse-drift.sql').out, /REVERSE_PREFLIGHT: the function is not the body/);
  assert.equal(installed(), wanted);
  // The same for a trigger that was changed since: switched off, another condition, other columns, or a function
  // of the same name in a schema this session looks in first, which prints the same.
  const create = MIGRATION.slice(MIGRATION.indexOf('CREATE TRIGGER ab_field_invoice_date_sprayed'), MIGRATION.indexOf('DO $postflight$'));
  const changed = {
    off: 'ALTER TABLE public.invoices DISABLE TRIGGER ab_field_invoice_date_sprayed;',
    condition: create.replace("('draft', 'unposted')", "('draft')"),
    columns: create.replace('application_date, job_id', 'application_date'),
    function: `CREATE SCHEMA proof_other;
      CREATE FUNCTION proof_other._field_invoice_date_sprayed_20270502() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
      ${create.replace('public._field_invoice_date_sprayed_20270502()', 'proof_other._field_invoice_date_sprayed_20270502()')}
      SET LOCAL search_path = proof_other, public;`,
  };
  for (const [name, sql] of Object.entries(changed)) {
    assert.notEqual(sql, create, name);
    const drop = name === 'off' ? '' : 'DROP TRIGGER ab_field_invoice_date_sprayed ON public.invoices;\n';
    assert.match(applyFile(`${drop}${sql}\n${REVERSE}`, `reverse-${name}.sql`).out, /REVERSE_PREFLIGHT: the trigger is not the one/, name);
    assert.equal(installed(), wanted, `${name} left something behind`);
  }
  console.log('[reverse refusals] a changed function and a trigger that is off or has another condition, other columns or another function are refused, and each case leaves nothing behind');
  const rev = applyFile(REVERSE, 'reverse.sql');
  assert.equal(rev.status, 0, rev.out);
  assert.equal(objects(), '0');
  assert.match(smoke(), /SMOKE_FAIL: the new draft says/);
  assert.match(applyFile(REVERSE, 'reverse-again.sql').out, /REVERSE_PREFLIGHT/);
  console.log('[reverse] trigger and function are gone, the old behavior is back, a second reverse is refused');

  console.log('\nFIELD_INVOICE_DATE_SPRAYED_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
