#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270507230000_job_cost_skips_supplied_zero (a $0 saved while the customer supplied a chemical is not
 * its cost once CRX supplies it). Contract: docs/plans/2027-01-01-supplied-chemical-blank-cost-CONTRACT.md.
 *
 *   node scripts/smoke/prove-job-cost-skips-supplied-zero-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container, saves invented jobs through
 * save_job as an admin and a sales rep before and after the apply, compares the costing of batch and ordinary lines across both bodies,
 * tries everything the migration and its undo must refuse, undoes it and applies it again. Invented data only.
 * UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 runs it in a container already built that far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-supplied-zero-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270507230000_job_cost_skips_supplied_zero';
const PRIVATE = 'public._resolve_job_save_costs(uuid,jsonb,boolean)';
const { admin: ADMIN, rep: REP } = USERS;
const TAG = randomUUID().slice(0, 8);
const say = (text) => console.log(text);
/** Fixtures, written past the triggers. */
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/JOB_COST_SUPPLIED_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'undone' : tail(r); };
const undo = () => runFile('job-cost-skips-supplied-zero-reverse.sql');
const smoke = () => runFile('smoke-job-cost-skips-supplied-zero.sql');
/** Body, mode, settings, owner, grants, arguments and answer of the costing function and of every save writer. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proisstrict, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname IN ('_resolve_job_save_costs', 'save_job', '_save_job_cost_step2_impl', '_save_job_cost_step2_batch_impl');`);
const ledger = () => scalar("SELECT md5(string_agg(version || name, ',' ORDER BY version)) FROM supabase_migrations.schema_migrations;");
const data = () => ['jobs', 'job_fields', 'job_chemicals', 'products', 'inventory', 'invoices'].map((t) => scalar(`SELECT md5(COALESCE(string_agg(md5(x::text), ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const json = (value) => `'${JSON.stringify(value)}'::jsonb`;

const [FARM, FIELD, COSTED, UNCOSTED, CHEAP] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
/** save_job as the screens call it. Returns the job's id. */
const save = (uid, job, lines) => JSON.parse(ok(attempt(uid, `${asUser(`r := to_jsonb(public.save_job(${job ? `'${job}'::uuid` : 'NULL'},
  jsonb_build_object('customer_id', '${FARM}', 'job_date', CURRENT_DATE), ${json([{ field_id: FIELD, acres_to_treat: 10, sort_order: 0 }])}, ${json(lines)}, '${uid}'));`)} v := r::text;`, { commit: true }))).job_id;
const line = (product, more = {}) => ({ product_id: product, quantity: 10, unit: 'Gal', rate_per_acre: 1, rate_unit: 'Gal', price_per_unit_cents: 1200, customer_supplied: false, sort_order: 0, driver: 'rate', ...more });
const stored = (job) => scalar(`SELECT c.cost_per_unit_cents || ' a gallon, ' || j.total_cost_cents || ' for the job' FROM public.job_chemicals c JOIN public.jobs j ON j.id = c.job_id WHERE c.job_id = '${job}';`);
const lineId = (job) => scalar(`SELECT id FROM public.job_chemicals WHERE job_id = '${job}';`);
/** An admin's saved line, with the cost they typed on it; `cost` null is a blank box. */
const saved = (product, supplied, cost) => save(ADMIN, null, [line(product, { customer_supplied: supplied, cost_per_unit_cents: cost ?? 0, ...(cost === null ? {} : { cost_manually_entered: true }) })]);

/** [what happens, the saved line, who saves it next, what that save sends, cost a gallon before, after]. */
const CASES = [
  ['a rep marks a blank-cost line as supplied by CRX', [COSTED, true, null], REP, {}, 0, 900],
  ['the same from an old tab that sends no line id', [COSTED, true, null], REP, { id: undefined }, 0, 900],
  ['the same where an admin had typed $0', [COSTED, true, 0], REP, {}, 0, 900],
  ['an admin asks for the catalog cost on it', [COSTED, true, null], ADMIN, { cost_per_unit_cents: 0, cost_from_catalog: true }, 0, 900],
  ['an admin types the cost', [COSTED, true, null], ADMIN, { cost_per_unit_cents: 700, cost_manually_entered: true }, 700, 700],
  ['an admin types $0', [COSTED, true, null], ADMIN, { cost_per_unit_cents: 0, cost_manually_entered: true }, 0, 0],
  ['a rep saves it still customer supplied', [COSTED, true, null], REP, { customer_supplied: true }, 0, 0],
  ['a rep marks a line that kept a real cost', [COSTED, true, 650], REP, {}, 650, 650],
  ['a rep saves a line CRX already supplied at $0', [COSTED, false, 0], REP, {}, 0, 0],
  ['a rep saves a line CRX supplied at an agreed cost', [COSTED, false, 650], REP, {}, 650, 650],
  ['a rep marks a blank-cost line with no catalog cost', [UNCOSTED, true, null], REP, {}, 0, 0],
];
/** A $0.50 a gallon product in ounces: 0 cents an ounce, and a real $5.00 for 1,280 of them. */
const OUNCES = { quantity: 1280, unit: 'fl oz', rate_per_acre: 128, rate_unit: 'fl oz', price_per_unit_cents: 10 };
const smallUnit = (uid) => {
  const job = save(ADMIN, null, [line(CHEAP, { ...OUNCES, customer_supplied: true, cost_from_catalog: true })]);
  save(uid, job, [line(CHEAP, { ...OUNCES, id: lineId(job), cost_per_unit_cents: 0 })]);
  return stored(job);
};
/** A rep marks a blank-cost line in pounds, with no conversion to gallons, as supplied by CRX. */
const oddUnit = (product) => {
  const odd = { unit: 'lb', rate_unit: 'lb' };
  const job = save(ADMIN, null, [line(product, { ...odd, customer_supplied: true, cost_per_unit_cents: 0 })]);
  try { save(REP, job, [line(product, { ...odd, id: lineId(job) })]); } catch (e) { return /CHEM_[A-Z_]+/.exec(e.message)?.[0] ?? e.message; }
  return stored(job);
};
const play = (at) => CASES.map(([name, was, uid, sends, ...costs]) => {
  const job = saved(...was);
  save(uid, job, [JSON.parse(JSON.stringify(line(was[0], { id: lineId(job), ...sends })))]);
  assert.equal(stored(job), `${costs[at]} a gallon, ${costs[at] * 10} for the job`, name);
  return `${name} ${costs[at]}`;
}).join('; ');

/** The costing of each line the writers can send, ordinary and batch, on one job holding a line of every kind. */
function grid(job, batch, uid) {
  const ids = scalar(`SELECT string_agg(id::text, ',' ORDER BY sort_order) FROM public.job_chemicals WHERE job_id = '${job}';`).split(',');
  const lines = [...ids, null].flatMap((id) => [true, false].flatMap((supplied) => [{}, { cost_from_catalog: true }, { cost_manually_entered: true }].map((intent) =>
    line(COSTED, { ...(id ? { id, sort_order: ids.indexOf(id) } : { sort_order: 9 }), customer_supplied: supplied, cost_per_unit_cents: 333, ...intent }))));
  return lines.map((one) => {
    const answer = attempt(uid, `v := public._resolve_job_save_costs('${job}', ${json([one])}, ${batch})::text;`);
    const cost = answer.startsWith('ok|') ? JSON.parse(answer.slice(3))[0].cost_per_unit_cents : answer;
    return { key: `${ids.indexOf(one.id)} ${one.customer_supplied} ${one.cost_from_catalog ? 'catalog' : one.cost_manually_entered ? 'typed' : 'plain'}`, cost };
  });
}

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  const [wasFunctions, wasLedger] = [functions(), ledger()];
  seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${FARM}', 'Invented farm ${TAG}', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${FIELD}', '${FARM}', 'Invented field', 10, true);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${COSTED}', 'Invented costed ${TAG}', 'liquid', 'Gal', 'Gal', 'Gal', 9, 12, 12, 12, 1, true), ('${UNCOSTED}', 'Invented uncosted ${TAG}', 'liquid', 'Gal', 'Gal', 'Gal', NULL, 12, 12, 12, 1, true),
        ('${CHEAP}', 'Invented cheap ${TAG}', 'liquid', 'Gal', 'Gal', 'Gal', 0.5, 12, 12, 12, 1, true);`);

  // ── Before ──────────────────────────────────────────────────────────────────────────────────────────────────────
  assert.match(smoke(), /SMOKE_FAIL/);
  say(`[before] cents a gallon: ${play(0)}`);
  const KEPT = '0 a gallon, 500 for the job', NOTHING = '0 a gallon, 0 for the job';
  assert.deepEqual([smallUnit(ADMIN), smallUnit(REP), oddUnit(COSTED), oddUnit(UNCOSTED)], [KEPT, KEPT, NOTHING, NOTHING]);
  // Four saved lines of one product: the customer's at $0 and at $6.50, and ours at $0 and at $6.50.
  const mixed = saved(COSTED, true, null);
  seedSql(`DELETE FROM public.job_chemicals WHERE job_id = '${mixed}';
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, customer_supplied, sort_order)
      VALUES ('${mixed}', '${COSTED}', 10, 'Gal', 1, 'Gal', 1200, 0, true, 0), ('${mixed}', '${COSTED}', 10, 'Gal', 1, 'Gal', 1200, 650, true, 1),
             ('${mixed}', '${COSTED}', 10, 'Gal', 1, 'Gal', 1200, 0, false, 2), ('${mixed}', '${COSTED}', 10, 'Gal', 1, 'Gal', 1200, 650, false, 3);`);
  const grids = () => Object.fromEntries([[true, ADMIN], [true, REP], [false, ADMIN], [false, REP]].map(([batch, uid]) => [`${batch ? 'batch' : 'ordinary'} ${uid === ADMIN ? 'admin' : 'rep'}`, grid(mixed, batch, uid)]));
  const gridsBefore = grids();

  // ── What the apply refuses ──────────────────────────────────────────────────────────────────────────────────────
  const hexOf = () => scalar(`SELECT encode(convert_to(pg_get_functiondef('${PRIVATE}'::regprocedure), 'UTF8'), 'hex');`);
  const reset = (hex) => psql(`DO $x$ BEGIN EXECUTE convert_from(decode('${hex}', 'hex'), 'UTF8'); END $x$;`);
  const changes = (hex) => [
    ['body', `DO $x$ BEGIN EXECUTE replace(convert_from(decode('${hex}', 'hex'), 'UTF8'), 'RETURN v_out;', 'RETURN v_out; -- changed'); END $x$;`, () => reset(hex)],
    ['mode', `ALTER FUNCTION ${PRIVATE} SECURITY DEFINER;`, () => psql(`ALTER FUNCTION ${PRIVATE} SECURITY INVOKER;`)],
    ['volatility', `ALTER FUNCTION ${PRIVATE} STABLE;`, () => psql(`ALTER FUNCTION ${PRIVATE} VOLATILE;`)],
    ['answer to empty input', `ALTER FUNCTION ${PRIVATE} STRICT;`, () => psql(`ALTER FUNCTION ${PRIVATE} CALLED ON NULL INPUT;`)],
    ['setting', `ALTER FUNCTION ${PRIVATE} SET search_path = public;`, () => psql(`ALTER FUNCTION ${PRIVATE} SET search_path = public, pg_temp;`)],
    ['grants', `GRANT EXECUTE ON FUNCTION ${PRIVATE} TO authenticated;`, () => psql(`REVOKE ALL ON FUNCTION ${PRIVATE} FROM authenticated;`)],
    ['owner', `ALTER FUNCTION ${PRIVATE} OWNER TO supabase_admin;`, () => psql(`ALTER FUNCTION ${PRIVATE} OWNER TO postgres;`, { user: 'supabase_admin' })],
  ];
  /** Each change makes `run` refuse, and nothing else moves. */
  const refusesEach = (hex, run) => {
    const was = functions(), ledgerWas = ledger();
    for (const [name, change, back] of changes(hex)) {
      psql(change, { user: name === 'owner' ? 'supabase_admin' : 'postgres' });
      const now = functions();
      assert.notEqual(now, was, name);
      assert.match(run(), /the costing function is not the body, setting or grants/, name);
      assert.equal(functions(), now, name);
      back();
      assert.equal(functions(), was, name);
    }
    assert.equal(ledger(), ledgerWas);
    return changes(hex).map(([name]) => name).join(', ');
  };
  refusesEach(hexOf(), apply);
  assert.match(undo(), /is not in the ledger/);

  // ── After ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const rows = data();
  assert.equal(apply(), 'applied');
  assert.equal(data(), rows);
  assert.match(apply(), /the costing function is not the body/);
  say(`[after] cents a gallon: ${play(1)}; no row changed by the apply; a second apply is refused`);
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  assert.deepEqual([smallUnit(ADMIN), smallUnit(REP), oddUnit(COSTED), oddUnit(UNCOSTED)], [KEPT, KEPT, 'CHEM_COST_UNIT_UNCONVERTIBLE', NOTHING]);
  say('[small units] a $5.00 cost at 0 cents an ounce is kept by an admin and a rep; a unit with no conversion is refused only when the catalog has a cost');
  const gridsAfter = grids();
  const moved = Object.entries(gridsBefore).flatMap(([who, before]) => before.flatMap(({ key, cost }, i) => (gridsAfter[who][i].cost === cost ? [] : [`${who}: ${key}: ${cost} to ${gridsAfter[who][i].cost}`])));
  // Line 0 is the one supplied at $0. Only its save as supplied by CRX moves, and only when the save, not an admin, sets the cost.
  // A rep's old tab sends no line id (-1): it took line 0's $0 as the first match, and now takes the next matching line's $6.50.
  assert.deepEqual(moved.filter((m) => m.startsWith('batch')), []);
  assert.deepEqual(moved.filter((m) => !/^ordinary (admin: 0 false catalog: 0 to 900|rep: 0 false (plain|catalog|typed): 0 to 900|rep: -1 false (plain|catalog|typed): 0 to 650)$/.test(m)), []);
  assert.equal(moved.length, 7, moved.join('; '));
  say(`[every line] of ${Object.values(gridsBefore).flat().length} saves of batch and ordinary lines, ${moved.length} changed: ${moved.join('; ')}`);
  for (const role of ['anon', 'authenticated', 'service_role']) assert.match(attempt(ADMIN, `SET LOCAL ROLE ${role}; PERFORM public._resolve_job_save_costs(NULL, '[]'::jsonb, false);`), /^42501\|permission denied/);

  // ── The undo ────────────────────────────────────────────────────────────────────────────────────────────────────
  const settled = data();
  psql("INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('29990101000000', '29990101000000_later', ARRAY[]::text[]);");
  assert.match(undo(), /later migrations are applied: 29990101000000_later/);
  psql("DELETE FROM supabase_migrations.schema_migrations WHERE version = '29990101000000';");
  const refused = refusesEach(hexOf(), undo);
  assert.equal(undo(), 'undone');
  assert.equal(functions(), wasFunctions);
  assert.equal(ledger(), wasLedger);
  assert.equal(data(), settled);
  play(0);
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'applied');
  play(1);
  if (REUSE) assert.equal(undo(), 'undone');
  say(`[undo] refused after a later migration, and after a change of ${refused} (the apply refuses the same); otherwise every function is back byte for byte with owner, settings and grants, no row changed, the old answers are back, and it applies again`);
  say('\nJOB_COST_SUPPLIED_ZERO_PROOF_PASS');
} finally {
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
