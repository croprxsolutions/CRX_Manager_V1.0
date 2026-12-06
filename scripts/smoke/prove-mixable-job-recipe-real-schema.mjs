#!/usr/bin/env node
/**
 * Disposable real-schema proof for get_mixable_job_recipe (20270417200000).
 * Builds the production baseline plus every staging migration before the candidate in a network-less container,
 * runs every case on staging's schema (expected red), applies the candidate (green), then the rollback (red again).
 * Writes the full log to C:\CRX_wt\field-db-proof\mixable-job-recipe\full.log.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const CANDIDATE = '20270417200000_mixable_job_recipe.sql';
const PROOF_DIR = 'C:\\CRX_wt\\field-db-proof\\mixable-job-recipe';
const SQL = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const REVERSE = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'mixable-job-recipe-reverse.sql'), 'utf8').replaceAll('\r\n', '\n');
const MAIN = 'Main Warehouse';
const X = {
  unassigned: id('b01'), inactive: id('b02'), deniedRep: id('b03'),
  customer: id('b10'), vehicle: id('b11'), vendor: id('b12'),
  crx: id('b20'), cust: id('b21'), vend: id('b22'),
  open: id('b30'), closed: id('b31'), oldPath: id('b32'), deleted: id('b33'), invoiced: id('b34'), invoiceRef: id('b35'),
  lineCrx: id('b40'), lineCust: id('b41'), lineVend: id('b42'), lineClosed: id('b43'), lineOld: id('b44'), lineDeleted: id('b45'),
  load: id('b50'),
};
const OUT = [];
const say = (line) => { OUT.push(line); console.log(line); };
const call = (job) => `SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.sort_order), '[]'::jsonb) INTO r FROM public.get_mixable_job_recipe('${job}') x;`;
const asUser = (stmt) => `SET LOCAL ROLE authenticated; ${stmt} RESET ROLE;`;
const read = (uid, job) => attempt(uid, `${asUser(call(job))} v := r::text;`);
const EXPECTED_KEYS = 'customer_supplied,diluent_rate,job_chemical_id,job_id,product_id,product_name,rate_per_acre,rate_unit,sort_order,source_label,source_vendor_id,unit,warehouse';

function anon(statement) {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
    input: `BEGIN; SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SET LOCAL ROLE anon; ${statement}; ROLLBACK;`, allowFailure: true,
  });
  return r.status === 0 ? 'NOT REFUSED' : r.stderr.trim();
}
function apply(sql, label) {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });
  return { ok: r.status === 0, err: r.stderr.trim(), label };
}

function fixtures() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${X.unassigned}', 'recipe-unassigned@example.invalid', '{"full_name":"[UNDO] Unassigned Mixer","role":"applicator"}'::jsonb),
    ('${X.inactive}', 'recipe-inactive@example.invalid', '{"full_name":"[UNDO] Inactive Mixer","role":"applicator"}'::jsonb),
    ('${X.deniedRep}', 'recipe-denied-rep@example.invalid', '{"full_name":"[UNDO] Jobs Denied Rep","role":"sales_rep"}'::jsonb);`);
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET is_active = false WHERE id = '${X.inactive}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true, denied_pages = ARRAY['jobs'] WHERE id = '${X.deniedRep}';
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${X.customer}', '[UNDO] Recipe Farm', true);
    INSERT INTO public.vendors (id, name) VALUES ('${X.vendor}', '[UNDO] Recipe Supplier');
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, is_active) VALUES
      ('${X.crx}', '[UNDO] Recipe CRX', 'liquid', 'gal', 'gal', 'gal', true),
      ('${X.cust}', '[UNDO] Recipe Customer', 'liquid', 'gal', 'gal', 'gal', true),
      ('${X.vend}', '[UNDO] Recipe Vendor', 'liquid', 'gal', 'gal', 'gal', true);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${X.vehicle}', '[UNDO] Recipe Rig', 'ground', 'active');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES
      ('${X.crx}', '${MAIN}', 100, 0, 0), ('${X.cust}', '${MAIN}', 100, 0, 0), ('${X.vend}', '${MAIN}', 100, 0, 0)
      ON CONFLICT (product_id, location) DO UPDATE SET quantity_available = 100, quantity_prebooked = 0, quantity_on_order = 0;
  COMMIT;
  BEGIN;
  UPDATE public.app_settings SET setting_value = 'false' WHERE setting_key = 'field_batch_stock_enabled';
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by) VALUES
    ('${X.oldPath}', 'RCP-OLD', '${X.customer}', current_date, 'in_progress', '${USERS.applicator}', '${X.vehicle}', 10, '${USERS.admin}');
  UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by) VALUES
    ('${X.open}', 'RCP-OPEN', '${X.customer}', current_date, 'scheduled', '${USERS.applicator}', '${X.vehicle}', 10, '${USERS.admin}'),
    ('${X.closed}', 'RCP-CLOSED', '${X.customer}', current_date, 'scheduled', '${USERS.applicator}', '${X.vehicle}', 10, '${USERS.admin}'),
    ('${X.deleted}', 'RCP-DELETED', '${X.customer}', current_date, 'scheduled', '${USERS.applicator}', '${X.vehicle}', 10, '${USERS.admin}'),
    ('${X.invoiced}', 'RCP-INVOICED', '${X.customer}', current_date, 'scheduled', '${USERS.applicator}', '${X.vehicle}', 10, '${USERS.admin}');
  INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, diluent_rate,
      customer_supplied, source_vendor_id, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse) VALUES
    ('${X.lineCrx}', '${X.open}', '${X.crx}', 10, 'gal', 1, 'gal', 15, false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${X.lineCust}', '${X.open}', '${X.cust}', 20, 'gal', 2, 'gal', 15, true,
      (SELECT id FROM public.vendors WHERE is_customer_source IS TRUE), 0, 0, 1, '${MAIN}'),
    ('${X.lineVend}', '${X.open}', '${X.vend}', 5, 'gal', 0.5, 'gal', 15, false, '${X.vendor}', 2600, 5100, 2, ''),
    ('${X.lineClosed}', '${X.closed}', '${X.crx}', 10, 'gal', 1, 'gal', 15, false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${X.lineDeleted}', '${X.deleted}', '${X.crx}', 10, 'gal', 1, 'gal', 15, false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${X.lineOld}', '${X.oldPath}', '${X.crx}', 10, 'gal', 1, 'gal', 15, false, NULL, 2500, 5000, 0, '${MAIN}');
  UPDATE public.jobs SET status = 'cancelled' WHERE id = '${X.closed}';
  UPDATE public.jobs SET deleted_at = now() WHERE id = '${X.deleted}';
  COMMIT;
  -- An invoice link on a job whose status still reads scheduled: set directly (triggers off) to isolate the invoice_id test.
  BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.jobs SET invoice_id = '${X.invoiceRef}' WHERE id = '${X.invoiced}';
  COMMIT;`);
  assert.equal(scalar(`SELECT string_agg(job_number || '=' || stock_path || '/' || status || '/' || (deleted_at IS NULL), ',' ORDER BY job_number)
    FROM public.jobs WHERE id IN ('${X.open}','${X.closed}','${X.oldPath}','${X.deleted}');`),
    'RCP-CLOSED=batch/cancelled/true,RCP-DELETED=batch/scheduled/false,RCP-OLD=at_completion/in_progress/true,RCP-OPEN=batch/scheduled/true');
  assert.equal(scalar(`SELECT customer_supplied FROM public.job_chemicals WHERE id = '${X.lineCust}';`), 't');
}

function cases() {
  const results = [];
  const check = (name, expected, observed) => {
    const pass = observed === expected;
    results.push({ name, expected, observed, pass });
    say(`  ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  };
  const shape = (raw) => {
    if (!raw.startsWith('ok|')) return raw.slice(0, 160);
    const rows = JSON.parse(raw.slice(3));
    return rows.map((x) => `${x.product_name}:${x.rate_per_acre}${x.rate_unit}:${x.warehouse}:${x.source_label ?? 'CRX'}:${x.customer_supplied}`).join(';');
  };
  const RECIPE = `[UNDO] Recipe CRX:1gal:${MAIN}:CRX:false;[UNDO] Recipe Customer:2gal:${MAIN}:(customer):true;[UNDO] Recipe Vendor:0.5gal:${MAIN}:[UNDO] Recipe Supplier:false`;
  const refused = (raw) => (raw.startsWith('ok|') ? 'NOT REFUSED' : raw.split('|').slice(1).join('|').split(':')[0]);

  // Context (not a case): the crew view still hides the recipe from an unassigned mixer, which is the gap this closes.
  say(`  context | job_chemicals_crew rows for the unassigned mixer: ${attempt(X.unassigned, `${asUser(`SELECT count(*) INTO n FROM public.job_chemicals_crew WHERE job_id = '${X.open}';`)} v := n::text;`)}`);

  check('01 unassigned active applicator reads the recipe', RECIPE, shape(read(X.unassigned, X.open)));
  check('02 assigned applicator reads the recipe', RECIPE, shape(read(USERS.applicator, X.open)));
  check('03 admin reads the recipe', RECIPE, shape(read(USERS.admin, X.open)));
  check('04 sales rep reads the recipe', RECIPE, shape(read(USERS.rep, X.open)));
  check('05 inactive applicator refused', 'INSUFFICIENT_ROLE', refused(read(X.inactive, X.open)));
  check('06 driver refused', 'INSUFFICIENT_ROLE', refused(read(USERS.driver, X.open)));
  check('07 sales rep denied the jobs page refused', 'INSUFFICIENT_ROLE', refused(read(X.deniedRep, X.open)));
  check('08 anon refused', 'permission denied for function get_mixable_job_recipe',
    anon(`SELECT * FROM public.get_mixable_job_recipe('${X.open}')`).replace(/^ERROR:\s+/, '').split('\n')[0]);
  check('09 cancelled batch job refused', 'JOB_NOT_MIXABLE', refused(read(X.unassigned, X.closed)));
  check('10 deleted batch job refused', 'JOB_NOT_MIXABLE', refused(read(X.unassigned, X.deleted)));
  check('11 at-completion (non-batch) job refused', 'JOB_NOT_MIXABLE', refused(read(X.unassigned, X.oldPath)));
  check('12 unknown job refused (same answer)', 'JOB_NOT_MIXABLE', refused(read(USERS.admin, id('bff'))));
  check('13 admin is refused a closed job too', 'JOB_NOT_MIXABLE', refused(read(USERS.admin, X.closed)));
  check('13b scheduled job with an invoice link refused', 'JOB_NOT_MIXABLE', refused(read(X.unassigned, X.invoiced)));

  const keys = (() => {
    const raw = read(X.unassigned, X.open);
    if (!raw.startsWith('ok|')) return raw.slice(0, 160);
    const rows = JSON.parse(raw.slice(3));
    return [...new Set(rows.flatMap((x) => Object.keys(x)))].sort().join(',');
  })();
  check('14 returned columns are exactly the safe set', EXPECTED_KEYS, keys);
  check('15 no price/cost/margin/note/memo/commission/credit column in the signature', '0',
    scalar(`SELECT CASE WHEN to_regprocedure('public.get_mixable_job_recipe(uuid)') IS NULL THEN 'missing' ELSE
      (SELECT count(*)::text FROM regexp_split_to_table(pg_get_function_result(to_regprocedure('public.get_mixable_job_recipe(uuid)')), ',') c
        WHERE c ~* '(price|cost|margin|note|memo|commission|credit|cents|split|share)') END;`));
  check('16 grants: authenticated only; definer; pinned search_path', 'f,f,t,f,t,search_path=public, pg_temp',
    scalar(`SELECT CASE WHEN to_regprocedure('public.get_mixable_job_recipe(uuid)') IS NULL THEN 'missing' ELSE
      (SELECT concat_ws(',', has_function_privilege('anon', p.oid, 'EXECUTE'), has_function_privilege('public', p.oid, 'EXECUTE'),
        has_function_privilege('authenticated', p.oid, 'EXECUTE'), has_function_privilege('service_role', p.oid, 'EXECUTE'),
        p.prosecdef, array_to_string(p.proconfig, ';'))
       FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_mixable_job_recipe(uuid)')) END;`));

  // 17: the unassigned mixer proposes a load from the recipe it read; the Customer-supplied line draws no CRX stock.
  const confirm = attempt(X.unassigned, `
    ${asUser(`SELECT jsonb_agg(jsonb_build_object('job_chemical_id', x.job_chemical_id, 'job_id', x.job_id, 'product_id', x.product_id,
        'amount', x.rate_per_acre * 10, 'unit', x.rate_unit) ORDER BY x.sort_order) INTO r FROM public.get_mixable_job_recipe('${X.open}') x;
      SELECT public.confirm_field_load('${X.load}', '${X.vehicle}', '[UNDO] Unassigned Mixer', 300, 265, NULL, NULL,
        ARRAY['${X.open}']::uuid[], r, 'recipe-proof-load') INTO r2;`)}
    SELECT string_agg(p.product_name || '=' || i.quantity_available::float8, ',' ORDER BY p.product_name) INTO t
      FROM public.inventory i JOIN public.products p ON p.id = i.product_id WHERE i.product_id IN ('${X.crx}','${X.cust}','${X.vend}') AND i.location = '${MAIN}';
    SELECT string_agg(p.product_name || ':' || fi.source_customer_supplied, ',' ORDER BY p.product_name) INTO t2
      FROM public.field_load_inputs fi JOIN public.products p ON p.id = fi.product_id
     WHERE fi.revision_id = (SELECT current_revision_id FROM public.field_loads WHERE id = '${X.load}');
    SELECT count(*) INTO n FROM public.inventory_transactions WHERE field_load_id = '${X.load}' AND product_id = '${X.cust}';
    v := t || ' | ' || t2 || ' | customer stock rows=' || n;`);
  check('17 confirm_field_load from the recipe: Customer-supplied line draws no CRX stock',
    `[UNDO] Recipe CRX=90,[UNDO] Recipe Customer=100,[UNDO] Recipe Vendor=95 | [UNDO] Recipe CRX:false,[UNDO] Recipe Customer:true,[UNDO] Recipe Vendor:false | customer stock rows=0`,
    confirm.startsWith('ok|') ? confirm.slice(3) : confirm.slice(0, 200));
  return results;
}

let status = 1;
try {
  mkdirSync(PROOF_DIR, { recursive: true });
  say(`candidate ${CANDIDATE} sha256=${createHash('sha256').update(SQL, 'utf8').digest('hex')}`);
  buildContainer({ stopBefore: CANDIDATE });
  fixtures();

  say('BEFORE (staging schema, candidate not applied): every case must fail');
  const before = cases();
  assert.ok(before.every((c) => !c.pass), `cases passed before the migration: ${before.filter((c) => c.pass).map((c) => c.name).join('; ')}`);

  const up = apply(SQL, 'candidate');
  assert.ok(up.ok, `candidate failed: ${up.err}`);
  say('AFTER (candidate applied as one transaction): every case must pass');
  const after = cases();
  assert.ok(after.every((c) => c.pass), `cases failed after the migration: ${after.filter((c) => !c.pass).map((c) => c.name).join('; ')}`);

  const again = apply(SQL, 'second apply');
  say(`second apply refused: ${!again.ok} (${again.err.split('\n')[0]})`);
  assert.ok(!again.ok && again.err.includes('already exists'));

  const down = apply(REVERSE, 'reverse');
  assert.ok(down.ok, `reverse failed: ${down.err}`);
  assert.equal(scalar(`SELECT to_regprocedure('public.get_mixable_job_recipe(uuid)') IS NULL;`), 't');
  say('reverse applied: function gone; re-applying the candidate');
  const reup = apply(SQL, 're-apply');
  assert.ok(reup.ok, `re-apply failed: ${reup.err}`);
  assert.equal(scalar(`SELECT to_regprocedure('public.get_mixable_job_recipe(uuid)') IS NOT NULL;`), 't');

  say(`MIXABLE_JOB_RECIPE_PROOF_PASS (${after.length} cases, fail-before for ${before.length})`);
  status = 0;
} finally {
  removeContainer();
  try { writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`); } catch (e) { console.error(`log not written: ${e.message}`); }
  process.exitCode = status;
}
