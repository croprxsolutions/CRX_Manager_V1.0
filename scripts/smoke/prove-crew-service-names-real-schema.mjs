#!/usr/bin/env node
/**
 * Real-schema proof for the crew service change (contract: docs/plans/2026-12-31-crew-service-names-CONTRACT.md).
 *   step 1  20270505000000_crew_service_view.sql           adds application_services_crew
 *   step 2  service_recipe_office_read, numbered after it  services and recipe lines are read by admin, Office and sales reps;
 *                                                          returns by admin and sales reps
 * (step 2 lands in its own PR; while its file is absent this proves step 1 and says so).
 *
 * undo-paths/harness.mjs replays every earlier migration into a disposable database (network none). Every user signs in as
 * `authenticated` and reads the full rows they receive, before, after each step and after each undo.
 *
 * Run: node scripts/smoke/prove-crew-service-names-real-schema.mjs   (needs Docker; never touches live)
 * Reuse a container built up to step 1: UNDO_PATHS_CONTAINER=<name> CSN_REUSE=1 (the container is kept)
 * Prints CREW_SERVICE_NAMES_PROOF_PASS (step 1 only: CREW_SERVICE_VIEW_PROOF_PASS).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { applyAsOneMessage, attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

// By name, not number: a held migration is renumbered before it lands.
const stem = (name) => readdirSync(path.join(ROOT, 'supabase', 'migrations')).find((f) => /^\d{14}_/.test(f) && f.slice(15) === `${name}.sql`)?.slice(0, -4);
const VIEW = stem('crew_service_view');
const RULE = stem('service_recipe_office_read');
const REUSE = process.env.CSN_REUSE === '1';
const migration = (file) => path.join(ROOT, 'supabase', 'migrations', `${file}.sql`);
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const viewSql = read(migration(VIEW));
const hasRule = Boolean(RULE);
const ruleSql = hasRule ? read(migration(RULE)) : null;
const smoke = (name) => read(path.join(ROOT, 'scripts', 'smoke', name));
const run = (sql, flags = ['-1']) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags],
  { input: sql, allowFailure: true });
// The migrations go in as the live apply sends them: one message with their ledger row. Undone, the row goes too.
const migrated = (file, label) => { const r = applyAsOneMessage(migration(file), { allowFailure: true }); assert.equal(r.status, 0, `${label} failed:\n${r.stderr}`); return r; };
const forget = (file) => psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${file}';`);
const applied = (sql, label) => { const r = run(sql); assert.equal(r.status, 0, `${label} failed:\n${r.stderr}`); return r; };

const STAFF = { admin: USERS.admin, office: id('0f1'), rep: USERS.rep };
const FIELD = { applicator: USERS.applicator, driver: USERS.driver, recipient: id('0f2') };
const EX = { exAdmin: id('0f3'), exOffice: id('0f4'), exRep: id('0f5'), exApplicator: id('0f6') };
const ACTORS = { ...STAFF, ...FIELD, ...EX };
const SERVICE = id('5e1'), RETIRED = id('5e2'), RECIPE = id('5e3'), LINE = id('5e4');
// One return per requester: two reps (one still a rep), three people whose role has changed since, one account that is off.
const REQUESTERS = { rep: USERS.rep, office: STAFF.office, applicator: USERS.applicator, driver: USERS.driver, exRep: EX.exRep };
const returnId = (who) => `md5('csn-return-${who}')::uuid`;
const COLUMNS = ['id', 'name', 'is_active', 'sort_order'];
const TABLES = ['application_services', 'blend_recipe_items', 'returns', 'return_items'];

function seedFixtures() {
  if (scalar(`SELECT count(*) FROM public.application_services WHERE id = '${SERVICE}';`) === '1') return;
  if (scalar(`SELECT count(*) FROM auth.users WHERE id = '${USERS.admin}';`) === '0') seedUsers();
  const users = { office: [STAFF.office, 'office', true], recipient: [FIELD.recipient, 'entity_recipient', true],
    exAdmin: [EX.exAdmin, 'admin', false], exOffice: [EX.exOffice, 'office', false], exRep: [EX.exRep, 'sales_rep', false], exApplicator: [EX.exApplicator, 'applicator', false] };
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    ${Object.entries(users).map(([who, [uid, role, active]]) => `
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${uid}', 'csn-${who}@example.invalid', '{"full_name":"[CSN] ${who}","role":"${role}"}'::jsonb) ON CONFLICT DO NOTHING;
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES ('${uid}', 'csn-${who}@example.invalid', '[CSN] ${who}', '${role}', ${active})
      ON CONFLICT (id) DO UPDATE SET role = excluded.role, is_active = excluded.is_active;`).join('')}
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, sort_order)
      VALUES ('${SERVICE}', '[CSN] Current service', 1234, 777, true, 1), ('${RETIRED}', '[CSN] Retired service', 9876, 555, false, 2);
    INSERT INTO public.blend_recipes (id, name, recipe_type, created_by) VALUES ('${RECIPE}', '[CSN] Recipe', 'generic', '${USERS.applicator}');
    INSERT INTO public.blend_recipe_items (id, recipe_id, product_id, product_name, quantity, unit, price_per_unit_cents)
      VALUES ('${LINE}', '${RECIPE}', '${id('e1')}', '[CSN] Product', 5, 'gal', 4321);
    ${Object.entries(REQUESTERS).map(([who, uid]) => `
    INSERT INTO public.returns (id, return_number, order_id, customer_id, status, reason, requested_by, total_credit_cents)
      VALUES (${returnId(who)}, 'CSN-${who}', gen_random_uuid(), gen_random_uuid(), 'requested', 'other', '${uid}', 5555);
    INSERT INTO public.return_items (id, return_id, order_item_id, product_id, product_name, quantity, unit, unit_price_cents, extended_cents)
      VALUES (md5('csn-line-${who}')::uuid, ${returnId(who)}, gen_random_uuid(), '${id('e1')}', '[CSN] Product', 1, 'gal', 5555, 5555);`).join('')}
    COMMIT;`);
}

// Whole rows are refused to everyone where a cost column is blocked, so each user reads every column they are granted.
const granted = {};
const rowsOf = (relation, where) => {
  granted[relation] ??= scalar(`SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.${relation}'::regclass
    AND attnum > 0 AND NOT attisdropped AND has_column_privilege('authenticated', attrelid, attnum, 'SELECT');`);
  return `(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb)::text FROM (SELECT ${granted[relation]} FROM public.${relation} WHERE ${where}) t)`;
};
const probe = (uid, sql) => attempt(uid, `BEGIN SET LOCAL ROLE authenticated; EXECUTE $q$SELECT (${sql})::text$q$ INTO v; RESET ROLE; EXCEPTION WHEN OTHERS THEN v := 'ERROR ' || SQLERRM; END;`)
  .replace(/^ok\|/, '');
const count = (relation) => `SELECT count(*) FROM public.${relation}`;
const snapshot = (withView) => Object.fromEntries(Object.entries(ACTORS).map(([who, uid]) => [who, {
  application_services: probe(uid, rowsOf('application_services', `id IN ('${SERVICE}', '${RETIRED}')`)),
  blend_recipe_items: probe(uid, rowsOf('blend_recipe_items', `id = '${LINE}'`)),
  returns: probe(uid, rowsOf('returns', `return_number LIKE 'CSN-%'`)),
  return_items: probe(uid, rowsOf('return_items', `product_name = '[CSN] Product'`)),
  counts: TABLES.map((t) => probe(uid, count(t))).join('|'),
  recipes: probe(uid, rowsOf('blend_recipes', `id = '${RECIPE}'`)),
  ...(withView ? { crew: probe(uid, rowsOf('application_services_crew', `id IN ('${SERVICE}', '${RETIRED}')`)), crewEvery: probe(uid, count('application_services_crew')) } : {}),
}]));
const policies = () => scalar(`SELECT md5(string_agg(tablename||'|'||policyname||'|'||cmd||'|'||permissive||'|'||roles::text||'|'||coalesce(qual,'')||'|'||coalesce(with_check,''), E'\\n' ORDER BY tablename, policyname COLLATE "C"))
  FROM pg_policies WHERE schemaname = 'public' AND tablename IN (${TABLES.map((t) => `'${t}'`).join(', ')});`);
const anon = (relation) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'],
  { input: `BEGIN; SET LOCAL ROLE anon; SELECT count(id) FROM public.${relation}; ROLLBACK;`, allowFailure: true });
const same = (now, then, who, keys, label) => { for (const key of keys) assert.equal(now[who][key], then[who][key], `${who}: ${key} ${label}`); };
const ALL = [...TABLES, 'counts', 'recipes'];

function checkView(now, before) {
  const total = scalar('SELECT count(*) FROM public.application_services;');
  for (const who of [...Object.keys(STAFF), ...Object.keys(FIELD)]) {
    const rows = JSON.parse(now[who].crew);
    assert.equal(rows.length, 2, `${who}: both services, the retired one too`);
    assert.equal(now[who].crewEvery, total, `${who}: every service`);
    const base = new Map(JSON.parse(before[who].application_services).map((row) => [row.id, row]));
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), COLUMNS.slice().sort(), `${who}: exactly the 4 columns`);
      for (const c of COLUMNS) assert.deepEqual(row[c], base.get(row.id)[c], `${who}: ${c} is the value read before`);
    }
  }
  for (const who of Object.keys(EX)) { assert.equal(now[who].crew, '[]', `${who} (inactive) reads nothing`); assert.equal(now[who].crewEvery, '0'); }
  for (const column of ['default_rate_per_acre_cents', 'cost_per_acre_cents', 'bills_customer', 'outside_vendor_id']) {
    assert.match(probe(FIELD.applicator, `SELECT count(${column}) FROM public.application_services_crew`), /does not exist/, `${column} is not in the view`);
  }
  assert.match(anon('application_services_crew').stderr, /permission denied/);
  assert.equal(scalar('BEGIN; SET LOCAL ROLE service_role; SELECT count(*) FROM public.application_services_crew; ROLLBACK;'), total, 'service_role: every service');
  for (const uid of [FIELD.applicator, FIELD.driver, USERS.admin]) {
    assert.match(attempt(uid, `SET LOCAL ROLE authenticated; UPDATE public.application_services_crew SET name = 'x'; RESET ROLE;`), /permission denied/);
    assert.match(attempt(uid, `SET LOCAL ROLE authenticated; DELETE FROM public.application_services_crew WHERE id = '${SERVICE}'; RESET ROLE;`), /permission denied/);
  }
}

let code = 0;
try {
  // A kept container must be one the harness built up to step 1: no network, every earlier migration and no later one.
  if (REUSE) {
    assert.equal(docker(['inspect', NAME, '--format', '{{.HostConfig.NetworkMode}}']).stdout.trim(), 'none', `${NAME} is not a proof container`);
    const latest = readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f < `${VIEW}.sql`).sort().at(-1).slice(0, -4);
    assert.equal(scalar('SELECT name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 1;'), latest, `${NAME} is not built up to step 1`);
  }
  if (!REUSE) buildContainer({ stopBefore: `${VIEW}.sql` });
  seedFixtures();
  const rules0 = policies(), before = snapshot(false);
  for (const who of [...Object.keys(STAFF), ...Object.keys(FIELD)]) {
    assert.match(before[who].application_services, /"default_rate_per_acre_cents": ?1234/, `${who} reads the rate today`);
    assert.match(before[who].blend_recipe_items, /"price_per_unit_cents": ?4321/, `${who} reads the recipe price today`);
  }
  for (const who of ['applicator', 'driver', 'office']) assert.equal(JSON.parse(before[who].returns).length, 1, `${who}: a former rep reads the return they requested today`);
  for (const who of ['applicator', 'driver', 'office', 'recipient']) {
    // Every role but admin and sales rep is refused before anything is written, so none can become a requester.
    assert.match(attempt(ACTORS[who], `SET LOCAL ROLE authenticated; PERFORM public.create_return('{"reason":"x"}'::jsonb, '[]'::jsonb, 'csn-${who}'); RESET ROLE;`), /INSUFFICIENT_ROLE/);
    assert.match(attempt(ACTORS[who], `SET LOCAL ROLE authenticated; INSERT INTO public.returns (return_number, customer_id, reason, requested_by) VALUES ('CSN-x', gen_random_uuid(), 'other', auth.uid()); RESET ROLE;`), /permission denied|row-level security/);
  }
  console.log('BEFORE: every active user reads the service rate and the recipe price; field roles, Office and commission recipients cannot request a return');

  assert.match(run(viewSql, []).stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
  assert.match(run(`BEGIN;\nCREATE POLICY probe_extra ON public.application_services FOR SELECT TO authenticated USING (false);\n${viewSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: application_services_select is not the rule/);
  assert.match(run(`BEGIN;\nALTER TABLE public.application_services DISABLE ROW LEVEL SECURITY;\n${viewSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: application_services must have row level security on/);
  assert.match(run(`BEGIN;\n${viewSql.replace('TO authenticated, service_role;', 'TO authenticated;')}\nROLLBACK;`, []).stderr, /POSTFLIGHT_FAIL: application_services_crew grants are wrong/);
  assert.match(run(`BEGIN;\n${viewSql.replace('DO $postflight$', 'GRANT SELECT ON public.application_services_crew TO anon;\nDO $postflight$')}\nROLLBACK;`, []).stderr, /POSTFLIGHT_FAIL: application_services_crew grants are wrong/);
  assert.match(run(`BEGIN;\n${viewSql.replace('DO $postflight$', 'GRANT UPDATE (name) ON public.application_services_crew TO authenticated;\nDO $postflight$')}\nROLLBACK;`, []).stderr, /POSTFLIGHT_FAIL: application_services_crew grants are wrong/);
  assert.match(migrated(VIEW, 'step 1').stderr, /POSTFLIGHT_OK/);
  assert.match(run(viewSql).stderr, /PREFLIGHT_FAIL: application_services_crew already exists/);
  const step1 = snapshot(true);
  checkView(step1, before);
  for (const who of Object.keys(ACTORS)) same(step1, before, who, ALL, 'unchanged by step 1');
  assert.equal(policies(), rules0);
  console.log('STEP 1: application_services_crew gives every active user every service, 4 columns, same values, no rate; read-only; anon refused; every existing read unchanged');

  if (hasRule) {
    assert.match(run(ruleSql, []).stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
    for (const t of TABLES) {
      assert.match(run(`BEGIN;\nCREATE POLICY probe_extra ON public.${t} FOR SELECT TO authenticated USING (false);\n${ruleSql}\nROLLBACK;`, []).stderr, new RegExp(`PREFLIGHT_FAIL: the read rule on ${t} is not`));
    }
    assert.match(run(`BEGIN;\nALTER VIEW public.application_services_crew SET (security_invoker = true);\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: application_services_crew must exist/);
    assert.match(run(`BEGIN;\nALTER VIEW public.application_services_crew RENAME COLUMN sort_order TO rate;\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: application_services_crew no longer has/);
    assert.match(run(`BEGIN;\nGRANT SELECT ON public.application_services_crew TO anon;\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: application_services_crew must exist/);
    assert.match(run(`BEGIN;\nGRANT UPDATE (name) ON public.application_services_crew TO authenticated;\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: application_services_crew must exist/);
    assert.match(migrated(RULE, 'step 2').stderr, /POSTFLIGHT_OK/);
    assert.match(run(smoke('crew-service-view-reverse.sql')).stderr, /REVERSE_FAIL: application_services is not in the state/);
    assert.match(run(ruleSql).stderr, /PREFLIGHT_FAIL: the read rule on application_services is not/);
    const step2 = snapshot(true);
    checkView(step2, before);
    for (const who of ['admin', 'rep']) same(step2, before, who, ALL, 'unchanged by step 2');
    same(step2, before, 'office', ['application_services', 'blend_recipe_items', 'recipes'], 'unchanged by step 2');
    // Office reads returns only as a requester from an earlier role; that goes, as it does for crews.
    for (const t of ['returns', 'return_items']) assert.equal(step2.office[t], '[]', `office: no ${t} rows`);
    assert.equal(step2.office.counts, [...before.office.counts.split('|').slice(0, 2), '0', '0'].join('|'));
    for (const who of [...Object.keys(FIELD), ...Object.keys(EX)]) {
      for (const t of TABLES) assert.equal(step2[who][t], '[]', `${who}: no ${t} rows`);
      assert.equal(step2[who].counts, '0|0|0|0', `${who}: no rows at all`);
      assert.equal(step2[who].recipes, before[who].recipes, `${who}: recipe names unchanged`);
    }
    // A rep still edits the return they requested, as before.
    assert.match(attempt(USERS.rep, `SET LOCAL ROLE authenticated; UPDATE public.returns SET notes = 'csn' WHERE id = ${returnId('rep')} RETURNING notes INTO STRICT v; RESET ROLE;`), /^ok\|csn/);
    console.log('STEP 2: driver, applicator and commission recipient read 0 services, recipe lines and returns, and the same names through the view; admin and rep unchanged; Office reads services and recipe lines as before and no returns; inactive users read nothing');
    assert.match(applied(smoke('service-recipe-office-read-reverse.sql'), 'step 2 reverse').stderr, /REVERSE_OK/);
    forget(RULE);
    assert.equal(policies(), rules0, 'the exact rules are back');
    assert.deepEqual(snapshot(true), step1);
    console.log('STEP 2 UNDONE: back to step 1 exactly');
  }
  assert.match(run(`BEGIN;\nREVOKE SELECT (name) ON public.application_services FROM authenticated;\n${smoke('crew-service-view-reverse.sql')}\nROLLBACK;`, []).stderr, /REVERSE_FAIL: signed-in users cannot read service names/);
  applied(smoke('crew-service-view-reverse.sql'), 'step 1 reverse');
  forget(VIEW);
  assert.equal(scalar(`SELECT to_regclass('public.application_services_crew') IS NULL;`), 't');
  assert.equal(policies(), rules0);
  assert.deepEqual(snapshot(false), before);
  console.log('STEP 1 UNDONE: back to before exactly');
  console.log(hasRule ? 'CREW_SERVICE_NAMES_PROOF_PASS' : 'CREW_SERVICE_VIEW_PROOF_PASS (step 2 file not present)');
} catch (e) { console.error(e.message); code = 1; } finally { if (!REUSE) removeContainer(); }
process.exit(code);
