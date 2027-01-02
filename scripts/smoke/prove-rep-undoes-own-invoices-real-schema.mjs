#!/usr/bin/env node
/**
 * Proof for 20270510100000_rep_undoes_own_invoices_only (contract cases P1-P9,
 * docs/plans/2027-01-01-rep-undoes-own-invoices-CONTRACT.md).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), shows what the previous
 * bodies and grants allow, applies the candidate the way the apply script sends it (one message), proves each case as
 * the signed-in `authenticated` caller, then proves the reverse file and a re-apply. Never touches the live project
 * (--network none). Prints REP_UNDO_OWN_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> REP_UNDO_KEEP=1 leaves the database running, and REP_UNDO_REUSE=1 then
 * runs against it (remove it yourself by name).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, refuse, removeContainer,
  ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270510100000_rep_undoes_own_invoices_only.sql';
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE_PATH = path.join(ROOT, 'scripts', 'smoke', 'rep-undoes-own-invoices-reverse.sql');
const BODIES = {
  _unpost_invoice_replay_impl_20261015: 'a9d2d95b50a1624076ad0dd09a12c764',
  _transfer_invoice_to_job_replay_impl_20261015: '5416f0c4177b5ecd4ff06a499af745fb',
};
const reuse = process.env.REP_UNDO_REUSE === '1';
const keep = reuse || process.env.REP_UNDO_KEEP === '1';

const { admin: ADMIN, rep: REP_A, driver: DRIVER, applicator: APPLICATOR } = USERS;
const REP_B = id('b5');
const ADMIN_2 = id('b6');
const OFFICE = id('b7');
const REP_OFF = id('b8');
const CUST = id('5c1');

// Who made an invoice and whose it is now: [created_by, salesman_id].
const OWNERS = {
  own: [REP_A, REP_A], soldNotTyped: [ADMIN, REP_A], typedNoRep: [REP_A, null],
  other: [REP_B, REP_B], handedOver: [REP_A, REP_B], adminNoRep: [ADMIN, null], offRep: [REP_OFF, REP_OFF],
  raceMove: [REP_A, REP_A], raceRole: [REP_B, REP_B], raceOff: [REP_A, REP_A],
};
const MINE = ['own', 'soldNotTyped', 'typedNoRep'];
const THEIRS = ['other', 'handedOver', 'adminNoRep'];
const KEYS = Object.keys(OWNERS);
// One posted order invoice, one posted field invoice and one unposted job invoice with its job per pair above.
const at = (block, key) => id(`${block}${KEYS.indexOf(key).toString(16)}`);
const SALE = Object.fromEntries(KEYS.map((k) => [k, at('5a', k)]));
const FIELD = Object.fromEntries(KEYS.map((k) => [k, at('5b', k)]));
const JOB_INV = Object.fromEntries(KEYS.map((k) => [k, at('5d', k)]));
const JOB = Object.fromEntries(KEYS.map((k) => [k, at('5e', k)]));
// Posted sets of two: both the rep's, one of each, neither.
const SET = { mine: id('5f1'), mixed: id('5f2'), theirs: id('5f3') };
const SET_MEMBERS = { mine: ['own', 'soldNotTyped'], mixed: ['own', 'other'], theirs: ['other', 'handedOver'] };
const QUOTE = id('5f9');

let checks = 0;
function check(name, observed, expected) {
  assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed}`);
}
const clean = (r) => r.replace(/^ok\|/, '');
const no = (code) => `${code}, nothing changed`;
const DENIED = no('INVOICE_SCOPE_DENIED');

const unpost = (inv, key = 'ru-1', by = 'auth.uid()') => `public.unpost_invoice('${inv}', ${by}, '${key}')`;
const unpostSet = (set, key = 'ru-1') => `public.unpost_invoice_group('${set}', auth.uid(), '${key}')`;
const sendBack = (inv, key = 'ru-1', by = 'auth.uid()') => `public.transfer_invoice_to_job('${inv}', ${by}, '${key}')`;
const status = (inv) => `(SELECT i.status FROM public.invoices i WHERE i.id = '${inv}')`;
const jobState = (key) => `(SELECT j.status || ',' || (j.invoice_id IS NULL) || ',' || (SELECT count(*) FROM public.invoice_items x WHERE x.invoice_id = '${JOB_INV[key]}')
  || ',' || (SELECT count(*) FROM public.invoice_shares x WHERE x.invoice_id = '${JOB_INV[key]}') || ',' || (SELECT count(*) FROM public.application_records a WHERE a.invoice_id = '${JOB_INV[key]}')
  FROM public.jobs j WHERE j.id = '${JOB[key]}')`;
/** Everything an undo may touch. */
const everything = `(SELECT md5(string_agg(i::text, '' ORDER BY i.id)) FROM public.invoices i) || (SELECT md5(string_agg(x::text, '' ORDER BY x.id)) FROM public.invoice_items x)
  || (SELECT md5(string_agg(j::text, '' ORDER BY j.id)) FROM public.jobs j)
  || ${['invoice_shares', 'application_records', 'commissions', 'rup_sales_records', 'notifications'].map((t) => `COALESCE((SELECT md5(string_agg(x::text, '' ORDER BY x.id)) FROM public.${t} x), '-')`).join(' || ')} || (SELECT count(*) FROM public.financial_audit_log) || '/'
  || (SELECT count(*) FROM public.activity_feed) || '/' || (SELECT count(*) FROM public.idempotency_keys)`;

/** `done` with the result, or the error; rolled back. */
const does = (uid, call, result) => clean(attempt(uid, `${asUser(`PERFORM ${call};`)} v := ${result};`));
/** The refusal code of a call that must raise, and proof that it changed nothing. */
const refused = (uid, call, before = '') => clean(attempt(uid, `${before} f0 := ${everything}; ${refuse(`PERFORM ${call};`)} f1 := ${everything};
  v := CASE WHEN t ~ '^[A-Z_]+(:|$)' THEN split_part(t, ':', 1) ELSE t END || CASE WHEN f0 = f1 THEN ', nothing changed' ELSE ', CHANGED SOMETHING' END;`));
/** Only a signed-in admin may change a role or deactivate a user (_guard_profile_role_lock). */
const setProfile = (uid, change) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.profiles SET ${change} WHERE id = '${uid}'; COMMIT;`);
const moveTo = (inv, uid) => `UPDATE public.invoices SET salesman_id = '${uid}' WHERE id = '${inv}';`;

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'ru-${tag}@example.invalid', '{"full_name":"[RU] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(REP_B, 'rep-b', 'sales_rep')},
    ${user(ADMIN_2, 'admin-2', 'admin')}, ${user(OFFICE, 'office', 'office')}, ${user(REP_OFF, 'rep-off', 'sales_rep')} ON CONFLICT DO NOTHING;`);
  const orNull = (x) => (x ? `'${x}'` : 'NULL');
  const invoice = (uuid, number, type, key, { to = 'posted', set = null, job = null } = {}) => `
    INSERT INTO public.invoices (id, customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, salesman_id, invoice_date, due_date, invoice_group_id, job_id)
      VALUES ('${uuid}', '${CUST}', '[RU] ${number}', '${type}', 'draft', 50000, '${OWNERS[key][0]}', ${orNull(OWNERS[key][1])},
        (now() AT TIME ZONE 'America/Chicago')::date, (now() AT TIME ZONE 'America/Chicago')::date + 30, ${orNull(set)}, ${orNull(job)});
    INSERT INTO public.invoice_items (invoice_id, description, quantity, unit_price_cents, extended_cents)
      VALUES ('${uuid}', '[RU] line', 1, 50000, 50000);
    ${to === 'posted' ? `UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${uuid}';` : ''}`;
  seed('rep-undo-own-name', `INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${CUST}', '[RU] Undo Farm', '[RU]-A1');
    ${KEYS.map((k) => invoice(SALE[k], `SALE-${k}`, 'chemical_sale', k)).join('')}
    ${KEYS.map((k) => invoice(FIELD[k], `FIELD-${k}`, 'field_application', k)).join('')}
    ${KEYS.map((k) => `INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, created_by)
        VALUES ('${JOB[k]}', '[RU] JOB-${k}', '${CUST}', 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, '${ADMIN}');
      UPDATE public.jobs SET status = 'in_progress' WHERE id = '${JOB[k]}';
      UPDATE public.jobs SET status = 'completed' WHERE id = '${JOB[k]}';
      ${invoice(JOB_INV[k], `JOB-${k}`, 'field_application', k, { to: 'draft', job: JOB[k] })}
      INSERT INTO public.invoice_shares (invoice_id, customer_id, customer_name, split_percentage, amount_cents, is_primary) VALUES ('${JOB_INV[k]}', '${CUST}', '[RU] Undo Farm', 100, 50000, true);
      INSERT INTO public.application_records (record_number, source_type, source_id, customer_id, application_date, created_by, invoice_id)
        VALUES ('[RU] REC-${k}', 'job', '${JOB[k]}', '${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '${ADMIN}', '${JOB_INV[k]}');
      UPDATE public.jobs SET status = 'invoiced', invoice_id = '${JOB_INV[k]}' WHERE id = '${JOB[k]}';`).join('')}
    ${Object.entries(SET_MEMBERS).map(([s, keys]) => keys.map((k, n) => invoice(id(`${SET[s].slice(-3)}${n + 1}`), `SET-${s}-${n + 1}`, 'field_application', k, { to: 'draft', set: SET[s] })).join('')
      + `UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE invoice_group_id = '${SET[s]}';`).join('')}
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, season) VALUES ('${QUOTE}', '[RU] Q-1', '${CUST}', '${REP_A}', '2027');`);
  setProfile(REP_OFF, 'is_active = false');
  // The fixtures must be what their names say: no trigger may have filled or moved an owner.
  check('fixtures keep the owners they were given', scalar(`SELECT string_agg(COALESCE(right(created_by::text, 2), '-') || COALESCE(right(salesman_id::text, 2), '-'), ' ' ORDER BY id)
    FROM public.invoices WHERE id IN ('${SALE.own}', '${SALE.soldNotTyped}', '${SALE.typedNoRep}', '${SALE.other}', '${SALE.handedOver}', '${SALE.adminNoRep}');`), 'a2a2 a1a2 a2- b5b5 a2b5 a1-');
}

function catalog(label, before) {
  for (const [fn, md5] of Object.entries(BODIES)) {
    const row = scalar(`SELECT concat_ws('|', md5(replace(p.prosrc, chr(13), '')), p.proowner::regrole, p.prosecdef, p.provolatile::text, p.proconfig::text,
        pg_get_function_arguments(p.oid), pg_get_function_result(p.oid), (SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, ',')
          FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE'), (SELECT count(*) FROM pg_proc WHERE proname = '${fn}'))
      FROM pg_proc p WHERE p.proname = '${fn}';`);
    check(`${label}: ${fn}`, row.slice(32), '|postgres|t|v|{"search_path=public, pg_temp"}|p_invoice_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text|jsonb|postgres|1');
    if (before) assert.equal(row.slice(0, 32), md5, `${label}: ${fn} body`);
    else assert.notEqual(row.slice(0, 32), md5, `${label}: the body must have changed`);
  }
  check(`${label}: quote columns the signed-in role may insert, update, read`, scalar(`SELECT string_agg(c || ':' || has_column_privilege('authenticated', 'public.quotes', c, 'INSERT')
      || ',' || has_column_privilege('authenticated', 'public.quotes', c, 'UPDATE') || ',' || has_column_privilege('authenticated', 'public.quotes', c, 'SELECT'), ' ' ORDER BY c)
    FROM unnest(ARRAY['season', 'created_at', 'header_notes']) c;`),
  before ? 'created_at:true,true,true header_notes:true,true,true season:true,true,true' : 'created_at:false,false,true header_notes:true,true,true season:false,false,true');
}

function applyCandidate() {
  const r = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(r.status, 0, `candidate failed to apply:\n${r.stdout}\n${r.stderr}`);
}
function runReverse() {
  docker(['cp', REVERSE_PATH, `${NAME}:/tmp/reverse.sql`]);
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/reverse.sql'], { allowFailure: true });
}
function reverseCandidate() {
  const r = runReverse();
  assert.equal(r.status, 0, `reverse failed:\n${r.stdout}\n${r.stderr}`);
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`);
}

const quoteWrite = (change) => `UPDATE public.quotes SET ${change} WHERE id = '${QUOTE}'`;
const quoteAdd = (cols, vals) => `INSERT INTO public.quotes (quote_number, customer_id, created_by${cols}) VALUES ('[RU] Q-2', '${CUST}', auth.uid()${vals})`;
const wrote = (uid, stmt) => clean(attempt(uid, `BEGIN ${asUser(`${stmt};`)} GET DIAGNOSTICS n = ROW_COUNT; v := 'written'; EXCEPTION WHEN insufficient_privilege THEN v := SQLERRM; END;`));

/** Under the previous bodies and grants each call the rule now refuses goes through. */
function proveGaps() {
  console.log('\n[control] the same calls before the change');
  for (const k of THEIRS) {
    check(`before: rep unposts "${k}" (order invoice)`, does(REP_A, unpost(SALE[k]), status(SALE[k])), 'unposted');
    check(`before: rep unposts "${k}" (field invoice)`, does(REP_A, unpost(FIELD[k]), status(FIELD[k])), 'unposted');
    check(`before: rep sends back "${k}"`, does(REP_A, sendBack(JOB_INV[k]), `${status(JOB_INV[k])} || ' | ' || ${jobState(k)}`), 'cancelled | completed,true,0,0,0');
  }
  for (const s of ['mixed', 'theirs']) check(`before: rep unposts the set "${s}"`, does(REP_A, unpostSet(SET[s]), setState(s)), 'unposted,unposted');
  check('before: rep writes the season of their quote', wrote(REP_A, quoteWrite(`season = '2030'`)), 'written');
  check('before: rep writes the creation date of their quote', wrote(REP_A, quoteWrite(`created_at = now() - interval '1 year'`)), 'written');
  check('before: rep adds a quote with a season and a date', wrote(REP_A, quoteAdd(', season, created_at', `, '2030', now() - interval '1 year'`)), 'written');
}
const setState = (s) => `(SELECT string_agg(i.status, ',' ORDER BY i.invoice_number) FROM public.invoices i WHERE i.invoice_group_id = '${SET[s]}')`;

function proveRule() {
  console.log('\n[rule] who may undo what (each rolled back)');
  for (const k of MINE) {
    check(`P1 rep unposts "${k}" (order invoice)`, does(REP_A, unpost(SALE[k]), status(SALE[k])), 'unposted');
    check(`P1 rep unposts "${k}" (field invoice)`, does(REP_A, unpost(FIELD[k]), status(FIELD[k])), 'unposted');
    check(`P1 rep sends back "${k}"`, does(REP_A, sendBack(JOB_INV[k]), `${status(JOB_INV[k])} || ' | ' || ${jobState(k)}`), 'cancelled | completed,true,0,0,0');
  }
  for (const k of THEIRS) {
    check(`P2 rep unposts "${k}" (order invoice)`, refused(REP_A, unpost(SALE[k])), DENIED);
    check(`P2 rep unposts "${k}" (field invoice)`, refused(REP_A, unpost(FIELD[k])), DENIED);
    check(`P2 rep sends back "${k}"`, refused(REP_A, sendBack(JOB_INV[k])), DENIED);
  }
  check('P2 the rep an invoice was handed to unposts it', does(REP_B, unpost(SALE.handedOver), status(SALE.handedOver)), 'unposted');
  check('P2 the rep an invoice was handed to sends it back', does(REP_B, sendBack(JOB_INV.handedOver), status(JOB_INV.handedOver)), 'cancelled');
  check('P3 rep unposts a set that is all theirs', does(REP_A, unpostSet(SET.mine), setState('mine')), 'unposted,unposted');
  check('P3 rep unposts a set with one invoice that is not theirs', refused(REP_A, unpostSet(SET.mixed)), DENIED);
  check('P3 the other rep on the same set', refused(REP_B, unpostSet(SET.mixed)), DENIED);
  check('P3 rep unposts another rep\'s set', refused(REP_A, unpostSet(SET.theirs)), DENIED);
  check('P3 one invoice of a set cannot be unposted alone', refused(REP_A, unpost(id(`${SET.mine.slice(-3)}1`))), no('GROUP_UNPOST_REQUIRED'));
  for (const k of [...MINE, ...THEIRS]) {
    check(`P4 admin unposts "${k}"`, does(ADMIN, unpost(SALE[k]), status(SALE[k])), 'unposted');
    check(`P4 admin sends back "${k}"`, does(ADMIN, sendBack(JOB_INV[k]), status(JOB_INV[k])), 'cancelled');
  }
  for (const s of Object.keys(SET)) check(`P4 admin unposts the set "${s}"`, does(ADMIN, unpostSet(SET[s]), setState(s)), 'unposted,unposted');
  for (const [who, uid, k] of [['office', OFFICE, 'own'], ['driver', DRIVER, 'own'], ['applicator', APPLICATOR, 'own'], ['a deactivated rep', REP_OFF, 'offRep']]) {
    check(`P5 ${who} unposting stays refused`, refused(uid, unpost(SALE[k])), 'Not authorized: requires admin,sales_rep role, nothing changed');
    check(`P5 ${who} sending back stays refused`, refused(uid, sendBack(JOB_INV[k])), 'Not authorized: requires admin,sales_rep role, nothing changed');
  }
  check('P5 a rep who names an admin as the actor', refused(REP_A, unpost(SALE.other, 'ru-1', `'${ADMIN}'`)), no('ACTOR_MISMATCH'));
  check('P5 the same when sending back', refused(REP_A, sendBack(JOB_INV.other, 'ru-1', `'${ADMIN}'`)), no('ACTOR_MISMATCH'));
  check('P5 the private functions stay closed to the app', refused(REP_A, `public._unpost_invoice_replay_impl_20261015('${SALE.own}', auth.uid(), NULL)`),
    'permission denied for function _unpost_invoice_replay_impl_20261015, nothing changed');

  console.log('\n[retry] same request key');
  check('P6 a retry returns the first result and writes once', attempt(REP_A, `${asUser(`r := ${unpost(SALE.own)};`)} f0 := ${everything}; ${asUser(`r2 := ${unpost(SALE.own)};`)}
    v := (r = r2) || ' | ' || (f0 = ${everything});`), 'ok|true | true');
  check('P6 a retry after the invoice went to another rep returns the saved result and writes nothing', attempt(REP_A, `${asUser(`r := ${unpost(SALE.own)};`)} ${moveTo(SALE.own, REP_B)}
    f0 := ${everything}; ${asUser(`r2 := ${unpost(SALE.own)};`)} v := (r = r2) || ' | ' || (f0 = ${everything});`), 'ok|true | true');
  check('P6 a new request after the same move', refused(REP_A, unpost(SALE.own, 'ru-2'), moveTo(SALE.own, REP_B)), DENIED);
  check('P6 another rep using the first rep\'s key', clean(attempt(REP_A, `${asUser(`PERFORM ${unpost(SALE.own)};`)} ${signIn(REP_B)} ${refuse(`PERFORM ${unpost(SALE.own)};`)}
    v := split_part(t, ':', 1);`)), 'IDEMPOTENCY_ACTOR_MISMATCH');

  console.log('\n[quotes] season and creation date');
  for (const [who, uid] of [['rep', REP_A], ['admin', ADMIN]]) {
    check(`P8 ${who} writes the season`, wrote(uid, quoteWrite(`season = '2030'`)), 'permission denied for table quotes');
    check(`P8 ${who} writes the creation date`, wrote(uid, quoteWrite(`created_at = now() - interval '1 year'`)), 'permission denied for table quotes');
    check(`P8 ${who} adds a quote with a season`, wrote(uid, quoteAdd(', season', `, '2030'`)), 'permission denied for table quotes');
    check(`P8 ${who} adds a quote with a creation date`, wrote(uid, quoteAdd(', created_at', `, now() - interval '1 year'`)), 'permission denied for table quotes');
    check(`P8 ${who} still writes what the screens write directly`, wrote(uid, quoteWrite(`header_notes = 'proof', updated_at = now()`)), 'written');
    check(`P8 ${who} deletes a quote the way the list does`, wrote(uid, quoteWrite(`deleted_at = now(), updated_at = now()`)), 'written');
  }
  check('P8 a rep saving a new quote through the app still works', attempt(REP_A, `${asUser(`PERFORM public.save_quote(NULL, jsonb_build_object('quote_number', '[RU] Q-3', 'customer_id', '${CUST}', 'tier', 1, 'status', 'draft'),
      '[]'::jsonb, auth.uid(), 'ru-quote');`)} v := (SELECT (q.created_at = now())::text FROM public.quotes q WHERE q.quote_number = '[RU] Q-3');`), 'ok|true');
  check('P8 a rep rolling a quote over still gives the new quote its season', attempt(REP_A, `UPDATE public.quotes SET season = '2026' WHERE id = '${QUOTE}';
    ${asUser(`PERFORM public.rollover_quote_to_season('${QUOTE}', 2027, auth.uid(), 'ru-roll');`)}
    v := (SELECT string_agg(q.season || ',' || (q.created_at = now()), ' ') FROM public.quotes q WHERE q.id <> '${QUOTE}' AND q.customer_id = '${CUST}');`), 'ok|2027,true');
}

// ---- two real connections ----
function session(name, uid) {
  const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT, timeout: 45_000 });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
  child.stdin.on('error', (e) => { stderr += e.message; });
  const done = new Promise((resolve) => child.once('close', (code) => resolve({ status: code, stdout, stderr })));
  child.stdin.write(`SET application_name = '${name}';\nBEGIN;\nSET LOCAL statement_timeout = '30s';\n${uid ? `${claims(uid)}\nSET LOCAL ROLE authenticated;\n` : ''}`);
  return { child, done };
}
async function until(sql, message) {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await setTimeout(100)) if (scalar(sql) === 't') return;
  throw new Error(message);
}
const idle = (name) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND state = 'idle in transaction' AND query LIKE '%ru-ready%');`;
const waiting = (holder, waiter) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = '${holder}'
  AND b.application_name = '${waiter}' AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`;

/** A first connection runs `held` and stays open; `caller` sends `call` and is SEEN waiting on it; `between` runs; the first commits. */
async function race(tag, { held, caller, call, between }) {
  const a = session(`${tag}-a`, null);
  let b;
  try {
    a.child.stdin.write(`${held}\nSELECT 1 /* ru-ready */;\n`);
    await until(idle(`${tag}-a`), `${tag}: the first connection never got ready`);
    b = session(`${tag}-b`, caller);
    b.child.stdin.end(`SELECT ${call};\nCOMMIT;\n`);
    await until(waiting(`${tag}-a`, `${tag}-b`), `${tag}: the second connection never waited on the first`);
    between?.();
    a.child.stdin.end('COMMIT;\n');
    const [first, second] = await Promise.all([a.done, b.done]);
    assert.equal(first.status, 0, first.stderr);
    return second.status === 0 ? 'went through' : /ERROR:\s+([A-Z_]{6,}|[^\n]*)/.exec(second.stderr)[1];
  } finally {
    a.child.kill();
    b?.child.kill();
  }
}

async function proveRaces() {
  console.log('\n[race] two real connections, the second seen waiting on the first');
  const lockRow = (inv) => `SELECT 1 FROM public.invoices WHERE id = '${inv}' FOR UPDATE;`;
  const run = Date.now();
  for (const [what, call, inv, kept] of [['unpost', unpost, SALE, 'posted'], ['send back', sendBack, JOB_INV, 'draft']]) {
    const tag = what.replace(' ', '');
    psql(moveTo(inv.raceMove, REP_A));
    let r = await race(`ru-move-${tag}`, { held: moveTo(inv.raceMove, REP_B), caller: REP_A, call: call(inv.raceMove, `ru-move-${tag}-${run}`) });
    check(`P7 ${what}: the invoice goes to another rep while the call waits`, `${r} | ${scalar(`SELECT ${status(inv.raceMove)};`)}`, `INVOICE_SCOPE_DENIED | ${kept}`);
    setProfile(ADMIN_2, `role = 'admin'`);
    r = await race(`ru-role-${tag}`, { held: lockRow(inv.raceRole), caller: ADMIN_2, call: call(inv.raceRole, `ru-role-${tag}-${run}`), between: () => setProfile(ADMIN_2, `role = 'sales_rep'`) });
    check(`P7 ${what}: an admin becomes a sales rep while the call waits`, `${r} | ${scalar(`SELECT ${status(inv.raceRole)};`)}`, `INVOICE_SCOPE_DENIED | ${kept}`);
    r = await race(`ru-off-${tag}`, { held: lockRow(inv.raceOff), caller: REP_A, call: call(inv.raceOff, `ru-off-${tag}-${run}`), between: () => setProfile(REP_A, 'is_active = false') });
    setProfile(REP_A, 'is_active = true');
    check(`P7 ${what}: a rep is deactivated while their call waits`, `${r} | ${scalar(`SELECT ${status(inv.raceOff)};`)}`, `Not authorized: requires admin,sales_rep role | ${kept}`);
  }
  psql(`UPDATE public.invoices SET salesman_id = '${REP_A}' WHERE invoice_group_id = '${SET.mine}';`);
  const member = id(`${SET.mine.slice(-3)}2`);
  const r = await race('ru-set', { held: moveTo(member, REP_B), caller: REP_A, call: unpostSet(SET.mine, `ru-set-${run}`) });
  check('P7 set: one of its invoices goes to another rep while the call waits', `${r} | ${scalar(`SELECT ${setState('mine')};`)}`, 'INVOICE_SCOPE_DENIED | posted,posted');
  psql(moveTo(member, REP_A));
}

try {
  if (!reuse) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else if (scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`) === '1') {
    reverseCandidate();
  }
  seedFixtures();
  catalog('previous bodies, attributes and grants', true);
  proveGaps();

  console.log('\n[apply] candidate as one message');
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true });
  assert.match(auto.stderr, /REP_UNDO_OWN_NOT_IN_TRANSACTION/, `statement by statement must be refused:\n${auto.stderr}`);
  catalog('refused statement by statement, nothing changed', true);
  applyCandidate();
  catalog('new bodies, same attributes, narrower quote grants', false);

  proveRule();
  await proveRaces();

  console.log('\n[reverse]');
  const before = scalar(`SELECT ${everything};`);
  reverseCandidate();
  catalog('P9 the reverse file restores the previous bodies and grants', true);
  assert.notEqual(runReverse().status, 0, 'a second reverse must be refused');
  applyCandidate();
  catalog('P9 the candidate applies again', false);
  check('P9 invoices and jobs are untouched by reverse and re-apply', String(before === scalar(`SELECT ${everything};`)), 'true');
  check('P9 the rule is back', refused(REP_A, unpost(SALE.other)), DENIED);

  console.log(`\nREP_UNDO_OWN_PROOF_PASS (${checks} checks)`);
} finally {
  if (!keep) removeContainer();
  else console.log(`[rep-undo] left ${NAME} running`);
}
