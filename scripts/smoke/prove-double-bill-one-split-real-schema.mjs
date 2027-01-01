#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270505200000_double_bill_counts_a_split_once ("Possible Double-Bill" counts one split once).
 * Contract: docs/plans/2027-01-01-double-bill-one-split-CONTRACT.md.
 *
 *   node scripts/smoke/prove-double-bill-one-split-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container, bills invented jobs with
 * the app's own functions, runs the check before the apply (the false flags show) and after it, times it over a big season, tries
 * everything the migration and its undo must refuse, undoes it and applies it again. Invented data only.
 * UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 runs it in a container already built that far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-double-bill-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270505200000_double_bill_counts_a_split_once';
const PRIVATE = 'public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)';
const { admin: ADMIN, applicator: APP, rep: REP, driver: DRIVER } = USERS;

const TAG = randomUUID().slice(0, 8);
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const say = (text) => console.log(text);
/** Fixtures, written past the triggers. */
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/DOUBLE_BILL_SPLIT_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'undone' : tail(r); };
const undo = () => runFile('double-bill-counts-a-split-once-reverse.sql');
const smoke = () => runFile('smoke-double-bill-counts-a-split-once.sql');
/** Body, mode, settings, owner, grants, arguments with defaults and answer of the check and of the function every screen calls. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proisstrict, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_refresh_watchdog_flags_impl_20270503', 'refresh_watchdog_flags');`);
const ledger = () => scalar('SELECT md5(string_agg(version || name, \',\' ORDER BY version)) FROM supabase_migrations.schema_migrations;');
/** Every row of what the check reads and writes, and of the money beside it. */
const TABLES = ['jobs', 'job_fields', 'job_chemicals', 'application_records', 'application_record_fields', 'invoices', 'invoice_items', 'invoice_shares', 'field_job_billings', 'inventory', 'watchdog_flags'];
const data = () => TABLES.map((t) => scalar(`SELECT md5(COALESCE(string_agg(md5(x::text), ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const call = (uid, expression) => ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit: true }));
const refusal = (uid, statement) => attempt(uid, asUser(statement));

let PRODUCT;
const farm = (name) => { const id = randomUUID(); seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', '${name}', 1, true);`); return id; };
function field(owner, name, split = [[owner, 100]]) {
  const id = randomUUID();
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${id}', '${owner}', '${name}', 80, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ${split.map(([c, pct], i) => `('${id}', '${c}', ${pct}, ${i === 0})`).join(', ')};`);
  return id;
}
let made = 0;
/** An ordinary spray job, finished with these acres on each field. */
function sprayedJob(customer, acres) {
  made += 1;
  const id = randomUUID(), list = Object.entries(acres);
  seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path)
      VALUES ('${id}', 'DBS-${TAG}-${made}', '${customer}', ${TODAY}, 'in_progress', '${ADMIN}', ${list.reduce((s, [, a]) => s + a, 0)}, 'at_completion');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${list.map(([f, a], i) => `('${id}', '${f}', ${a}, ${i})`).join(', ')};
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES ('${id}', '${PRODUCT}', 20, 'Gal', 1500, 500, 0, false);`);
  const filed = JSON.stringify(list.map(([field_id, a]) => ({ field_id, acres_applied: String(a) })));
  call(ADMIN, `public.complete_job('${id}', jsonb_build_object('sprayed_on', ${TODAY}, 'field_acres', '${filed}'::jsonb), '${ADMIN}', 'dbs-c-${id}')`);
  return id;
}
/** A Split Billing save as the page sends it: a chemical, a price per acre and a fixed fee, with odd cents. */
function split(job, acres) {
  const fields = JSON.stringify(Object.entries(acres).map(([field_id, applied_acres]) => ({ field_id, applied_acres })));
  const lines = JSON.stringify([
    { line_kind: 'chemical', product_id: PRODUCT, description: 'Invented chemical', source_quantity: 7, rate_unit: 'gal', manual_override: true, source_unit_price_cents: 1501 },
    { line_kind: 'flat_fee', description: 'Invented fee', source_flat_cents: 7141 }]);
  return JSON.parse(call(ADMIN, `public.save_field_app_split_invoice(NULL, '${job}', jsonb_build_object('invoice_date', ${TODAY}), '${fields}'::jsonb, '${lines}'::jsonb, '${ADMIN}', NULL, 'dbs-s-${randomUUID()}')`));
}
const post = (group) => call(ADMIN, `public.post_invoice_group('${group}', '${ADMIN}', '${scalar(`SELECT jsonb_object_agg(id::text, public._invoice_post_version(id)) FROM public.invoices WHERE invoice_group_id = '${group}' AND deleted_at IS NULL;`)}'::jsonb, 'dbs-p-${group}')`);

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  const [wasFunctions, wasLedger] = [functions(), ledger()];
  PRODUCT = randomUUID();
  seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PRODUCT}', 'Invented product ${TAG}', 'liquid', 'Gal', 'Gal', 'Gal', 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);

  // ── The jobs ────────────────────────────────────────────────────────────────────────────────────────────────────
  const [MILLER, OLSON] = ['Miller Farm', 'Olson Farm'].map(farm);
  const SOUTH = field(MILLER, 'South Forty'), NORTH = field(OLSON, 'North Eighty', [[MILLER, 60], [OLSON, 40]]);
  const ACRES = { [SOUTH]: 38.5, [NORTH]: 20.5 };
  const newJob = () => sprayedJob(MILLER, ACRES);
  const copied = scalar("SELECT string_agg(quote_ident(attname), ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.invoices'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';");
  /** An invoice as another writer would have left it, on this job. */
  const extra = (from, job, group = null) => seedSql(`INSERT INTO public.invoices (${copied}) SELECT ${copied} FROM (SELECT (jsonb_populate_record(i, jsonb_build_object('id', gen_random_uuid(), 'invoice_number', 'DBS-' || gen_random_uuid(),
      'job_id', '${job}', 'field_app_billing_set_id', NULL, 'invoice_group_id', ${group ? `'${group}'` : 'NULL::text'}))).* FROM public.invoices i WHERE i.job_id = '${from}' ORDER BY i.id LIMIT 1) one;`);
  const draft = newJob(); split(draft, ACRES);
  const posted = newJob(); post(split(posted, ACRES).invoice_group_id);
  const transferred = newJob(); call(ADMIN, `public.transfer_job_to_invoice('${transferred}', '${ADMIN}', 'dbs-t-${transferred}')`);
  const beside = newJob(); split(beside, ACRES); extra(draft, beside);
  const twoSets = newJob(); split(twoSets, ACRES); const second = randomUUID(); extra(draft, twoSets, second); extra(draft, twoSets, second);
  const loose = newJob(); extra(draft, loose); extra(draft, loose);
  // One tank-stock billing of two invoices: counted once since 20270505140000.
  const tank = newJob(), tankGroup = randomUUID(); extra(draft, tank, tankGroup); extra(draft, tank, tankGroup);
  seedSql(`INSERT INTO public.field_job_billings (job_id, invoice_group_id, invoice_ids, first_spray_day, total_cents, basis, billed_by, idempotency_key, request_fingerprint)
    SELECT '${tank}', '${tankGroup}', array_agg(id), ${TODAY}, 100, '{}', '${ADMIN}', 'dbs-b-${tank}', 'x' FROM public.invoices WHERE job_id = '${tank}';`);
  // A split whose false flag somebody dismissed: a dismissed flag is never touched.
  const dismissed = newJob(); split(dismissed, ACRES);
  const looked = { 'a draft split': draft, 'a posted split': posted, 'a split transfer': transferred, 'a split and an invoice of its own': beside, 'two splits': twoSets, 'two loose invoices': loose, 'one tank billing': tank };
  for (const [name, job] of Object.entries(looked)) {
    const groups = scalar(`SELECT count(*) || ' invoices, ' || count(DISTINCT invoice_group_id) || ' groups' FROM public.invoices WHERE job_id = '${job}' AND deleted_at IS NULL AND status NOT IN ('voided', 'cancelled');`);
    assert.equal(groups, { 'a split and an invoice of its own': '3 invoices, 1 groups', 'two splits': '4 invoices, 2 groups', 'two loose invoices': '2 invoices, 0 groups' }[name] ?? '2 invoices, 1 groups', name);
  }
  // One warning of each other kind, to be kept: acres, a rate over the label, and a field entered a day after a 48 hour product.
  {
    const [hot, spot, first, next] = [randomUUID(), field(MILLER, 'Watched'), randomUUID(), randomUUID()];
    seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, rei_hours, max_label_rate, max_label_rate_unit, is_active) VALUES ('${hot}', 'Invented hot product ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 48, 1, 'gal', true);
      INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, applied_acres) VALUES ('${first}', 'DBS-${TAG}-w1', '${MILLER}', ${TODAY} - 11, 'completed', '${ADMIN}', 80), ('${next}', 'DBS-${TAG}-w2', '${MILLER}', ${TODAY} - 10, 'completed', '${ADMIN}', 40);
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${first}', '${spot}', 80), ('${next}', '${spot}', 80);
      INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit) VALUES ('${first}', '${hot}', 1, 'Gal', 2, 'gal');`);
  }

  // ── Before ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const sweep = (uid = ADMIN, job = null) => call(uid, `public.refresh_watchdog_flags(p_job_id => ${job ? `'${job}'::uuid` : 'NULL'})`);
  const flagsOf = (job) => scalar(`SELECT count(*) FROM public.watchdog_flags w JOIN public.invoices i ON i.id = w.invoice_id WHERE w.flag_type = 'double_bill' AND i.job_id = '${job}';`);
  const flags = () => Object.entries(looked).map(([name, job]) => `${name} ${flagsOf(job)}`).join(', ');
  /** Every flag of another kind, and this one on the jobs that must keep it, in their own words. */
  const others = () => scalar(`SELECT count(*) || ' ' || md5(COALESCE(string_agg(concat_ws('|', w.natural_key, w.severity, w.message, w.detail::text), ',' ORDER BY w.natural_key), '')) FROM public.watchdog_flags w
    WHERE w.flag_type <> 'double_bill' OR w.invoice_id IN (SELECT id FROM public.invoices WHERE job_id IN ('${beside}', '${twoSets}', '${loose}', '${dismissed}'));`);
  const kinds = () => scalar("SELECT string_agg(flag_type || ' ' || n, ', ' ORDER BY flag_type) FROM (SELECT flag_type, count(*) AS n FROM public.watchdog_flags WHERE flag_type <> 'double_bill' GROUP BY 1) k;");
  assert.match(smoke(), /SMOKE_FAIL/);
  sweep();
  seedSql(`INSERT INTO public.watchdog_flag_dismissals (flag_id, dismissed_by, resolution) SELECT w.id, '${ADMIN}', 'looks_fine' FROM public.watchdog_flags w WHERE w.flag_type = 'double_bill' AND w.job_id = '${dismissed}';`);
  sweep();
  const FLAGGED = 'a draft split 2, a posted split 2, a split transfer 2, a split and an invoice of its own 3, two splits 4, two loose invoices 2, one tank billing 0';
  const CLEARED = FLAGGED.replace('a draft split 2, a posted split 2, a split transfer 2', 'a draft split 0, a posted split 0, a split transfer 0');
  assert.equal(flags(), FLAGGED);
  assert.equal(flagsOf(dismissed), '2');
  const otherKinds = kinds();
  for (const kind of ['acre_divergence', 'rei_not_cleared']) assert.match(otherKinds, new RegExp(kind));
  assert.equal(otherKinds.split(', ').length, 3, otherKinds);
  const othersBefore = others();
  say(`[before] flagged invoices: ${FLAGGED}; other warnings on file: ${otherKinds}`);

  // A big season on file, beside the jobs above: 6,000 billed jobs, every second one split between two farms.
  seedSql(`CREATE TEMP TABLE big AS SELECT gen_random_uuid() AS job, gen_random_uuid() AS grp, n FROM generate_series(1, 6000) n;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by) SELECT job, 'DBB-${TAG}-' || n, '${OLSON}'::uuid, date '2026-03-01' + n % 200, 'invoiced', '${ADMIN}'::uuid FROM big;
    INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, posted_at, invoice_date, job_id, invoice_group_id, created_by)
      SELECT 'DBB-${TAG}-' || n || '-' || k, CASE k WHEN 1 THEN '${MILLER}'::uuid ELSE '${OLSON}'::uuid END, 'field_application', 'posted', now(), date '2026-03-01' + n % 200, job, CASE WHEN n % 2 = 0 THEN grp END, '${ADMIN}'::uuid
        FROM big CROSS JOIN generate_series(1, 2) k WHERE k = 1 OR n % 2 = 0;`);
  psql('ANALYZE;');
  /** The fastest of three checks of all jobs, in seconds. */
  const timed = () => Math.min(...[1, 2, 3].map(() => { const start = Date.now(); sweep(); return (Date.now() - start) / 1000; }));
  const bigFlags = () => scalar(`SELECT count(*) FROM public.watchdog_flags w JOIN public.jobs j ON j.id = w.job_id WHERE j.job_number LIKE 'DBB-${TAG}-%';`);
  const slow = timed();
  assert.equal(bigFlags(), '6000');
  // One job at a time, as the job page asks: no slower than the whole.
  const oneJob = () => { const start = Date.now(); sweep(REP, draft); return (Date.now() - start) / 1000; };
  const oneBefore = oneJob();
  sweep();

  // ── What the apply refuses ──────────────────────────────────────────────────────────────────────────────────────
  const definition = scalar(`SELECT encode(convert_to(pg_get_functiondef('${PRIVATE}'::regprocedure), 'UTF8'), 'hex');`);
  const reset = (hex) => psql(`DO $x$ BEGIN EXECUTE convert_from(decode('${hex}', 'hex'), 'UTF8'); END $x$;`);
  /** [what changed, the change, putting it back]. */
  const changes = (hex) => [
    ['body', `DO $x$ BEGIN EXECUTE replace(convert_from(decode('${hex}', 'hex'), 'UTF8'), 'v_actor := auth.uid();', 'v_actor := auth.uid(); -- changed'); END $x$;`, () => reset(hex)],
    ['mode', `ALTER FUNCTION ${PRIVATE} SECURITY INVOKER;`, () => psql(`ALTER FUNCTION ${PRIVATE} SECURITY DEFINER;`)],
    ['volatility', `ALTER FUNCTION ${PRIVATE} STABLE;`, () => psql(`ALTER FUNCTION ${PRIVATE} VOLATILE;`)],
    ['answer to empty input', `ALTER FUNCTION ${PRIVATE} STRICT;`, () => psql(`ALTER FUNCTION ${PRIVATE} CALLED ON NULL INPUT;`)],
    ['setting', `ALTER FUNCTION ${PRIVATE} SET search_path = public;`, () => psql(`ALTER FUNCTION ${PRIVATE} SET search_path = public, pg_temp;`)],
    ['grants', `GRANT EXECUTE ON FUNCTION ${PRIVATE} TO authenticated;`, () => psql(`REVOKE ALL ON FUNCTION ${PRIVATE} FROM authenticated;`)],
    ['owner', `ALTER FUNCTION ${PRIVATE} OWNER TO supabase_admin;`, () => psql(`ALTER FUNCTION ${PRIVATE} OWNER TO postgres;`, { user: 'supabase_admin' })],
  ];
  /** Each change makes `run` refuse with `words`, and nothing else moves. */
  const refusesEach = (hex, run, words) => {
    const was = functions(), ledgerWas = ledger();
    for (const [name, change, back] of changes(hex)) {
      psql(change, { user: name === 'owner' ? 'supabase_admin' : 'postgres' });
      const now = functions();
      assert.notEqual(now, was, name);
      assert.match(run(), words, name);
      assert.equal(functions(), now, name);
      back();
      assert.equal(functions(), was, name);
    }
    assert.equal(ledger(), ledgerWas);
    return changes(hex).map(([name]) => name).join(', ');
  };
  refusesEach(definition, apply, /the check is not the body, setting or grants/);
  assert.match(undo(), /is not in the ledger/);

  // ── After ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const rows = data();
  assert.equal(apply(), 'applied');
  assert.equal(data(), rows);
  assert.match(apply(), /the check is not the body/);
  assert.equal(flags(), FLAGGED); // the flags on file stay until the next check
  sweep(REP, draft);
  assert.equal(flagsOf(draft), '0');
  assert.equal(flagsOf(posted), '2');
  const now = timed(), oneAfter = oneJob();
  assert.equal(flags(), CLEARED);
  assert.equal(flagsOf(dismissed), '2');
  assert.equal(others(), othersBefore);
  assert.equal(kinds(), otherKinds);
  assert.equal(bigFlags(), '0');
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  say(`[after] ${CLEARED}; every other flag, and a dismissed one, word for word as before; no row changed by the apply; a second apply is refused`);
  assert.ok(now <= slow * 1.5 + 0.5, `${slow} s before, ${now} s after`);
  say(`[speed] 9,000 more invoices of 6,000 jobs, half of them split: all jobs ${slow.toFixed(2)} s before, ${now.toFixed(2)} s after; one job ${oneBefore.toFixed(2)} s before, ${oneAfter.toFixed(2)} s after (each with the start of a new connection; the earlier body also writes 6,000 false flags)`);

  // ── Who may run it ──────────────────────────────────────────────────────────────────────────────────────────────
  for (const uid of [APP, DRIVER]) assert.match(refusal(uid, 'PERFORM public.refresh_watchdog_flags();'), /WATCHDOG_ACCESS_DENIED/);
  assert.match(attempt(ADMIN, 'SET LOCAL ROLE anon; PERFORM public.refresh_watchdog_flags();'), /^42501\|permission denied/);
  for (const role of ['anon', 'authenticated', 'service_role']) assert.match(attempt(ADMIN, `SET LOCAL ROLE ${role}; PERFORM public._refresh_watchdog_flags_impl_20270503();`), /^42501\|permission denied/);
  const key = `dbs-key-${TAG}`, keyed = () => call(REP, `public.refresh_watchdog_flags(p_idempotency_key => '${key}')`);
  const firstAnswer = keyed(); extra(draft, draft);
  assert.equal(keyed(), firstAnswer); // the same request again: its first answer, and no second check
  assert.equal(flagsOf(draft), '0');
  sweep(); assert.equal(flagsOf(draft), '3');
  seedSql(`DELETE FROM public.invoices WHERE job_id = '${draft}' AND invoice_group_id IS NULL;`); sweep();
  assert.equal(flags(), CLEARED);
  say('[who] an admin and a sales rep may run it; an applicator, a driver and a signed-out caller are refused; nobody signed in, nor the service key, reaches the private body; a repeated request returns its first answer');

  // ── The undo ────────────────────────────────────────────────────────────────────────────────────────────────────
  const settled = data();
  psql("INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('29990101000000', '29990101000000_later', ARRAY[]::text[]);");
  assert.match(undo(), /later migrations are applied: 29990101000000_later/);
  psql("DELETE FROM supabase_migrations.schema_migrations WHERE version = '29990101000000';");
  const refused = refusesEach(scalar(`SELECT encode(convert_to(pg_get_functiondef('${PRIVATE}'::regprocedure), 'UTF8'), 'hex');`), undo, /the check is not the body, setting or grants/);
  // The undo up to its first check, with what it then holds: no migration can be recorded beside it.
  const head = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'double-bill-counts-a-split-once-reverse.sql'), 'utf8').replaceAll('\r\n', '\n').split('DO $reverse_preflight$')[0];
  assert.match(psql(`${head}\nSELECT 'holds ' || mode FROM pg_locks WHERE relation = 'supabase_migrations.schema_migrations'::regclass AND pid = pg_backend_pid() AND granted;\nROLLBACK;`).stdout, /holds ShareRowExclusiveLock/);
  assert.equal(undo(), 'undone');
  assert.equal(functions(), wasFunctions);
  assert.equal(ledger(), wasLedger);
  assert.equal(data(), settled);
  sweep();
  assert.equal(flags(), FLAGGED);
  assert.equal(others(), othersBefore);
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'applied');
  sweep();
  assert.equal(flags(), CLEARED);
  assert.equal(others(), othersBefore);
  if (REUSE) assert.equal(undo(), 'undone');
  say(`[undo] refused after a later migration, and after a change of ${refused} (the apply refuses the same); otherwise both functions are back byte for byte with owner, settings and grants, no other row changed, the old answers are back, and it applies again`);
  say('\nDOUBLE_BILL_ONE_SPLIT_PROOF_PASS');
} finally {
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
