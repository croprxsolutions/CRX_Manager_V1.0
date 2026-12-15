#!/usr/bin/env node
/** #2819: disposable real-schema proof, never a live connection.
 * Requires a CACHED harness image; refuses before build rather than pulling over the network.
 * QUOTE_SEASON_RED=1 runs the expected fixed assertions without applying the fix (must fail).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.UNDO_PATHS_CONTAINER ||= `crx-quote-season-${process.pid}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');
const candidate = path.join(ROOT, 'supabase/migrations/20270430140000_quote_season_on_save.sql');
const backfill = path.join(ROOT, 'supabase/migrations/20270430140100_quote_season_backfill.sql');
const reverse = path.join(ROOT, 'scripts/smoke/quote-season-on-save-reverse.sql');
const reverseData = path.join(ROOT, 'scripts/smoke/quote-season-backfill-reverse.sql');
const RED = process.env.QUOTE_SEASON_RED === '1';
const rep = USERS.rep;
const run = randomUUID().slice(0, 8);
const product = randomUUID();
const sections = [{ section_name: 'Program', sort_order: 0, items: [{ product_id: product, sort_order: 0,
  calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }];
const key = () => `season-${run}-${randomUUID()}`;
const lit = v => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const must = (r, label) => { assert.equal(r.status, 0, `${label}: ${r.stdout}\n${r.stderr}`); return r; };
function rpc(call, actor = rep) {
  const out = must(psql(`BEGIN; ${claims(actor)} SET LOCAL ROLE authenticated; SELECT ${call}; COMMIT;`,
    { allowFailure: true }), call);
  return JSON.parse(out.stdout.split(/\r?\n/).findLast(l => l.trim().startsWith('{')));
}
function apply(file) { return must(applyAsOneMessage(file, { allowFailure: true }), file); }
// The harness records each applied file under the first 14 characters of its name, so a re-run of the same
// script (to prove it is safe twice) goes through a uniquely named copy.
function applyAgain(file) {
  const tmp = path.join(tmpdir(), `${randomUUID().replaceAll('-', '').slice(0, 14)}_${path.basename(file)}`);
  writeFileSync(tmp, readFileSync(file));
  try { return apply(tmp); } finally { unlinkSync(tmp); }
}
function auto(file) {
  const tmp = path.join(tmpdir(), `quote-season-${randomUUID()}.sql`);
  writeFileSync(tmp, readFileSync(file));
  try {
    docker(['cp', tmp, `${NAME}:/tmp/season-auto.sql`]);
    const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v',
      'ON_ERROR_STOP=1', '-f', '/tmp/season-auto.sql'], { allowFailure: true });
    assert.notEqual(r.status, 0, 'autocommit must be refused');
    assert.match(`${r.stdout}\n${r.stderr}`, /apply this file as one transaction/);
  } finally { unlinkSync(tmp); }
}
function farm(tag) {
  const id = randomUUID();
  psql(`INSERT INTO public.customers(id, farm_name) VALUES ('${id}', '[season ${run}] ${tag}');`);
  return id;
}
const season = id => scalar(`SELECT season FROM public.quotes WHERE id = '${id}';`);
function save(customer, tag, id = null, extra = {}) {
  const payload = { quote_number: `Q-SEASON-${run}-${tag}`, customer_id: customer, tier: 1, status: 'draft',
    commission_split: { splits: [] }, is_planned: true, section_ids_v1: true, ...extra };
  if (id) payload.row_version_expected = Number(scalar(`SELECT row_version FROM public.quotes WHERE id = '${id}';`));
  return rpc(`public.save_quote(${id ? `'${id}'` : 'NULL'}, ${lit(payload)},
    ${lit(sections)}, '${rep}', '${key()}')`).quote_id;
}
function options(q, payer, expected) {
  const owner = farm('job-owner');
  const field = randomUUID(), job = randomUUID();
  // Unrelated scheduling setup only; the quote under test always comes from the real signed-in RPC.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.fields(id, customer_id, field_name, total_acres) VALUES ('${field}', '${owner}', 'Season field', 10);
    INSERT INTO public.jobs(id, job_number, customer_id, job_date, season, status)
      VALUES ('${job}', 'J-SEASON-${randomUUID()}', '${owner}', now()::date, ${expected}, 'scheduled');
    INSERT INTO public.job_fields(job_id, field_id, acres_to_treat) VALUES ('${job}', '${field}', 10);
    INSERT INTO public.job_field_shares(job_id, field_id, customer_id, split_pct, is_primary)
      VALUES ('${job}', '${field}', '${payer}', 100, false); COMMIT;`);
  return scalar(`SELECT count(*) FROM public._job_payer_program_options('${job}') WHERE quote_id = '${q}';`);
}
try {
  // inspect is local; buildContainer can only use this already-present image.
  must(docker(['image', 'inspect', 'public.ecr.aws/supabase/postgres:17.6.1.143'], { allowFailure: true }),
    'cached Docker image required (no network/pull allowed)');
  buildContainer({ stopBefore: path.basename(candidate) });
  seedUsers();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products(id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[season ${run}] Product', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing; COMMIT;`);
  const expected = scalar("SELECT public.compute_season((now() AT TIME ZONE 'America/Chicago')::date);");
  assert.equal(scalar("SELECT public.compute_season(DATE '2026-09-30') || '/' || public.compute_season(DATE '2026-10-01') || '/' || public.compute_season(DATE '2026-12-15');"), '2026/2027/2027');
  const payer = farm('payer');
  const before = save(payer, 'before');
  assert.equal(season(before), '', 'BEFORE: app-made quote has NULL season');
  assert.equal(options(before, payer, expected), '0', 'BEFORE: app-made program is missing');
  console.log('BEFORE: NULL season; real paying-program reader omits app-created program');
  if (!RED) { auto(candidate); apply(candidate); }
  const q = save(payer, 'after');
  assert.equal(season(q), expected, 'new quote has the Chicago creation season');
  assert.equal(options(q, payer, expected), '1', 'real downstream reader offers the app-made program');
  // A season a rollover already set must survive re-save, even with a forged payload season.
  psql(`SET session_replication_role = replica; UPDATE public.quotes SET season = ${Number(expected) + 2} WHERE id = '${q}';`);
  save(payer, 'after', q, { season: 1900 });
  assert.equal(season(q), String(Number(expected) + 2), 're-save keeps stored season');
  const copy = rpc(`public.duplicate_quote('${q}', '${rep}', '${key()}')`).quote_id;
  assert.equal(season(copy), expected, 'duplicate gets creation season, not source season');
  const tmpl = randomUUID();
  psql(`INSERT INTO public.quote_templates(id, template_name, sections) VALUES ('${tmpl}', 'Season ${run}', ${lit(sections)});`);
  const from = rpc(`public.create_quote_from_template('${tmpl}', '${payer}', '${rep}', '${key()}')`).quote_id;
  assert.equal(season(from), expected, 'template copy gets creation season');
  // Historical boundary timestamps: Chicago Sep 30 vs Oct 1, regardless of UTC day.
  const a = randomUUID(), b = randomUUID(), kept = randomUUID();
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.quotes(id, quote_number, customer_id, created_by, created_at, season) VALUES
      ('${a}', 'QS-${run}-a', '${payer}', '${rep}', '2026-10-01 04:59:59+00', NULL),
      ('${b}', 'QS-${run}-b', '${payer}', '${rep}', '2026-10-01 05:00:00+00', NULL),
      ('${kept}', 'QS-${run}-kept', '${payer}', '${rep}', '2026-12-15 12:00:00+00', 2030); COMMIT;`);
  auto(backfill); apply(backfill);
  assert.equal(season(a), '2026'); assert.equal(season(b), '2027'); assert.equal(season(kept), '2030');
  assert.equal(scalar('SELECT count(*) FROM public.quotes WHERE season IS NULL;'), '0');
  assert.equal(options(before, payer, expected), '1', 'backfilled app program is now offered');
  // A changed season refuses the reverse atomically.
  psql(`SET session_replication_role = replica; UPDATE public.quotes SET season = 2040 WHERE id = '${a}';`);
  const drift = applyAsOneMessage(reverseData, { allowFailure: true });
  assert.notEqual(drift.status, 0); assert.match(`${drift.stdout}\n${drift.stderr}`, /captured season changed/);
  assert.equal(season(b), '2027');
  psql(`SET session_replication_role = replica; UPDATE public.quotes SET season = 2026 WHERE id = '${a}';`);
  auto(reverseData); apply(reverseData); applyAgain(reverseData);
  assert.equal(season(a), ''); assert.equal(season(b), ''); assert.equal(season(kept), '2030');
  assert.equal(season(copy), expected, 'uncaptured quote untouched by reverse');
  auto(reverse); apply(reverse);
  assert.equal(season(save(payer, 'rollback')), '', 'function reverse restores faulty behavior');
  applyAgain(candidate);
  assert.equal(season(save(payer, 'reapply')), expected, 'function fix reapplies');
  console.log('QUOTE_SEASON_REAL_SCHEMA_PROOF_PASS');
} finally { removeContainer(); }
