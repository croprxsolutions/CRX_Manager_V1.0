#!/usr/bin/env node
/**
 * Real-schema proof for the crew product change (contract: docs/plans/2026-12-30-crew-product-columns-CONTRACT.md).
 *   step 1  20270504190000_crew_product_view.sql     adds products_crew; the loader worksheet payload reads it
 *   step 2  *_products_office_read.sql               products and its two history tables are read by admin, Office and sales reps only
 * (step 2 lands in its own PR; while its file is absent this proves step 1 and says so).
 *
 * undo-paths/harness.mjs replays every earlier migration into a disposable database (network none). Every user signs in
 * as `authenticated` and reads every product as the full row it receives, before, after each step and after each undo.
 *
 * Run: node scripts/smoke/prove-crew-product-columns-real-schema.mjs   (needs Docker; never touches live)
 * It always builds its own database and removes it, so it can never write to another one.
 * Prints CREW_PRODUCT_COLUMNS_PROOF_PASS (step 1 only: CREW_PRODUCT_VIEW_PROOF_PASS).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { A, D, K, J, seed } from './prove-applicator-crew-read-path-real-schema.mjs';
import { attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, USERS } from './undo-paths/harness.mjs';

const VIEW = '20270504190000_crew_product_view';
const migration = (stem) => path.join(ROOT, 'supabase', 'migrations', `${stem}.sql`);
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const viewSql = read(migration(VIEW));
// Found by name: step 2 is renumbered before it lands, and must sort after step 1.
const RULE = readdirSync(path.join(ROOT, 'supabase', 'migrations')).find((f) => f.endsWith('_products_office_read.sql'))?.slice(0, -4);
const hasRule = RULE !== undefined;
if (hasRule) assert.ok(RULE > VIEW, `${RULE} must come after ${VIEW}`);
const ruleSql = hasRule ? read(migration(RULE)) : null;
const smoke = (name) => read(path.join(ROOT, 'scripts', 'smoke', name));
const run = (sql, flags = ['-1']) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags],
  { input: sql, allowFailure: true });
const applied = (sql, label) => { const r = run(sql); assert.equal(r.status, 0, `${label} failed:\n${r.stderr}`); return r; };

const OFFICE = id('0f1'), RECIPIENT = id('0f2');
const EX = { exAdmin: id('0f3'), exOffice: id('0f4'), exRep: id('0f5'), exApplicator: id('0f6') };
const STAFF = { admin: USERS.admin, office: OFFICE, rep: USERS.rep };
const FIELD = { applicator: A, dispatched: D, driver: K, recipient: RECIPIENT };
const ACTORS = { ...STAFF, ...FIELD, ...EX };
const PRODUCT = id('e1'), RETIRED = id('e2');
const COLUMNS = ['id', 'product_name', 'sku', 'category', 'manufacturer', 'container_size', 'unit_size', 'container_unit', 'container_type',
  'inventory_unit', 'product_form', 'packaging_variant', 'return_policy', 'is_full_tote_only', 'is_active', 'product_family_id', 'epa_registration',
  'is_rup', 'signal_word', 'rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable', 'max_label_rate', 'max_label_rate_unit',
  'rate_per_acre', 'rate_unit', 'suggested_rate'];

function seedFixtures() {
  seed();
  if (scalar("SELECT count(*) FROM public.product_rate_events WHERE reason = '[CPC]';") === '0') psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.product_rate_events (event_type, product_id, reason, changed_by, after_values) VALUES ('corrected', '${PRODUCT}', '[CPC]', '${USERS.admin}', '{"tier1_price_per_acre": 12.34}');
    INSERT INTO public.product_parent_events (parent_id, event_type, reason, changed_by, affected) VALUES (gen_random_uuid(), 'rates_set', '[CPC]', '${USERS.admin}', '[{"tier1_price_per_acre": 12.34}]');
    COMMIT;`);
  if (scalar(`SELECT count(*) FROM public.products WHERE id = '${PRODUCT}';`) === '1') return;
  const users = { ...{ office: [OFFICE, 'office', true], recipient: [RECIPIENT, 'entity_recipient', true] },
    exAdmin: [EX.exAdmin, 'admin', false], exOffice: [EX.exOffice, 'office', false], exRep: [EX.exRep, 'sales_rep', false], exApplicator: [EX.exApplicator, 'applicator', false] };
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    ${Object.entries(users).map(([who, [uid, role, active]]) => `
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${uid}', 'cpc-${who}@example.invalid', '{"full_name":"[CPC] ${who}","role":"${role}"}'::jsonb) ON CONFLICT DO NOTHING;
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES ('${uid}', 'cpc-${who}@example.invalid', '[CPC] ${who}', '${role}', ${active})
      ON CONFLICT (id) DO UPDATE SET role = excluded.role, is_active = excluded.is_active;`).join('')}
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, is_active, is_rup, epa_registration, max_label_rate, max_label_rate_unit, tier1_price, tier2_price, tier3_price)
      VALUES ('${PRODUCT}', '[CPC] Current product', 'liquid', 'gal', true, true, '100-1', 2, 'gal/ac', 12.34, 11.11, 10.10),
             ('${RETIRED}', '[CPC] Retired product', 'dry', 'lb', false, false, NULL, NULL, NULL, 98.76, 90.00, 80.00);
    COMMIT;`);
}

const rowsOf = (relation) => `(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb)::text FROM ${relation} t WHERE t.id IN ('${PRODUCT}', '${RETIRED}'))`;
// Whole rows from products are refused to everyone (cost columns), so each user reads every column they are granted.
let granted;
const productRows = () => {
  granted ??= scalar(`SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.products'::regclass
    AND attnum > 0 AND NOT attisdropped AND has_column_privilege('authenticated', attrelid, attnum, 'SELECT');`);
  return rowsOf(`(SELECT ${granted} FROM public.products)`);
};
const loader = `(SELECT jsonb_build_object('w', public.get_loader_worksheet_weights(ARRAY[md5('crp-lw-A')::uuid, md5('crp-lw-B')::uuid, md5('crp-lw-C')::uuid], NULL) - 'read_at',
  'j', public.get_loader_worksheet_weights(NULL, ARRAY[${['A', 'B', 'C', 'E'].map(J).join(', ')}]) - 'read_at')::text)`;
const probe = (uid, sql) => attempt(uid, `BEGIN SET LOCAL ROLE authenticated; EXECUTE $q$SELECT (${sql})::text$q$ INTO v; RESET ROLE; EXCEPTION WHEN OTHERS THEN v := 'ERROR ' || SQLERRM; END;`)
  .replace(/^ok\|/, '');
const snapshot = () => Object.fromEntries(Object.entries(ACTORS).map(([who, uid]) => [who, {
  products: probe(uid, productRows()),
  every: probe(uid, 'SELECT count(*) FROM public.products'),
  history: probe(uid, `(SELECT count(*) FROM public.product_rate_events) || '|' || (SELECT count(*) FROM public.product_parent_events)`),
  crew: probe(uid, `CASE WHEN to_regclass('public.products_crew') IS NULL THEN 'no view' ELSE 'view' END`) === 'no view' ? 'no view' : probe(uid, rowsOf('public.products_crew')),
  crewEvery: probe(uid, 'SELECT count(*) FROM public.products_crew'),
  loader: probe(uid, loader),
}]));
const policies = () => scalar(`SELECT md5(string_agg(policyname||'|'||cmd||'|'||roles::text||'|'||coalesce(qual,'')||'|'||coalesce(with_check,''), E'\\n' ORDER BY policyname COLLATE "C"))
  FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('products', 'product_rate_events', 'product_parent_events');`);
const loaderBody = () => scalar(`SELECT md5(prosrc) || proacl::text FROM pg_proc WHERE oid = 'public.get_loader_worksheet_weights(uuid[],uuid[])'::regprocedure;`);
const anon = (relation) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'],
  { input: `BEGIN; SET LOCAL ROLE anon; SELECT count(id) FROM public.${relation}; ROLLBACK;`, allowFailure: true });

function checkView(now, before) {
  const total = scalar('SELECT count(*) FROM public.products;');
  for (const who of [...Object.keys(STAFF), ...Object.keys(FIELD)]) {
    const rows = JSON.parse(now[who].crew);
    assert.equal(rows.length, 2, `${who}: both products, the retired one too`);
    assert.equal(now[who].crewEvery, total, `${who}: every product`);
    const base = new Map(JSON.parse(before[who].products).map((row) => [row.id, row]));
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), COLUMNS.slice().sort(), `${who}: exactly the 28 columns`);
      for (const c of COLUMNS) assert.deepEqual(row[c], base.get(row.id)[c], `${who}: ${c} is the value read before`);
    }
    assert.equal(now[who].loader, before[who].loader, `${who}: loader worksheet payload unchanged`);
  }
  for (const who of Object.keys(EX)) { assert.equal(now[who].crew, '[]', `${who} (inactive) reads nothing`); assert.equal(now[who].crewEvery, '0'); }
  for (const column of ['tier1_price', 'tier2_price', 'tier3_price', 'tier1_price_per_acre', 'msrp_cents', 'notes', 'vendor']) {
    assert.match(probe(A, `SELECT count(${column}) FROM public.products_crew`), /does not exist/, `${column} is not in the view`);
  }
  assert.match(anon('products_crew').stderr, /permission denied/);
  for (const uid of [A, K, USERS.admin]) {
    assert.match(attempt(uid, `SET LOCAL ROLE authenticated; UPDATE public.products_crew SET product_name = 'x'; RESET ROLE;`), /permission denied/);
    assert.match(attempt(uid, `SET LOCAL ROLE authenticated; DELETE FROM public.products_crew WHERE id = '${PRODUCT}'; RESET ROLE;`), /permission denied/);
  }
}

let code = 0;
try {
  buildContainer({ stopBefore: `${VIEW}.sql` });
  seedFixtures();
  const rules0 = policies(), body0 = loaderBody(), before = snapshot();
  for (const who of [...Object.keys(STAFF), ...Object.keys(FIELD)]) assert.match(before[who].products, /"tier1_price": ?12\.34/, `${who} reads the price today`);
  for (const who of [...Object.keys(STAFF), ...Object.keys(FIELD)]) assert.match(before[who].history, /^[1-9]\d*\|[1-9]\d*$/, `${who} reads both histories today`);
  for (const who of Object.keys(EX)) assert.equal(before[who].products, '[]');
  for (const who of ['applicator', 'dispatched', 'driver']) assert.match(before[who].loader, /\[CPC\] Current product/, `${who}: the worksheet names the product`);
  console.log('BEFORE: every active user reads both products with their prices; inactive users read none');

  assert.match(run(viewSql, []).stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
  assert.match(run(`BEGIN;\nCREATE POLICY probe_extra ON public.products FOR SELECT TO authenticated USING (false);\n${viewSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: products_select is not the rule/);
  assert.match(run(`BEGIN;\nALTER TABLE public.products DISABLE ROW LEVEL SECURITY;\n${viewSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: products must have row level security on/);
  assert.match(run(`BEGIN;\n${viewSql.replace('DO $postflight$', 'GRANT SELECT ON public.products_crew TO anon;\nDO $postflight$')}\nROLLBACK;`, []).stderr, /POSTFLIGHT_FAIL: products_crew grants are wrong/);
  assert.match(applied(viewSql, 'step 1').stderr, /POSTFLIGHT_OK/);
  assert.match(run(viewSql).stderr, /PREFLIGHT_FAIL: products_crew already exists/);
  const step1 = snapshot();
  checkView(step1, before);
  for (const who of Object.keys(ACTORS)) { assert.equal(step1[who].products, before[who].products, `${who}: products unchanged by step 1`); assert.equal(step1[who].history, before[who].history); }
  assert.equal(policies(), rules0);
  console.log('STEP 1: products_crew gives every active user every product, 28 columns, same values, no price; read-only; anon refused; products unchanged; worksheets identical');

  if (hasRule) {
    assert.match(run(ruleSql, []).stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
    assert.match(run(`BEGIN;\nCREATE POLICY probe_extra ON public.products FOR SELECT TO authenticated USING (false);\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: the read rule on products is not/);
    assert.match(run(`BEGIN;\nALTER VIEW public.products_crew SET (security_invoker = true);\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: products_crew must exist/);
    assert.match(run(`BEGIN;\nGRANT UPDATE ON public.products_crew TO authenticated;\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: products_crew must exist/);
    // The same column names, one carrying a price.
    const priced = viewSql.match(/CREATE VIEW public\.products_crew[\s\S]*?;/)[0].replace('CREATE VIEW', 'CREATE OR REPLACE VIEW').replace('p.max_label_rate,', 'p.tier1_price::numeric AS max_label_rate,');
    assert.match(run(`BEGIN;\n${priced}\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: products_crew no longer has/);
    assert.match(run(`BEGIN;\nALTER VIEW public.products_crew RENAME COLUMN sku TO tier1_price;\n${ruleSql}\nROLLBACK;`, []).stderr, /PREFLIGHT_FAIL: products_crew no longer has/);
    assert.match(applied(ruleSql, 'step 2').stderr, /POSTFLIGHT_OK/);
    assert.match(run(ruleSql).stderr, /PREFLIGHT_FAIL: the read rule on products is not/);
    const step2 = snapshot();
    checkView(step2, before);
    for (const who of Object.keys(STAFF)) { assert.equal(step2[who].products, before[who].products, `${who}: products unchanged`); assert.equal(step2[who].every, before[who].every); assert.equal(step2[who].history, before[who].history); }
    for (const who of [...Object.keys(FIELD), ...Object.keys(EX)]) { assert.equal(step2[who].products, '[]', `${who}: no products rows`); assert.equal(step2[who].every, '0'); assert.equal(step2[who].history, '0|0', `${who}: no history rows`); }
    console.log('STEP 2: driver, applicators and commission recipient read 0 products and history rows, and the same names through the view; admin, Office and rep unchanged; inactive users read nothing');
    assert.match(applied(smoke('products-office-read-reverse.sql'), 'step 2 reverse').stderr, /REVERSE_OK/);
    assert.equal(policies(), rules0, 'the exact rule is back');
    assert.deepEqual(snapshot(), step1);
    console.log('STEP 2 UNDONE: back to step 1 exactly');
  }
  applied(smoke('crew-product-view-reverse.sql'), 'step 1 reverse');
  assert.equal(loaderBody(), body0, 'the exact function and grants are back');
  assert.equal(policies(), rules0);
  const undone = snapshot();
  for (const who of Object.keys(ACTORS)) for (const key of ['products', 'every', 'history', 'crew', 'loader']) assert.equal(undone[who][key], before[who][key], `${who}: ${key} back to before`);
  console.log('STEP 1 UNDONE: back to before exactly');
  console.log(hasRule ? 'CREW_PRODUCT_COLUMNS_PROOF_PASS' : 'CREW_PRODUCT_VIEW_PROOF_PASS (step 2 file not present)');
} catch (e) { console.error(e.message); code = 1; } finally { removeContainer(); }
process.exit(code);
