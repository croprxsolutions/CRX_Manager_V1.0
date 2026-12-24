#!/usr/bin/env node
// Networkless checks for the unattended health checks (db-health-checks.yml): --quiet never prints a
// row, key or database message; --report-file keeps them for Sentry; the login check refuses a login
// that can write or cannot see every row; the Sentry events and envelopes are well formed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_TABLES, LOGIN_CHECK_SQL, loginProblems } from './login-check.mjs';
import { quietError } from './quiet.mjs';
import { EXTRA_ROWS, envelopeFor, eventsFor, parseDsn } from './sentry-report.mjs';

const runner = fileURLToPath(new URL('./run-sweeps.mjs', import.meta.url));
const SECRET_KEY = 'SECRET-CUSTOMER-KEY-4242';
const SECRET_MESSAGE = 'invalid input syntax for type uuid: "SECRET-ROW-VALUE"';

// ---- quietError: exit code and SQLSTATE only
assert.equal(quietError(1, `ERROR:  22P02: ${SECRET_MESSAGE}`), 'query failed (psql exit 1, SQLSTATE 22P02)');
assert.equal(quietError(2, 'psql: error: connection to server at "db.example" failed'), 'query failed (psql exit 2)');
assert.equal(quietError(null, ''), 'query failed (psql exit signal)');

// ---- run-sweeps --quiet with a fake psql: one predicate fails with a secret key, one errors with a secret message
const dir = mkdtempSync(join(tmpdir(), 'sweeps-quiet-'));
try {
  const fakePsql = join(dir, 'psql');
  writeFileSync(fakePsql, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('psql (fake) 16'); process.exit(0); }
const sql = args[args.indexOf('-c') + 1];
const name = /'predicate', '([^']+)'/.exec(sql)[1];
if (name === 'secdef-searchpath') { console.error('ERROR:  22P02: ${SECRET_MESSAGE.replace(/"/g, '\\"')}'); process.exit(1); }
console.log(JSON.stringify({ predicate: name, rows: [{ violation_key: '${SECRET_KEY}', amount_cents: 987654 }], function_contracts: [] }));
`);
  chmodSync(fakePsql, 0o755);
  const env = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, SUPABASE_DB_URL: 'postgresql://fake' };
  const report = join(dir, 'report.json');
  const run = (extra) => spawnSync(process.execPath, [runner, '--strict', '--only', 'overloads,secdef-searchpath', ...extra],
    { encoding: 'utf8', env });

  const quiet = run(['--quiet', '--report-file', report]);
  const printed = `${quiet.stdout}${quiet.stderr}`;
  assert.equal(quiet.status, 1, printed);
  assert.match(printed, /✗ overloads: FAIL — 1 unallowlisted violation\(s\)/);
  assert.match(printed, /✗ secdef-searchpath: ERROR\n {2}query failed \(psql exit 1, SQLSTATE 22P02\)/);
  for (const secret of [SECRET_KEY, 'SECRET-ROW-VALUE', '987654']) assert.ok(!printed.includes(secret), `quiet output leaked ${secret}`);

  // The private report keeps everything Sentry needs.
  const saved = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(saved.ok, false);
  assert.equal(saved.complete, false, 'an --only run is marked incomplete');
  assert.equal(saved.summary.find((s) => s.predicate === 'overloads').violations[0].violation_key, SECRET_KEY);
  assert.ok(saved.summary.find((s) => s.predicate === 'secdef-searchpath').error.includes('SECRET-ROW-VALUE'));

  // Without --quiet (a local run) the detail still prints, as before.
  const loud = run([]);
  assert.ok(`${loud.stdout}${loud.stderr}`.includes(SECRET_KEY));

  // --quiet refuses combinations that would print rows or pass on a print-only run.
  for (const bad of [['--quiet', '--json'], ['--quiet', '--explain', 'overloads']]) {
    const r = spawnSync(process.execPath, [runner, '--strict', ...bad], { encoding: 'utf8', env });
    assert.equal(r.status, 2, bad.join(' '));
  }
  const noStrict = spawnSync(process.execPath, [runner, '--quiet'], { encoding: 'utf8', env });
  assert.equal(noStrict.status, 2);
  assert.match(noStrict.stderr, /add --strict/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ---- login check
const good = { superuser: false, bypassrls: true, read_only_transaction: 'on', can_create_in_public: false,
  writable_tables: 0, unreadable_tables: 0, row_rule_tables: 120,
  core_rows: Object.fromEntries(CORE_TABLES.map((t) => [t, 5])) };
assert.deepEqual(loginProblems(good), []);
assert.deepEqual(loginProblems({ ...good, bypassrls: false, row_rule_tables: 0 }), [], 'no row rules: BYPASSRLS not needed');
const expectRefused = (patch, pattern) => assert.ok(loginProblems({ ...good, ...patch }).some((p) => pattern.test(p)), pattern);
expectRefused({ superuser: true }, /superuser/);
expectRefused({ superuser: null }, /superuser/);
expectRefused({ read_only_transaction: 'off' }, /not read-only/);
expectRefused({ can_create_in_public: true }, /create objects/);
expectRefused({ writable_tables: 3 }, /write 3/);
expectRefused({ unreadable_tables: 1 }, /cannot read 1/);
expectRefused({ bypassrls: false }, /lacks BYPASSRLS/);
expectRefused({ core_rows: { ...good.core_rows, invoices: 0 } }, /invoices shows no rows/);
expectRefused({ core_rows: {} }, /customers shows no rows/);
for (const table of CORE_TABLES) assert.ok(LOGIN_CHECK_SQL.includes(`FROM public.${table})`), table);
assert.ok(!/\b(insert|update|delete)\s+(into|from|public)/i.test(LOGIN_CHECK_SQL), 'the login check only reads');

// ---- Sentry
const dsn = parseDsn('https://abc123@o42.ingest.us.sentry.io/4507');
assert.equal(dsn.endpoint, 'https://o42.ingest.us.sentry.io/api/4507/envelope/');
assert.match(dsn.auth, /sentry_key=abc123/);
assert.throws(() => parseDsn('not a url'), /not a valid URL/);
assert.throws(() => parseDsn('http://abc@host/1'), /not a Sentry DSN/);
assert.throws(() => parseDsn('https://host/1'), /not a Sentry DSN/);

const many = Array.from({ length: EXTRA_ROWS + 5 }, (_, i) => ({ violation_key: `k${i}` }));
const sample = { ok: false, complete: true, summary: [
  { predicate: 'overloads', status: 'PASS', total_rows: 0, allowlisted: 0, violations: [] },
  { predicate: 'fin-prepay-balance', status: 'FAIL', total_rows: many.length, allowlisted: 0, violations: many },
  { predicate: 'plpgsql-check', status: 'ERROR', error: 'ERROR: boom' },
] };
const events = eventsFor(sample, 'live', 'https://github.com/run/1');
assert.equal(events.length, 2, 'passing checks send nothing');
assert.deepEqual(events[0].fingerprint, ['db-health-check', 'live', 'fin-prepay-balance']);
assert.equal(events[0].environment, 'db-health-live');
assert.equal(events[0].extra.first_violations.length, EXTRA_ROWS);
assert.equal(JSON.parse(events[0].attachment.data).violations.length, many.length, 'the attachment holds every row');
assert.equal(events[1].extra.error, 'ERROR: boom');
assert.match(events[1].message.formatted, /errored on live: plpgsql-check/);
const stopped = eventsFor(null, 'staging', null);
assert.equal(stopped.length, 1);
assert.deepEqual(stopped[0].fingerprint, ['db-health-check', 'staging', 'run-stopped']);

const lines = envelopeFor(events[0], new Date('2026-12-24T00:00:00Z')).trimEnd().split('\n');
assert.equal(lines.length, 5);
const header = JSON.parse(lines[0]);
assert.match(header.event_id, /^[0-9a-f]{32}$/);
assert.equal(JSON.parse(lines[1]).type, 'event');
const body = JSON.parse(lines[2]);
assert.equal(body.event_id, header.event_id);
assert.equal(body.attachment, undefined, 'the attachment is its own envelope item');
const item = JSON.parse(lines[3]);
assert.equal(item.type, 'attachment');
assert.equal(item.length, Buffer.byteLength(lines[4]));
assert.equal(envelopeFor(stopped[0]).trimEnd().split('\n').length, 3, 'no attachment item without an attachment');

console.log('ci-health-checks: all checks passed');
