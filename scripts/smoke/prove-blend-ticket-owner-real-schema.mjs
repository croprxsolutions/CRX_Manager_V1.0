#!/usr/bin/env node
/**
 * Proof for the blend_ticket_owner migration (contract cases P1-P12 and P14; P13 is the screens,
 * docs/plans/2026-12-22-blend-ticket-owner-CONTRACT.md).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), records what each person
 * gets on the previous version, applies the candidate the way the apply script sends it (one message), and asks again.
 * Every request runs as the signed-in `authenticated` role inside a transaction that is rolled back, and every row of
 * every public table is compared around it. Then: real waits with two connections, the reverse file, and a re-apply.
 * Never touches the live project (--network none). Prints BLEND_TICKET_OWNER_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> BLEND_OWNER_KEEP=1 leaves the database running, and
 * BLEND_OWNER_REUSE=1 then runs against it (remove it yourself by name).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = readdirSync(path.join(ROOT, 'supabase', 'migrations')).find((f) => /^\d{14}_blend_ticket_owner\.sql$/.test(f));
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE_PATH = path.join(ROOT, 'scripts', 'smoke', 'blend-ticket-owner-reverse.sql');
const reuse = process.env.BLEND_OWNER_REUSE === '1';
const keep = reuse || process.env.BLEND_OWNER_KEEP === '1';

const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const REPB = id('b1'); // another sales rep
const PAGE_OFF = id('b2'); // a sales rep whose Blend Tickets page is off
const OFF_REP = id('b3'); // a switched-off sales rep
const OFF_ADMIN = id('b4'); // a switched-off admin
const ADMIN_LISTED = id('b5'); // an admin whose profile lists the page as off
const CUST = id('c1'); const FIELD = id('c2'); const FIELD2 = id('c8'); const PRODUCT = id('c3'); const VEHICLE = id('c4');
const QUOTE = id('c5'); const SECTION = id('c6'); const QUOTE_ITEM = id('c7');
const JOB = { old: id('d1'), batch: id('d2'), price: id('d3') };
/** Whose ticket: who entered it, and the salesperson it names. */
const KINDS = {
  mine: [REP, null], named: [REPB, REP], shared: [ADMIN, null], theirs: [REPB, null],
  adminNamed: [ADMIN, REPB], offPage: [PAGE_OFF, null], exRep: [OFF_REP, null], exAdmin: [OFF_ADMIN, null],
};
/** What state the ticket is in, so each action has one it can really work on. */
const STATES = { fresh: ['unreviewed', null], old: ['approved', 'old'], batch: ['approved', 'batch'], price: ['approved', 'price'] };
const n = (list, key) => (Object.keys(list).indexOf(key) + 1).toString(16);
const ticket = (kind, state, copy = 0) => id(`e${copy}${n(KINDS, kind)}${n(STATES, state)}`);
const line = (kind, state) => id(`f1${n(KINDS, kind)}${n(STATES, state)}`);
const ticketField = (kind, state) => id(`f2${n(KINDS, kind)}${n(STATES, state)}`);

let checks = 0;
function check(name, observed, expected) {
  if (expected instanceof RegExp) assert.match(observed, expected, name); else assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed.length > 150 ? `${observed.slice(0, 150)}...` : observed}`);
}
const fileArgs = (...flags) => ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags];

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'bto-${tag}@example.invalid', '{"full_name":"[BTO] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(REPB, 'rep-b', 'sales_rep')}, ${user(PAGE_OFF, 'page-off', 'sales_rep')},
    ${user(OFF_REP, 'off-rep', 'sales_rep')}, ${user(OFF_ADMIN, 'off-admin', 'admin')}, ${user(ADMIN_LISTED, 'admin-listed', 'admin')} ON CONFLICT DO NOTHING;`);
  const tickets = []; const lines = []; const fields = [];
  for (const [kind, [by, salesman]] of Object.entries(KINDS)) {
    for (const [state, [review, job]] of Object.entries(STATES)) {
      const row = (copy) => `('${ticket(kind, state, copy)}', 'BTO-${kind}-${state}-${copy}', '${by}', ${salesman ? `'${salesman}'` : 'NULL'}, '${CUST}', 'completed', '${review}', DATE '2027-05-03', ${job ? `'${JOB[job]}'` : 'NULL'}, '[UNDO] Applicator', 1, 3, 'gal', '2027-05-03T12:00:00Z')`;
      tickets.push(row(0), ...(state === 'fresh' ? [row(1)] : []));
      lines.push(`('${line(kind, state)}', '${ticket(kind, state)}', '${PRODUCT}', '[BTO] Product', 3, 'gal', 0)`);
      fields.push(`('${ticketField(kind, state)}', '${ticket(kind, state)}', '${FIELD}', '${CUST}', 1, 0)`);
    }
  }
  const job = (key) => `('${JOB[key]}', 'BTO-${key}', '${CUST}', DATE '2027-05-03', 'scheduled', '${APPLICATOR}', '${VEHICLE}', 1, '${ADMIN}')`;
  seed('blend-ticket-owner', `SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET denied_pages = ARRAY['blend-tickets'] WHERE id IN ('${PAGE_OFF}', '${ADMIN_LISTED}');
    UPDATE public.profiles SET is_active = false WHERE id IN ('${OFF_REP}', '${OFF_ADMIN}');
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[BTO] Farm', true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${FIELD}', '${CUST}', '[BTO] Field', 10, true), ('${FIELD2}', '${CUST}', '[BTO] Field 2', 10, true);
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, is_active, no_cost_eligible) VALUES ('${PRODUCT}', '[BTO] Product', 'liquid', 'gal', 'gal', 'gal', true, false);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${VEHICLE}', '[BTO] Rig', 'ground', 'active');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 100, 0, 0);
    INSERT INTO public.quotes (id, quote_number, customer_id, status, created_by) VALUES ('${QUOTE}', 'BTO-Q', '${CUST}', 'accepted', '${ADMIN}');
    INSERT INTO public.quote_sections (id, quote_id, section_name) VALUES ('${SECTION}', '${QUOTE}', '[BTO] Section');
    INSERT INTO public.quote_items (id, quote_id, section_id, product_id, total_units_needed, price_per_unit) VALUES ('${QUOTE_ITEM}', '${QUOTE}', '${SECTION}', '${PRODUCT}', 3, 12.34);
    SET LOCAL session_replication_role = origin;
    UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by) VALUES ${job('batch')};
    UPDATE public.app_settings SET setting_value = 'false' WHERE setting_key = 'field_batch_stock_enabled';
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by) VALUES ${job('old')}, ${job('price')};
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      SELECT j, '${PRODUCT}', 3, 'gal', 3, 'gal', false, 500, 1000, 0, 'Main Warehouse' FROM unnest(ARRAY['${JOB.batch}', '${JOB.old}']::uuid[]) j;
    SET LOCAL session_replication_role = replica;
    UPDATE public.jobs SET status = 'in_progress' WHERE job_number LIKE 'BTO-%';
    UPDATE public.jobs SET quote_id = '${QUOTE}', quote_section_id = '${SECTION}' WHERE id = '${JOB.price}';
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, salesman_id, customer_id, status, review_status, ticket_date, job_id, applicator_name, total_acres, total_volume, total_volume_unit, updated_at) VALUES ${tickets.join(',\n')};
    INSERT INTO public.blend_ticket_products (id, blend_ticket_id, product_id, product_name, quantity, unit, sequence_order) VALUES ${lines.join(',\n')};
    INSERT INTO public.blend_ticket_fields (id, blend_ticket_id, field_id, customer_id, planned_acres, sort_order) VALUES ${fields.join(',\n')};
    SET LOCAL session_replication_role = origin;`);
  // Every row of every public table, so nothing a request writes can be missed.
  psql(`CREATE OR REPLACE FUNCTION undo_paths.snap() RETURNS TABLE (tbl text, r jsonb) LANGUAGE plpgsql AS $snap$
    DECLARE q text;
    BEGIN
      SELECT string_agg(format('SELECT %L::text, to_jsonb(x) FROM public.%I x', c.relname, c.relname), ' UNION ALL ') INTO q
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition;
      RETURN QUERY EXECUTE q;
    END
    $snap$;`);
}
const SNAP = `(SELECT md5(string_agg(s.tbl || s.r::text, chr(10) ORDER BY s.tbl, s.r::text)) FROM undo_paths.snap() s)`;
const FIXTURE_ID = '7c7a0000-0000-4000-8000-';
/** Rows added (+) or replaced (-) since bto_before; generated ids and clock times are named instead of shown. */
const WRITTEN = `(SELECT COALESCE(string_agg(x.t, ' ' ORDER BY x.t), 'nothing') FROM (SELECT regexp_replace(regexp_replace(d.t, '\\m(?!${FIXTURE_ID})[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '<id>', 'g'),
    '"\\d{4}-\\d\\d-\\d\\d[T ][0-9:.]+([+-]\\d\\d(:?\\d\\d)?|Z)?"', '"<time>"', 'g') AS t FROM (
      SELECT '+' || a.tbl || a.r::text AS t FROM (SELECT * FROM undo_paths.snap() EXCEPT SELECT * FROM bto_before) a
      UNION ALL SELECT '-' || b.tbl || b.r::text FROM (SELECT * FROM bto_before EXCEPT SELECT * FROM undo_paths.snap()) b) d) x)`;
const ids = (list) => `ARRAY[${list.map((t) => `'${t}'`).join(', ')}]::uuid[]`;
/** `stmt` must raise: `t` gets the sqlstate and message. */
const caught = (stmt) => `BEGIN ${asUser(stmt)} t := 'allowed'; EXCEPTION WHEN OTHERS THEN t := SQLSTATE || ' ' || SQLERRM; END;`;
/** Changes fixtures inside a probe the way the owner of the database would, without the app's guards. */
const setUp = (sql) => `SET LOCAL session_replication_role = replica; ${sql} SET LOCAL session_replication_role = origin;`;

/**
 * Each way to change a ticket: the ticket state it needs, what to read first (the page's own copy, into r3), the call.
 * `rpc` calls return a saved answer on a repeat; the others are direct table changes that count rows.
 */
const rpc = (fn, args) => (uid, kind, key, state) => `r := to_jsonb(public.${fn}(${args(ticket(kind, state), uid, kind, state)}, '${key}'));`;
const rows = (sql) => (uid, kind, key, state) => `${sql(ticket(kind, state), kind, state)}; GET DIAGNOSTICS n = ROW_COUNT; r := to_jsonb(n);`;
const readPayload = (t) => `SELECT jsonb_build_object('t', (SELECT jsonb_build_object('_expected_updated_at', updated_at, 'notes', '[BTO] saved') FROM public.blend_tickets WHERE id = '${t}'),
    'p', (SELECT jsonb_agg(to_jsonb(p) || '{"quantity": 4}') FROM public.blend_ticket_products p WHERE p.blend_ticket_id = '${t}')) INTO r3;`;
const ACTIONS = {
  approve: { state: 'fresh', rpc: true, run: rpc('batch_approve_blend_tickets', (t, uid) => `${ids([t])}, '${uid}'`) },
  reject: { state: 'fresh', rpc: true, run: rpc('batch_reject_blend_tickets', (t, uid) => `${ids([t])}, '${uid}'`) },
  save: { state: 'fresh', rpc: true, read: readPayload, run: rpc('save_blend_ticket', (t, uid) => `'${t}', r3->'t', r3->'p', '${uid}'`) },
  'save fields': { state: 'fresh', rpc: true, run: rpc('save_blend_ticket_fields', (t, uid) => `'${t}', '[{"field_id":"${FIELD}","customer_id":"${CUST}","planned_acres":7}]'::jsonb, '${uid}'`) },
  'file (stock at completion)': { state: 'old', rpc: true, run: rpc('create_application_record_from_blend_ticket', (t, uid) => `'${t}', '${uid}'`) },
  'file (batch stock)': { state: 'batch', rpc: true, run: rpc('create_application_record_from_blend_ticket', (t, uid) => `'${t}', '${uid}'`) },
  'pick a quoted price': { state: 'price', rpc: true, run: rpc('set_blend_ticket_product_quote_price', (t, uid, kind, state) => `'${line(kind, state)}', '${QUOTE_ITEM}', '${uid}'`) },
  'billing status': { state: 'fresh', rpc: true, run: rpc('update_blend_ticket_billing_status', (t, uid) => `'${t}', 'unbilled', '${uid}'`) },
  delete: { state: 'fresh', run: rows((t) => `UPDATE public.blend_tickets SET deleted_at = now() WHERE id = '${t}'`) },
  'change the header directly': { state: 'fresh', run: rows((t) => `UPDATE public.blend_tickets SET notes = 'direct' WHERE id = '${t}'`) },
  'change a product line directly': { state: 'fresh', run: rows((t, k, s) => `UPDATE public.blend_ticket_products SET lot_number = 'direct' WHERE id = '${line(k, s)}'`) },
  'remove a product line directly': { state: 'fresh', run: rows((t, k, s) => `DELETE FROM public.blend_ticket_products WHERE id = '${line(k, s)}'`) },
  'add a product line directly': { state: 'fresh', run: rows((t) => `INSERT INTO public.blend_ticket_products (blend_ticket_id, product_name, quantity, unit) VALUES ('${t}', '[BTO] added', 1, 'gal')`) },
  'change a field row directly': { state: 'fresh', run: rows((t, k, s) => `UPDATE public.blend_ticket_fields SET planned_acres = 9 WHERE id = '${ticketField(k, s)}'`) },
  'remove a field row directly': { state: 'fresh', run: rows((t, k, s) => `DELETE FROM public.blend_ticket_fields WHERE id = '${ticketField(k, s)}'`) },
  'add a field row directly': { state: 'fresh', run: rows((t) => `INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, planned_acres) VALUES ('${t}', '${FIELD2}', '${CUST}', 2)`) },
};
const RPCS = Object.keys(ACTIONS).filter((a) => ACTIONS[a].rpc);
const act = (action, uid, kind, key = 'bto-1') => ACTIONS[action].run(uid, kind, key, ACTIONS[action].state);
const read = (action, kind) => ACTIONS[action].read?.(ticket(kind, ACTIONS[action].state)) ?? '';

/** Runs many probes on one connection, each in its own rolled-back transaction; returns name -> result text. */
function probe(list) {
  const script = list.map(([, uid, body]) => `BEGIN;
${claims(uid)}
DO $probe$
DECLARE v text; r jsonb; r2 jsonb; r3 jsonb; t text; f0 text; n bigint;
BEGIN
  ${body}
  RAISE NOTICE 'RESULT|%', COALESCE(replace(v, chr(10), ' '), '<null>');
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'RESULT|probe failed % %', SQLSTATE, replace(SQLERRM, chr(10), ' ');
END
$probe$;
ROLLBACK;`).join('\n');
  const out = docker(fileArgs('-A', '-t'), { input: script }).stderr;
  const results = [...out.matchAll(/NOTICE: {2}RESULT\|(.*)/g)].map((m) => m[1].trim());
  assert.equal(results.length, list.length, `${results.length} of ${list.length} probes answered:\n${out.slice(-2000)}`);
  return Object.fromEntries(list.map(([name], i) => [name, results[i]]));
}
/** Another rep's ticket that is saved after the owner check and before the body: gone at first, put back as the body starts. */
const LATE = {
  approve: ['batch_approve_blend_tickets', 'uuid[],uuid,text', 'jsonb'],
  reject: ['batch_reject_blend_tickets', 'uuid[],uuid,text', 'jsonb'],
  save: ['save_blend_ticket', 'uuid,jsonb,jsonb,uuid,text', 'jsonb'],
  'save fields': ['save_blend_ticket_fields', 'uuid,jsonb,uuid,text', 'jsonb'],
  'billing status': ['update_blend_ticket_billing_status', 'uuid,text,uuid,text', 'json'],
};
const arrivesLate = (action) => {
  const [fn, args, returns] = LATE[action]; const body = `_${fn}_replay_impl_20261015`; const t = ticket('theirs', 'fresh');
  return setUp(`CREATE TABLE undo_paths.late AS SELECT * FROM public.blend_tickets WHERE id = '${t}'; DELETE FROM public.blend_tickets WHERE id = '${t}';
    ALTER FUNCTION public.${body}(${args}) RENAME TO bto_real_body;
    CREATE FUNCTION public.${body}(${args}) RETURNS ${returns} LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $late$ BEGIN
      INSERT INTO public.blend_tickets SELECT * FROM undo_paths.late;
      RETURN public.bto_real_body(${args.split(',').map((_, i) => `$${i + 1}`).join(', ')}); END $late$;`);
};
const BEFORE = 'CREATE TEMP TABLE bto_before ON COMMIT DROP AS SELECT * FROM undo_paths.snap();';
/** One request: what came back and every row it wrote. */
const outcome = (uid, action, kind) => `${BEFORE} ${read(action, kind)} ${caught(act(action, uid, kind))}
  v := t || ' | returned ' || COALESCE(regexp_replace(r::text, '"(?!${FIXTURE_ID})[0-9a-f]{8}-[0-9a-f-]{27}"', '"<id>"', 'g'), 'nothing') || ' | wrote ' || ${WRITTEN};`;

const PEOPLE = { rep: REP, admin: ADMIN, 'admin listed as page-off': ADMIN_LISTED };
/** Requests that must work exactly as on the previous version. */
function allowedList() {
  const list = [];
  for (const action of Object.keys(ACTIONS)) {
    for (const kind of ['mine', 'named', 'shared', 'exAdmin']) list.push([`P1 rep: ${action}, ${kind}`, REP, outcome(REP, action, kind)]);
    for (const [who, uid] of [['admin', ADMIN], ['admin listed as page-off', ADMIN_LISTED]]) list.push([`P1 ${who}: ${action}, theirs`, uid, outcome(uid, action, 'theirs')]);
    list.push([`P1 admin: ${action}, exRep`, ADMIN, outcome(ADMIN, action, 'exRep')]);
  }
  for (const action of RPCS) {
    list.push([`P4 ${action} repeated`, REP, `${read(action, 'mine')} ${asUser(act(action, REP, 'mine'))} r2 := r; f0 := ${SNAP}; ${asUser(act(action, REP, 'mine'))}
      v := 'same answer ' || (r = r2) || ', nothing more written ' || (f0 = ${SNAP});`]);
    for (const [who, uid] of [['driver', DRIVER], ['applicator', APPLICATOR], ['switched-off rep', OFF_REP], ['switched-off admin', OFF_ADMIN]]) {
      list.push([`P10 ${who}: ${action}`, uid, `f0 := ${SNAP}; ${read(action, 'shared')} ${caught(act(action, uid, 'shared'))} v := t || ', nothing changed ' || (f0 = ${SNAP});`]);
    }
  }
  for (const [who, uid] of Object.entries({ ...PEOPLE, 'other rep': REPB, 'page-off rep': PAGE_OFF, driver: DRIVER, applicator: APPLICATOR, 'switched-off rep': OFF_REP })) {
    list.push([`P7 ${who} reads`, uid, asUser(`v := (SELECT count(*) FROM public.blend_tickets) || ' tickets, ' || (SELECT count(*) FROM public.blend_ticket_products) || ' lines, ' || (SELECT count(*) FROM public.blend_ticket_fields) || ' fields';`)]);
  }
  list.push(['P5 a ticket id that does not exist is skipped', REP, `${asUser(`r := to_jsonb(public.batch_approve_blend_tickets(${ids([ticket('mine', 'fresh'), id('ffff')])}, '${REP}', 'bto-1'));`)} v := r::text;`]);
  return list;
}

const DENIED = 'P0001 SALESMAN_SCOPE_DENIED: this blend ticket belongs to another sales rep';
const PAGE = '42501 PAGE_ACCESS_DENIED: blend-tickets';
/** Requests that must be refused, or change no row, with nothing written. */
function refusedList() {
  const list = [];
  const refused = (name, uid, action, kind, before = '') => list.push([name, uid, `${before} f0 := ${SNAP}; ${read(action, kind)} ${caught(act(action, uid, kind))}
    v := t || ' ' || COALESCE(CASE WHEN jsonb_typeof(r) = 'number' THEN r::text || ' rows' END, '') || ', nothing changed ' || (f0 = ${SNAP});`]);
  for (const action of Object.keys(ACTIONS)) {
    for (const kind of ['theirs', 'adminNamed', 'exRep']) refused(`P2 rep: ${action}, ${kind}`, REP, action, kind);
    refused(`P2 the rep who entered it, naming another: ${action}`, REPB, action, 'named');
    refused(`P3 page off: ${action}, their own`, PAGE_OFF, action, 'offPage');
    refused(`P3 page off: ${action}, admin-entered`, PAGE_OFF, action, 'shared');
    refused(`role today: ${action}, an admin made a sales rep`, REP, action, 'exAdmin', setUp(`UPDATE public.profiles SET role = 'sales_rep' WHERE id = '${OFF_ADMIN}';`));
  }
  return list;
}

/** Stored photos: a folder is named after its ticket's id. NEW_FOLDER has no ticket yet. */
const NEW_FOLDER = id('9f01');
const photo = (folder, who) => `${folder}/${who}.jpg`;
function seedPhotos() {
  const rowsFor = [...Object.entries(KINDS).map(([kind, [by]]) => [photo(ticket(kind, 'fresh'), 'first'), by]), [photo(NEW_FOLDER, 'rep'), REP], [photo(NEW_FOLDER, 'rep-b'), REPB], [photo(NEW_FOLDER, 'page-off'), PAGE_OFF]];
  // The harness's stand-in storage table has no app grants; live gives signed-in users these, and row security decides.
  psql(`GRANT USAGE ON SCHEMA storage TO authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
    DELETE FROM storage.objects WHERE name LIKE '${FIXTURE_ID}%';
    INSERT INTO storage.objects (bucket_id, name, owner_id, metadata) VALUES ${rowsFor.map(([name, by]) => `('blend-ticket-images', '${name}', '${by}', '{}')`).join(', ')};`, { user: 'supabase_admin' });
}
/** What happens when `uid` replaces, deletes and adds a photo in one folder. */
function photoTry(uid, folder, file = 'first', before = '') {
  const count = 'GET DIAGNOSTICS n = ROW_COUNT;';
  const where = `WHERE bucket_id = 'blend-ticket-images' AND name = '${photo(folder, file)}'`;
  const step = (word, sql) => `n := 0; ${caught(`${sql} ${count}`)} v := v || '${word} ' || CASE WHEN t = 'allowed' THEN n::text ELSE left(t, 5) END || ' ';`;
  return `${before} v := ''; ${step('replace', `UPDATE storage.objects SET metadata = '{"size": 2}' ${where};`)}
    ${step('add', `INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('blend-ticket-images', '${photo(folder, 'added')}', '${uid}');`)}
    ${step('delete', `DELETE FROM storage.objects ${where};`)} v := btrim(v);`;
}
const ALL_OK = 'replace 1 add 1 delete 1'; const NONE = 'replace 0 add 42501 delete 0'; const OLD_FILE = 'replace 1 add 1 delete 1';
/** name, person, probe, result on the previous version, result now. */
function photoList() {
  const f = (kind) => ticket(kind, 'fresh');
  const give = (to) => setUp(`UPDATE public.blend_tickets SET salesman_id = '${to}' WHERE id = '${f('mine')}';`);
  const move = (from, to, file = 'first') => `n := 0; ${caught(`UPDATE storage.objects SET name = '${photo(to, 'moved')}' WHERE name = '${photo(from, file)}'; GET DIAGNOSTICS n = ROW_COUNT;`)} v := left(t, 7) || ' ' || n;`;
  const see = asUser(`v := (SELECT count(*) FROM storage.objects WHERE name LIKE '${FIXTURE_ID}%')::text;`);
  const every = String(Object.keys(KINDS).length + 3);
  return [
    ['own ticket', REP, photoTry(REP, f('mine')), OLD_FILE, NONE],
    ['ticket naming them, entered by another rep', REP, photoTry(REP, f('named')), 'replace 0 add 1 delete 0', NONE],
    ['admin-entered ticket', REP, photoTry(REP, f('shared')), 'replace 0 add 1 delete 0', NONE],
    ...['theirs', 'adminNamed', 'exRep'].map((k) => [`another rep's ticket (${k})`, REP, photoTry(REP, f(k)), 'replace 0 add 1 delete 0', NONE]),
    ['the uploader, on a ticket naming another rep', REPB, photoTry(REPB, f('named')), OLD_FILE, NONE],
    ['the uploader, after the ticket went to another rep', REP, photoTry(REP, f('mine'), 'first', give(REPB)), OLD_FILE, NONE],
    ['the new owner, after the ticket came to them', REPB, photoTry(REPB, f('mine'), 'first', give(REPB)), 'replace 0 add 1 delete 0', NONE],
    ['page off, their own ticket', PAGE_OFF, photoTry(PAGE_OFF, f('offPage')), OLD_FILE, NONE],
    ['admin', ADMIN, photoTry(ADMIN, f('theirs')), ALL_OK, ALL_OK],
    ['admin listed as page-off', ADMIN_LISTED, photoTry(ADMIN_LISTED, f('theirs')), ALL_OK, ALL_OK],
    ['driver', DRIVER, photoTry(DRIVER, f('shared')), NONE, NONE],
    ['switched-off rep, their own ticket', OFF_REP, photoTry(OFF_REP, f('exRep')), NONE, NONE],
    ['before the ticket exists, their own upload', REP, photoTry(REP, NEW_FOLDER, 'rep'), ALL_OK, NONE],
    ['admin, before the ticket exists', ADMIN, photoTry(ADMIN, NEW_FOLDER, 'rep'), ALL_OK, ALL_OK],
    ['before the ticket exists, another rep’s upload', REP, photoTry(REP, NEW_FOLDER, 'rep-b'), 'replace 0 add 1 delete 0', NONE],
    ['before the ticket exists, page off', PAGE_OFF, photoTry(PAGE_OFF, NEW_FOLDER, 'page-off'), ALL_OK, NONE],
    ['moved from their ticket to another rep’s', REP, move(f('mine'), f('theirs')), 'allowed 1', 'allowed 0'],
    ['moved from a new upload to their ticket', REP, move(NEW_FOLDER, f('mine'), 'rep'), 'allowed 1', 'allowed 0'],
    ['their own ticket, deleted', REP, photoTry(REP, f('mine'), 'first', setUp(`UPDATE public.blend_tickets SET deleted_at = now() WHERE id = '${f('mine')}';`)), OLD_FILE, NONE],
    ['moved from another rep’s ticket to theirs', REP, move(f('theirs'), f('mine')), 'allowed 0', 'allowed 0'],
    ...[['rep', REP], ['page-off rep', PAGE_OFF], ['admin', ADMIN]].map(([who, uid]) => [`${who} reads`, uid, see, every, every]),
    ['driver reads', DRIVER, see, '0', '0'],
  ];
}
function provePhotos(which) {
  const list = photoList();
  const got = probe(list.map(([name, uid, body]) => [name, uid, body]));
  for (const [name, , , was, now] of list) check(`P14 photos ${which === 'now' ? 'now' : 'on the previous version'}: ${name}`, got[name], which === 'now' ? now : was);
}

function applyCandidate() {
  const r = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(r.status, 0, `candidate failed to apply:\n${r.stdout}\n${r.stderr}`);
}
const runReverse = (...flags) => docker(fileArgs(...flags), { input: readFileSync(REVERSE_PATH, 'utf8'), allowFailure: true });
function reverseCandidate() {
  const r = runReverse('-1');
  assert.equal(r.status, 0, `reverse failed:\n${r.stdout}\n${r.stderr}`);
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`);
}
const FUNCTIONS = `p.pronamespace = 'public'::regnamespace`;
/** Every public function, policy and trigger except the named attribute `without`. */
const catalog = (withBodies) => scalar(`SELECT md5((SELECT string_agg(concat_ws('|', p.oid::regprocedure, p.proowner::regrole, p.prosecdef, p.provolatile::text, p.proconfig::text, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid), p.proacl::text
    ${withBodies ? ", md5(replace(p.prosrc, chr(13), ''))" : ''}), chr(10) ORDER BY p.oid::regprocedure::text) FROM pg_proc p WHERE ${FUNCTIONS}
      ${withBodies ? '' : "AND p.proname NOT IN ('can_change_blend_ticket', '_require_blend_tickets_page', '_require_own_blend_tickets', '_guard_blend_ticket_uploader', '_guard_blend_ticket_line_owner')"})
  ${withBodies ? `|| (SELECT string_agg(concat_ws('|', tablename, policyname, permissive, roles::text, cmd, qual, with_check), chr(10) ORDER BY tablename, policyname) FROM pg_policies WHERE schemaname IN ('public', 'storage'))
  || (SELECT string_agg(pg_get_triggerdef(oid), chr(10) ORDER BY tgrelid::regclass::text, tgname) FROM pg_trigger WHERE NOT tgisinternal)` : ''});`);

function session(name) {
  const child = spawn('docker', fileArgs('-A', '-t'), { cwd: ROOT, timeout: 60_000 });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (c) => { out += c; });
  child.stdin.on('error', (e) => { out += e.message; });
  const done = new Promise((resolve) => child.once('close', () => resolve(out)));
  child.stdin.write(`SET application_name = '${name}';\nBEGIN;\n`);
  return { child, done };
}
async function until(sql, message) {
  for (const deadline = Date.now() + 25_000; Date.now() < deadline; await setTimeout(100)) if (scalar(sql) === 't') return;
  throw new Error(message);
}
const waiting = (name, holder = 'bto-holder') => until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = '${holder}' AND b.application_name = '${name}'
  AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`, `${name} never waited`);
/** `change` lands while the request waits for the ticket. */
async function proveChangeDuringWait(name, change, undo, uid, action, kind, expected) {
  const t = ticket(kind, ACTIONS[action].state);
  const holder = session('bto-holder'); let caller;
  try {
    holder.child.stdin.write(`${claims(ADMIN)}\nSELECT 1 FROM public.blend_tickets WHERE id = '${t}' FOR UPDATE;\n${change}\nSELECT 1 /* bto-ready */;\n`);
    await until("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'bto-holder' AND state = 'idle in transaction' AND query LIKE '%bto-ready%');", 'the holder never got ready');
    caller = session('bto-caller');
    caller.child.stdin.end(`${claims(uid)}\nDO $c$ DECLARE r jsonb; r3 jsonb; n bigint; BEGIN ${read(action, kind)} ${asUser(act(action, uid, kind, `bto-wait-${action}`))} RAISE NOTICE 'ALLOWED % rows', n; END $c$;\nROLLBACK;\n`);
    await waiting('bto-caller');
    holder.child.stdin.end('COMMIT;\n');
    await holder.done;
    const out = await caller.done;
    check(name, /(?:ERROR|NOTICE):\s+(.*)/.exec(out)?.[1].trim() ?? out.trim(), expected);
  } finally {
    holder.child.kill(); caller?.child.kill();
    psql(`BEGIN; SET LOCAL session_replication_role = replica; ${undo} COMMIT;`);
  }
}
async function proveOppositeOrder() {
  const pair = [ticket('mine', 'fresh'), ticket('mine', 'fresh', 1)].sort();
  const holder = session('bto-holder'); const calls = [];
  try {
    holder.child.stdin.write(`SELECT 1 FROM public.blend_tickets WHERE id = '${pair[0]}' FOR UPDATE;\nSELECT 1 /* bto-ready */;\n`);
    await until("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'bto-holder' AND state = 'idle in transaction' AND query LIKE '%bto-ready%');", 'the holder never got ready');
    for (const [i, order] of [pair, [...pair].reverse()].entries()) {
      const s = session(`bto-order-${i}`); calls.push(s);
      s.child.stdin.end(`${claims(REP)}\nSET LOCAL ROLE authenticated;\nSELECT public.batch_approve_blend_tickets(${ids(order)}, '${REP}', 'bto-order-${i}');\nCOMMIT;\n`);
      await until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'bto-order-${i}' AND wait_event_type = 'Lock');`, `call ${i} never waited`);
    }
    check('P12 while both wait, neither holds the later ticket', scalar(`BEGIN; SELECT count(*) FROM (SELECT 1 FROM public.blend_tickets WHERE id = '${pair[1]}' FOR UPDATE NOWAIT) x; ROLLBACK;`), '1');
    holder.child.stdin.end('COMMIT;\n');
    const outs = await Promise.all(calls.map((c) => c.done));
    check('P12 two approvals in opposite order both finish', outs.map((o) => /ERROR:.*/.exec(o)?.[0] ?? /"approved_count": (\d+)/.exec(o)?.[1]).sort().join(' and '), '0 and 2');
  } finally {
    holder.child.kill(); for (const c of calls) c.child.kill();
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.blend_tickets SET review_status = 'unreviewed', reviewed_by = NULL, reviewed_at = NULL, updated_at = '2027-05-03T12:00:00Z' WHERE id = ANY (${ids(pair)});
      DELETE FROM public.idempotency_keys WHERE idempotency_key LIKE 'bto-%'; COMMIT;`);
  }
}

try {
  if (!reuse) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else if (scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`) === '1') {
    reverseCandidate();
  }
  seedFixtures();
  seedPhotos();

  console.log('\n[previous version]');
  provePhotos('before');
  const oldCatalog = catalog(false); const oldAll = catalog(true);
  const previous = probe(allowedList());
  const rowsBefore = scalar(`SELECT ${SNAP};`);

  console.log('\n[apply] candidate as one message');
  const auto = docker(fileArgs(), { input: readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true });
  assert.match(auto.stderr, /BLEND_TICKET_OWNER_NOT_IN_TRANSACTION/, `statement by statement must be refused:\n${auto.stderr}`);
  check('refused statement by statement, nothing changed', String(catalog(true) === oldAll), 'true');
  applyCandidate();
  check('every other function, and the owner, security, settings, arguments, result and grants of the seven, unchanged', String(catalog(false) === oldCatalog), 'true');
  check('applying changed no row', String(scalar(`SELECT ${SNAP};`) === rowsBefore), 'true');
  assert.match(applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true }).stderr, /BLEND_TICKET_OWNER_PREFLIGHT/, 'a second apply must be refused');

  console.log('\n[allowed] the same requests again');
  const now = probe(allowedList());
  for (const [name, text] of Object.entries(previous)) {
    const at = [...text].findIndex((c, i) => c !== now[name][i]);
    assert.ok(now[name] === text, `${name}: differs from the previous version:\n was ...${text.slice(Math.max(0, at - 120), at + 120)}\n now ...${now[name].slice(Math.max(0, at - 120), at + 120)}`);
    if (name.startsWith('P1 ')) {
      assert.match(text, /^allowed /, name);
      const action = name.split(': ')[1].replace(/, [^,]+$/, '');
      if (action !== 'billing status') assert.match(text, /\| wrote [+-]/, `${name}: wrote nothing, so it proves nothing`);
    }
    if (name.startsWith('P4')) assert.equal(text, 'same answer true, nothing more written true', name);
    if (name.startsWith('P10')) assert.match(text, /^P0001 .*(INSUFFICIENT|ROLE|denied|only|requires).*nothing changed true$/i, name);
    checks += 1;
    console.log(`  PASS  ${name}: same as before (${text.slice(0, 110)})`);
  }
  assert.match(previous['P1 rep: file (stock at completion), mine'], /application_records/);
  assert.match(previous['P1 rep: file (batch stock), mine'], /application_records/);

  console.log('\n[refused] nothing written');
  for (const [name, text] of Object.entries(probe(refusedList()))) {
    const action = Object.keys(ACTIONS).find((a) => name.includes(`: ${a}`) && (name.endsWith(`: ${a}`) || name.includes(`: ${a},`)));
    if (ACTIONS[action].rpc) check(name, text, `${name.startsWith('P3') ? PAGE : DENIED} , nothing changed true`);
    else check(name, text, action.startsWith('add') ? `${name.startsWith('P3') ? PAGE : DENIED} , nothing changed true` : 'allowed 0 rows, nothing changed true');
  }

  console.log('\n[the rest of the contract]');
  const both = (own, foreign) => ids([ticket(own, 'fresh'), ticket(foreign, 'fresh')]);
  const rest = probe([
    ...['approve', 'reject'].map((w) => [`P5 ${w} one own and one foreign`, REP, `f0 := ${SNAP}; ${caught(`r := to_jsonb(public.batch_${w}_blend_tickets(${both('mine', 'theirs')}, '${REP}', 'bto-1'));`)} v := t || ', nothing changed ' || (f0 = ${SNAP});`]),
    ...Object.keys(LATE).map((a) => [`P5 ${a}: a foreign ticket saved after the first check`, REP, `${read(a, 'theirs')} ${arrivesLate(a)} f0 := ${SNAP}; ${caught(act(a, REP, 'theirs'))} v := t || ', nothing changed ' || (f0 = ${SNAP});`]),
    ...RPCS.map((a) => [`P3 ${a}: a repeat after the page is turned off`, REP, `${read(a, 'mine')} ${asUser(act(a, REP, 'mine'))} ${setUp(`UPDATE public.profiles SET denied_pages = ARRAY['blend-tickets'] WHERE id = '${REP}';`)} ${caught(act(a, REP, 'mine'))} v := t;`]),
    ...RPCS.map((a) => [`P4 ${a}: a repeat after the ticket went to another rep`, REP, `${read(a, 'mine')} ${asUser(act(a, REP, 'mine'))} r2 := r; ${setUp(`UPDATE public.blend_tickets SET salesman_id = '${REPB}' WHERE id = '${ticket('mine', ACTIONS[a].state)}';`)} f0 := ${SNAP}; ${caught(act(a, REP, 'mine'))} v := t || ', same answer ' || (r = r2) || ', nothing more written ' || (f0 = ${SNAP});`]),
    ...RPCS.map((a) => [`role today: ${a}, a rep made an admin`, REP, `${setUp(`UPDATE public.profiles SET role = 'admin' WHERE id = '${REPB}';`)} ${read(a, 'theirs')} ${caught(act(a, REP, 'theirs'))} v := t;`]),
    ...[['line', 'blend_ticket_products', line], ['field row', 'blend_ticket_fields', ticketField]].flatMap(([what, table, row]) => [
      [`P7 move my ${what} onto a foreign ticket`, REP, `f0 := ${SNAP}; ${caught(`UPDATE public.${table} SET blend_ticket_id = '${ticket('theirs', 'fresh')}' WHERE id = '${row('mine', 'fresh')}';`)} v := left(t, 5) || ', nothing changed ' || (f0 = ${SNAP});`],
      [`P7 move a foreign ${what} onto my ticket`, REP, `f0 := ${SNAP}; ${caught(`UPDATE public.${table} SET blend_ticket_id = '${ticket('mine', 'fresh')}' WHERE id = '${row('theirs', 'fresh')}'; GET DIAGNOSTICS n = ROW_COUNT;`)} v := t || ' ' || n || ' rows, nothing changed ' || (f0 = ${SNAP});`],
    ]),
    ['P7 a foreign ticket keeps its salesperson', REP, `${caught(`UPDATE public.blend_tickets SET salesman_id = '${REP}' WHERE id = '${ticket('theirs', 'fresh')}'; GET DIAGNOSTICS n = ROW_COUNT;`)} v := t || ' ' || n || ' rows';`],
    ['P7 name myself on an admin-entered ticket', REP, `${caught(`UPDATE public.blend_tickets SET salesman_id = '${REP}' WHERE id = '${ticket('shared', 'fresh')}'; GET DIAGNOSTICS n = ROW_COUNT;`)} v := t || ' ' || n || ' rows';`],
    ['P8 a rep changes who entered their own ticket', REP, `${caught(`UPDATE public.blend_tickets SET uploaded_by = '${ADMIN}' WHERE id = '${ticket('mine', 'fresh')}';`)} v := t;`],
    ['P8 a rep takes an admin-entered ticket', REP, `${caught(`UPDATE public.blend_tickets SET uploaded_by = '${REP}' WHERE id = '${ticket('shared', 'fresh')}';`)} v := t;`],
    ['P8 an admin changes who entered it', ADMIN, `${caught(`UPDATE public.blend_tickets SET uploaded_by = '${REP}' WHERE id = '${ticket('theirs', 'fresh')}'; GET DIAGNOSTICS n = ROW_COUNT;`)} v := t || ' ' || n || ' rows';`],
    ['P8 a rep writes the same value back', REP, `${caught(`UPDATE public.blend_tickets SET uploaded_by = uploaded_by WHERE id = '${ticket('mine', 'fresh')}'; GET DIAGNOSTICS n = ROW_COUNT;`)} v := t || ' ' || n || ' rows';`],
    ['P9 voiding another rep’s invoice frees the ticket', ADMIN, `${setUp(`INSERT INTO public.invoices (id, invoice_number, customer_id, status, blend_ticket_id, created_by, salesman_id, total_amount_cents, posted_at) VALUES ('${id('1a1')}', 'BTO-INV', '${CUST}', 'posted', '${ticket('mine', 'old')}', '${REPB}', '${REPB}', 0, now());
        UPDATE public.blend_tickets SET payment_status = 'billed' WHERE id = '${ticket('mine', 'old')}';`)} ${caught(`r := to_jsonb(public.void_invoice('${id('1a1')}', '[BTO] void', 'bto-void'));`)}
      v := t || ', ticket ' || (SELECT payment_status FROM public.blend_tickets WHERE id = '${ticket('mine', 'old')}');`],
    ['the private steps are not callable', REP, `${caught('PERFORM public._require_blend_tickets_page();')} v := left(t, 5); ${caught(`PERFORM public._require_own_blend_tickets('{}'::uuid[]);`)} v := v || ' ' || left(t, 5);`],
    ['P10 signed out', REP, `SELECT string_agg(p.proname, ',') INTO v FROM pg_proc p WHERE ${FUNCTIONS} AND p.proname IN ('can_change_blend_ticket', 'batch_approve_blend_tickets', 'batch_reject_blend_tickets', 'save_blend_ticket', 'save_blend_ticket_fields', 'create_application_record_from_blend_ticket', 'set_blend_ticket_product_quote_price', 'update_blend_ticket_billing_status') AND has_function_privilege('anon', p.oid, 'EXECUTE'); v := COALESCE(v, 'none');`],
    ['P10 filing a batch ticket still needs the Jobs page', REP, `${setUp(`UPDATE public.profiles SET denied_pages = ARRAY['jobs'] WHERE id = '${REP}';`)} ${caught(act('file (batch stock)', REP, 'mine'))} v := t; ${caught(act('file (stock at completion)', REP, 'mine', 'bto-2'))} v := left(v, 23) || ' / at completion ' || t;`],
  ]);
  const expectRest = (name) => {
    if (name.startsWith('P5')) return `${DENIED}, nothing changed true`;
    if (name.startsWith('P3')) return PAGE;
    if (name.startsWith('P4')) return name.includes('pick a quoted price') ? /^P0001 SALESMAN_SCOPE_DENIED: .*nothing more written true$/ : 'allowed, same answer true, nothing more written true';
    if (name.startsWith('role today')) return 'allowed';
    if (name.startsWith('P7 move my')) return 'P0001, nothing changed true';
    if (name.startsWith('P7 move a')) return 'allowed 0 rows, nothing changed true';
    return {
      'P7 a foreign ticket keeps its salesperson': 'allowed 0 rows',
      'P7 name myself on an admin-entered ticket': 'allowed 1 rows',
      'P8 a rep changes who entered their own ticket': '42501 BLEND_TICKET_UPLOADER_LOCKED: only an admin can change who entered a blend ticket',
      'P8 a rep takes an admin-entered ticket': '42501 BLEND_TICKET_UPLOADER_LOCKED: only an admin can change who entered a blend ticket',
      'P8 an admin changes who entered it': 'allowed 1 rows',
      'P8 a rep writes the same value back': 'allowed 1 rows',
      'P9 voiding another rep’s invoice frees the ticket': 'allowed, ticket unbilled',
      'the private steps are not callable': '42501 42501',
      'P10 signed out': 'none',
      'P10 filing a batch ticket still needs the Jobs page': 'P0001 INSUFFICIENT_ROLE / at completion allowed',
    }[name];
  };
  for (const [name, text] of Object.entries(rest)) check(name, text, expectRest(name));

  console.log('\n[photos]');
  provePhotos('now');

  console.log('\n[wait] real connections');
  for (const action of ['approve', 'reject', 'save', 'save fields', 'pick a quoted price', 'billing status', 'file (stock at completion)', 'file (batch stock)', 'delete',
    'change a product line directly', 'remove a product line directly', 'add a product line directly', 'change a field row directly', 'remove a field row directly', 'add a field row directly']) {
    const t = ticket('mine', ACTIONS[action].state);
    await proveChangeDuringWait(`P6 ${action}: the ticket goes to another rep during the wait`, `UPDATE public.blend_tickets SET salesman_id = '${REPB}' WHERE id = '${t}';`,
      `UPDATE public.blend_tickets SET salesman_id = NULL, updated_at = '2027-05-03T12:00:00Z' WHERE id = '${t}';`, REP, action, 'mine',
      action === 'delete' ? 'ALLOWED 0 rows' : DENIED.slice(6));
  }
  await proveChangeDuringWait('P6 approve: the page is turned off during the wait', `UPDATE public.profiles SET denied_pages = ARRAY['blend-tickets'] WHERE id = '${REP}';`,
    `UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${REP}';`, REP, 'approve', 'mine', PAGE.slice(6));
  await proveChangeDuringWait('P6 change a product line directly: the page is turned off during the wait', `UPDATE public.profiles SET denied_pages = ARRAY['blend-tickets'] WHERE id = '${REP}';`,
    `UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${REP}';`, REP, 'change a product line directly', 'mine', PAGE.slice(6));
  for (const action of ['change a product line directly', 'change a field row directly']) {
    await proveChangeDuringWait(`P6 ${action}: an admin still can after the ticket changes hands`, `UPDATE public.blend_tickets SET salesman_id = '${REPB}' WHERE id = '${ticket('mine', 'fresh')}';`,
      `UPDATE public.blend_tickets SET salesman_id = NULL, updated_at = '2027-05-03T12:00:00Z' WHERE id = '${ticket('mine', 'fresh')}';`, ADMIN, action, 'mine', 'ALLOWED 1 rows');
  }
  await proveOppositeOrder();

  console.log('\n[reverse]');
  const rowsNow = scalar(`SELECT ${SNAP};`);
  reverseCandidate();
  check('P11 the reverse file restores every function, policy and trigger', String(catalog(true) === oldAll), 'true');
  assert.match(runReverse('-1').stderr, /BLEND_TICKET_OWNER_REVERSE_PREFLIGHT/, 'a second reverse must be refused');
  applyCandidate();
  check('P11 the candidate applies again', probe([['again', REP, `${caught(act('approve', REP, 'theirs'))} v := t;`]]).again, DENIED);
  check('P11 reverse and re-apply changed no row', String(scalar(`SELECT ${SNAP};`) === rowsNow), 'true');

  console.log(`\nBLEND_TICKET_OWNER_PROOF_PASS (${checks} checks)`);
} finally {
  if (!keep) removeContainer();
  else console.log(`[blend-owner] left ${NAME} running`);
}
