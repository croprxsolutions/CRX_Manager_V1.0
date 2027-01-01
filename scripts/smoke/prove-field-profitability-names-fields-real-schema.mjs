#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270507100000_field_profitability_names_fields.
 * Contract: docs/plans/2026-12-30-field-profitability-names-fields-CONTRACT.md.
 *
 *   node scripts/smoke/prove-field-profitability-names-fields-real-schema.mjs
 *
 * Builds the production baseline and every earlier migration in its own network-disabled container, bills invented jobs with the app's own
 * functions, reads the report before the apply (the bug shows) and after it, undoes it and applies it again.
 * UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 runs it in a container already built that far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-field-profit-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270507100000_field_profitability_names_fields';
const TAG = randomUUID().slice(0, 8);
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const say = (text) => console.log(text);
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/FIELD_PROFIT_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'done' : tail(r); };
const undo = () => runFile('field-profitability-names-fields-reverse.sql');
const smoke = () => runFile('smoke-field-profitability-names-fields.sql');
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), md5(pg_get_function_result(p.oid))), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE '%field_profitability%';`);
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const call = (uid, expression) => ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit: true }));

const farm = (name) => { const id = randomUUID(); seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', '${name} ${TAG}', 1, true);`); return id; };
function field(owner, name, split = [[owner, 100]]) {
  const id = randomUUID();
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${id}', '${owner}', '${name}', 80, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ${split.map(([c, pct], i) => `('${id}', '${c}', ${pct}, ${i === 0})`).join(', ')};`);
  return id;
}
let made = 0;
/** An ordinary spray job with its payers saved on it, finished with these acres on each field. Planned acres are 1 more, so the two are told apart. */
function sprayedJob(customer, acres, season, { savedPayers = true } = {}) {
  made += 1;
  const id = randomUUID();
  const list = Object.entries(acres);
  seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, season)
      VALUES ('${id}', 'FPN-${TAG}-${made}', '${customer}', ${TODAY}, 'in_progress', '${USERS.admin}', ${list.reduce((s, [, a]) => s + a + 1, 0)}, 'at_completion', ${season});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${list.map(([f, a], i) => `('${id}', '${f}', ${a + 1}, ${i})`).join(', ')};
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES ('${id}', '${PRODUCT}', 20, 'Gal', 1501, 503, 0, false);
    ${savedPayers ? `INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) SELECT '${id}', field_id, customer_id, split_pct, is_primary FROM public.field_billing_defaults WHERE field_id IN ('${list.map(([f]) => f).join("','")}');` : ''}`);
  const filed = JSON.stringify(list.map(([field_id, a]) => ({ field_id, acres_applied: String(a) })));
  call(USERS.admin, `public.complete_job('${id}', jsonb_build_object('sprayed_on', ${TODAY}, 'field_acres', '${filed}'::jsonb), '${USERS.admin}', 'fpn-c-${id}')`);
  return id;
}
const transfer = (job) => { call(USERS.admin, `public.transfer_job_to_invoice('${job}', '${USERS.admin}', 'fpn-t-${job}')`); return job; };
function split(job, acres) {
  const fields = JSON.stringify(Object.entries(acres).map(([field_id, applied_acres]) => ({ field_id, applied_acres })));
  const lines = JSON.stringify([{ line_kind: 'chemical', product_id: PRODUCT, description: 'Invented chemical', source_quantity: 7, rate_unit: 'gal', manual_override: true, source_unit_price_cents: 1501 },
    { line_kind: 'flat_fee', description: 'Invented fee', source_flat_cents: 7141 }]);
  call(USERS.admin, `public.save_field_app_split_invoice(NULL, ${job ? `'${job}'` : 'NULL'}, jsonb_build_object('invoice_date', ${TODAY}), '${fields}'::jsonb, '${lines}'::jsonb, '${USERS.admin}', NULL, 'fpn-s-${randomUUID()}')`);
  return job;
}
/** Posted, as the report counts only posted bills. */
const posted = (job, status = 'posted') => { seedSql(`UPDATE public.invoices SET status = '${status}', posted_at = now(), posted_by = '${USERS.admin}' WHERE job_id = '${job}';`); return job; };
const report = (season) => JSON.parse(ok(attempt(USERS.admin, `${asUser(`SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.customer_name, x.field_name), '[]'::jsonb) INTO r FROM public.get_field_profitability('${season}') x;`)} v := r::text;`)));
const says = (season) => report(season).map((r) => `${r.customer_name.replace(` ${TAG}`, '')} ${r.field_name} ${Number(r.total_acres_applied.toFixed(4))}`).join(', ');
const money = (season) => { const r = report(season); return [r.reduce((s, x) => s + x.revenue_cents, 0), r.reduce((s, x) => s + x.cost_cents, 0)].join(' '); };
const billed = (season) => scalar(`SELECT concat_ws(' ', sum(total_amount_cents), sum(COALESCE(total_cost_cents, 0))) FROM public.invoices WHERE season = ${season} AND invoice_type = 'field_application' AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL;`);
let PRODUCT;

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  else seedSql("UPDATE public.invoices SET deleted_at = now() WHERE deleted_at IS NULL AND invoice_type = 'field_application';"); // an earlier run's bills
  PRODUCT = randomUUID();
  seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PRODUCT}', 'Invented product ${TAG}', 'liquid', 'Gal', 'Gal', 'Gal', 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);
  const wasFunctions = functions();
  const [MILLER, OLSON] = ['Miller', 'Olson'].map(farm);
  const SOUTH = field(MILLER, 'South Forty'), NORTH = field(OLSON, 'North Eighty', [[MILLER, 60], [OLSON, 40]]), EAST = field(OLSON, 'Olson East');
  const NAMES = { [SOUTH]: 'South Forty', [NORTH]: 'North Eighty', [EAST]: 'Olson East' };
  const ALL = { [SOUTH]: 41.2, [NORTH]: 75.1, [EAST]: 63.8 }, TWO = { [SOUTH]: 38.5, [NORTH]: 20.5 };

  /** Each case has a season of its own: what the report says before, and after. */
  const cases = {};
  const add = (name, season, before, after) => { cases[name] = { season, before, after }; };
  const none = (...farms) => farms.map((f) => `${f} (unassigned field) 0`).join(', ');

  posted(transfer(sprayedJob(MILLER, ALL, 2101)));
  add('Transfer to Invoice, two payers', 2101, none('Miller', 'Olson'), 'Miller North Eighty 45.06, Miller South Forty 41.2, Olson North Eighty 30.04, Olson Olson East 63.8');
  posted(transfer(sprayedJob(OLSON, { [SOUTH]: 12.55 }, 2102)));
  add('Transfer to Invoice, the only payer is not the job customer', 2102, none('Miller'), 'Miller South Forty 12.55');
  posted(split(sprayedJob(MILLER, TWO, 2103), TWO), 'paid');
  add('Split Billing of a job', 2103, 'Miller North Eighty 17.6508, Miller South Forty 33.1492, Olson North Eighty 2.8492, Olson South Forty 5.3508', 'Miller North Eighty 12.3, Miller South Forty 38.5, Olson North Eighty 8.2');
  // The split saved on the fields changes after billing: the bill's own does not.
  const later = posted(transfer(sprayedJob(MILLER, { [NORTH]: 10 }, 2104)));
  add('payers changed on the field after billing', 2104, none('Miller', 'Olson'), 'Miller North Eighty 6, Olson North Eighty 4');
  // One field at 0 acres: not billed, so not in the report.
  posted(transfer(sprayedJob(MILLER, { [SOUTH]: 20, [EAST]: 0 }, 2105)));
  add('a field sprayed 0 acres', 2105, none('Miller'), 'Miller South Forty 20');

  /** A bill of a tank job, as invoice_field_job saves it: one payer's invoice has no group. The job's plan is 100 acres of South Forty, so a
   *  report that read the plan would say so. */
  function tankBill(season, payers, returned = false) {
    made += 1;
    const job = randomUUID(), group = randomUUID();
    const bills = payers.map(([customer, cents, fields, parts]) => ({ id: randomUUID(), customer, cents, fields, parts }));
    const onInvoice = bills.length > 1 ? `'${group}'` : 'NULL::uuid';
    const basis = JSON.stringify({ payers: bills.map((b) => ({ customer_id: b.customer, fields: Object.entries(b.fields).map(([field_id, acres]) => ({ field_id, acres, ...b.parts?.[field_id], field_name: NAMES[field_id] ?? 'gone' })) })) });
    seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, season, invoice_id)
        VALUES ('${job}', 'FPN-${TAG}-${made}', '${payers[0][0]}', ${TODAY}, 'invoiced', '${USERS.admin}', 100, 'batch', ${season}, '${bills[0].id}');
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${SOUTH}', 100, 0);
      INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${job}', '${SOUTH}', '${MILLER}', 100, true);
      INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, season, created_by, posted_at, posted_by, total_amount_cents, total_cost_cents, invoice_group_id, job_id)
        VALUES ${bills.map((b, i) => `('${b.id}', 'FPN-${TAG}-${made}-${i}', '${b.customer}', 'field_application', 'posted', ${season}, '${USERS.admin}', now(), '${USERS.admin}', ${b.cents}, 101, ${onInvoice}, '${job}')`).join(', ')};
      INSERT INTO public.invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents)
        VALUES ${bills.map((b) => `('${b.id}', '${b.customer}', 'x', 100, ${Object.values(b.fields).reduce((s, a) => s + a, 0)}, ${b.cents})`).join(', ')};
      INSERT INTO public.field_job_billings (job_id, invoice_group_id, invoice_ids, first_spray_day, total_cents, basis, billed_by, idempotency_key, request_fingerprint${returned ? ', returned_by, returned_at, return_reason, return_key, return_fingerprint, return_result' : ''})
        VALUES ('${job}', '${group}', ARRAY['${bills.map((b) => b.id).join("','")}']::uuid[], ${TODAY}, 100, '${basis}'::jsonb, '${USERS.admin}', 'fpn-b-${job}', 'x'${returned ? `, '${USERS.admin}', now(), 'wrong', 'fpn-r-${job}', 'x', '{}'` : ''});`);
    return job;
  }
  tankBill(2106, [[MILLER, 86477, { [NORTH]: 45 }], [OLSON, 180253, { [NORTH]: 30, [EAST]: 63.8 }]]);
  add('a tank job', 2106, none('Miller', 'Olson'), 'Miller North Eighty 45, Olson North Eighty 30, Olson Olson East 63.8');

  tankBill(2115, [[MILLER, 80000, { [EAST]: 62.35 }]]);
  add('a tank job with one payer, on a field added in the cab', 2115, none('Miller'), 'Miller Olson East 62.35');

  // The landlord pays all the chemical, the tenant all the spraying, of one 100-acre field: 100 acres in all, not 200.
  tankBill(2118, [[OLSON, 600000, { [NORTH]: 100 }, { [NORTH]: { product_acres: 100, application_acres: 0 } }], [MILLER, 100000, { [NORTH]: 100 }, { [NORTH]: { product_acres: 0, application_acres: 100 } }]]);
  add('a tank job, one farm pays the chemical and another the spraying', 2118, none('Miller', 'Olson'), 'Miller North Eighty 100, Olson North Eighty 0');
  // The same, with the tenant's bill not posted: the field's acres are on the landlord's bill until it is.
  const waiting = tankBill(2124, [[OLSON, 600000, { [NORTH]: 100 }, { [NORTH]: { product_acres: 100, application_acres: 0 } }], [MILLER, 100000, { [NORTH]: 100 }, { [NORTH]: { product_acres: 0, application_acres: 100 } }]]);
  seedSql(`UPDATE public.invoices SET status = 'unposted', posted_at = NULL, posted_by = NULL WHERE job_id = '${waiting}' AND customer_id = '${MILLER}';`);
  add('a tank job, the bill with the spraying not posted', 2124, none('Olson'), 'Olson North Eighty 100');
  // Nobody is billed for the spraying: the acres are the chemical's.
  tankBill(2119, [[MILLER, 90000, { [NORTH]: 100 }, { [NORTH]: { product_acres: 100, application_acres: 0 } }]]);
  add('a tank job with only chemical on the bill', 2119, none('Miller'), 'Miller North Eighty 100');
  // Three payers of 33.33 each: Split Billing stretches them to a third.
  const [A, B, C] = ['Thirds A', 'Thirds B', 'Thirds C'].map(farm);
  const SECTION = field(A, 'Section', [[A, 33.33], [B, 33.33], [C, 33.33]]);
  posted(split(sprayedJob(A, { [SECTION]: 600, [EAST]: 40 }, 2121), { [SECTION]: 600, [EAST]: 40 }));
  add('Split Billing with three payers of 33.33', 2121, `Olson Olson East 2.5, Olson Section 37.5, ${['A', 'B', 'C'].map((n) => `Thirds ${n} Olson East 12.5, Thirds ${n} Section 187.5`).join(', ')}`,
    `Olson Olson East 40, ${['A', 'B', 'C'].map((n) => `Thirds ${n} Section 199.98`).join(', ')}`);
  // Of two farms' bills one is not posted, and of another two one is voided: the other keeps its own fields.
  const half = posted(transfer(sprayedJob(MILLER, ALL, 2122)));
  seedSql(`UPDATE public.invoices SET status = 'unposted', posted_at = NULL, posted_by = NULL WHERE job_id = '${half}' AND customer_id = '${OLSON}';`);
  add('one of two bills not posted', 2122, none('Miller'), 'Miller North Eighty 45.06, Miller South Forty 41.2');
  const voided = posted(transfer(sprayedJob(MILLER, ALL, 2123)));
  seedSql(`UPDATE public.invoices SET status = 'voided' WHERE job_id = '${voided}' AND customer_id = '${OLSON}';`);
  add('one of two bills voided', 2123, none('Miller'), 'Miller North Eighty 45.06, Miller South Forty 41.2');

  // What is not certain stays as it was.
  const same = (name, season, text) => add(name, season, text, text);
  tankBill(2107, [[MILLER, 5000, { [NORTH]: 45, [randomUUID()]: 5 }]]);
  same('a tank bill with work on a field not in the list', 2107, none('Miller'));
  tankBill(2108, [[MILLER, 5000, { [NORTH]: 45 }]], true);
  same('a tank bill taken back', 2108, none('Miller'));
  posted(transfer(sprayedJob(MILLER, { [NORTH]: 10 }, 2109, { savedPayers: false })));
  same('no payers saved on the job', 2109, none('Miller', 'Olson'));
  const reopened = posted(transfer(sprayedJob(MILLER, { [SOUTH]: 10 }, 2110)));
  seedSql(`UPDATE public.jobs SET status = 'completed' WHERE id = '${reopened}';`);
  same('a job no longer invoiced, so not locked', 2110, none('Miller'));
  const other = posted(transfer(sprayedJob(MILLER, { [SOUTH]: 10 }, 2111)));
  seedSql(`UPDATE public.jobs SET invoice_id = NULL WHERE id = '${other}';`);
  same('an invoice the job does not point at', 2111, none('Miller'));
  const two = posted(transfer(sprayedJob(MILLER, { [SOUTH]: 10 }, 2112)));
  seedSql(`UPDATE public.invoice_shares SET amount_cents = amount_cents / 2 WHERE invoice_id = (SELECT invoice_id FROM public.jobs WHERE id = '${two}');
    INSERT INTO public.invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order) SELECT invoice_id, '${OLSON}', 'Olson', 50, 5, 100, false, 2 FROM public.jobs WHERE id = '${two}';`);
  same('one invoice with the shares of two payers', 2112, none('Miller', 'Olson'));
  // Billed 50/50 on 10 acres, before a job's payers were locked: the job now says 60/40.
  const older = posted(transfer(sprayedJob(MILLER, { [NORTH]: 10 }, 2116)));
  seedSql(`UPDATE public.invoice_shares SET acres = 5 WHERE invoice_id IN (SELECT id FROM public.invoices WHERE job_id = '${older}');`);
  same('a bill made on another split than the job has', 2116, none('Miller', 'Olson'));
  const tankOwn = tankBill(2117, [[MILLER, 5000, { [NORTH]: 45 }]]);
  seedSql(`INSERT INTO public.field_app_locations (invoice_id, field_id, applied_acres, sort_order) SELECT invoice_id, '${EAST}', 33, 0 FROM public.jobs WHERE id = '${tankOwn}';`);
  same('a tank bill with its own field rows', 2117, 'Miller Olson East 33');
  // An invoice with its own field rows, and a group with payers' shares on its rows: both as before.
  const own = posted(transfer(sprayedJob(MILLER, { [SOUTH]: 10 }, 2113)));
  seedSql(`INSERT INTO public.field_app_locations (invoice_id, field_id, applied_acres, sort_order) SELECT invoice_id, '${EAST}', 33, 0 FROM public.jobs WHERE id = '${own}';`);
  same('an invoice with its own field rows', 2113, 'Miller Olson East 33');
  const shared = posted(split(sprayedJob(MILLER, { [NORTH]: 10 }, 2114), { [NORTH]: 10 }));
  seedSql(`INSERT INTO public.field_app_location_shares (location_id, customer_id, split_pct, acres) SELECT l.id, c.id, 50, 5 FROM public.field_app_locations l CROSS JOIN (VALUES ('${MILLER}'::uuid), ('${OLSON}'::uuid)) c(id)
    WHERE l.invoice_group_id = (SELECT i.invoice_group_id FROM public.jobs j JOIN public.invoices i ON i.id = j.invoice_id WHERE j.id = '${shared}');`);
  same('a group with shares on its field rows', 2114, 'Miller North Eighty 5, Olson North Eighty 5');

  seedSql(`UPDATE public.field_billing_defaults SET split_pct = 100 - split_pct WHERE field_id = '${NORTH}';`);
  assert.equal(scalar(`SELECT status FROM public.jobs WHERE id = '${later}';`), 'invoiced');
  // Why the saved payers can be trusted: an invoiced job refuses a change of them.
  assert.match(attempt(USERS.admin, `UPDATE public.job_field_shares SET split_pct = 50 WHERE job_id = '${later}';`), /JOB_INVOICED_LOCKED/);
  assert.match(attempt(USERS.admin, `UPDATE public.job_fields SET acres_to_treat = 50 WHERE job_id = '${later}';`), /JOB_INVOICED_LOCKED/);

  const wrongMoney = {};
  for (const [name, c] of Object.entries(cases)) { assert.equal(says(c.season), c.before, `before: ${name}`); wrongMoney[name] = money(c.season); assert.equal(wrongMoney[name], billed(c.season), name); }
  assert.match(smoke(), /SMOKE_FAIL/);
  say(`[before] the bug shows: ${Object.values(cases).filter((c) => c.before !== c.after).map((c) => c.before).join(' | ')}`);

  assert.equal(apply(), 'applied');
  assert.match(apply(), /the report is not the body/);
  const right = () => {
    for (const [name, c] of Object.entries(cases)) {
      assert.equal(says(c.season), c.after, `after: ${name}`);
      assert.equal(money(c.season), wrongMoney[name], `money: ${name}`); // the season's money is what was billed, to the cent
      for (const r of report(c.season)) {
        assert.equal(r.margin_cents, r.revenue_cents - r.cost_cents);
        assert.equal(r.margin_per_acre_cents, r.total_acres_applied === 0 ? 0 : Math.trunc(r.margin_cents / r.total_acres_applied));
      }
    }
  };
  right();
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  // Each farm's own money too, on each case: what its invoices say.
  for (const { season } of Object.values(cases).filter((c) => c.season !== 2112)) {
    const byFarm = {};
    for (const r of report(season)) byFarm[r.customer_id] = (byFarm[r.customer_id] ?? 0) + r.revenue_cents;
    assert.deepEqual(byFarm, JSON.parse(scalar(`SELECT jsonb_object_agg(customer_id, cents) FROM (SELECT customer_id, sum(total_amount_cents) AS cents FROM public.invoices WHERE season = ${season} AND status IN ('posted', 'paid') AND deleted_at IS NULL GROUP BY 1) x;`)));
  }
  for (const [name, c] of Object.entries(cases)) say(`[after] ${name}: ${c.before === c.after ? 'unchanged, ' : ''}${c.after}`);
  for (const uid of [USERS.rep, USERS.driver, USERS.applicator]) assert.match(attempt(uid, asUser("PERFORM public.get_field_profitability('2101');")), /^\w{5}\|Permission denied/);
  assert.match(attempt(USERS.admin, "SET LOCAL ROLE authenticated; PERFORM public._get_field_profitability_cost_impl_20261019('2101');"), /^42501\|permission denied/);
  say('[access] admin only, as before; the function behind it is callable by no one directly');

  // A big season: 4,000 jobs of two payers on two fields. In four equal parts: a spray record kept, none kept, Split Billing, a tank bill.
  seedSql(`CREATE TEMP TABLE big AS SELECT gen_random_uuid() AS job, gen_random_uuid() AS grp, gen_random_uuid() AS a, gen_random_uuid() AS b, n FROM generate_series(1, 4000) n;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, season, invoice_id) SELECT job, 'FPB-${TAG}-' || n, '${MILLER}', ${TODAY}, 'invoiced', '${USERS.admin}', 60, 'at_completion', 2120, a FROM big;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) SELECT job, '${SOUTH}'::uuid, 40, 0 FROM big UNION ALL SELECT job, '${NORTH}'::uuid, 20, 1 FROM big;
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) SELECT job, '${SOUTH}'::uuid, '${MILLER}'::uuid, 100, true FROM big UNION ALL SELECT job, '${NORTH}'::uuid, '${MILLER}'::uuid, 60, true FROM big UNION ALL SELECT job, '${NORTH}'::uuid, '${OLSON}'::uuid, 40, false FROM big;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, season, created_by, posted_at, posted_by, total_amount_cents, total_cost_cents, invoice_group_id, job_id)
      SELECT a, 'FPB-${TAG}-A' || n, '${MILLER}'::uuid, 'field_application', 'posted', 2120, '${USERS.admin}'::uuid, now(), '${USERS.admin}'::uuid, 10001, 5000, grp, job FROM big
      UNION ALL SELECT b, 'FPB-${TAG}-B' || n, '${OLSON}'::uuid, 'field_application', 'posted', 2120, '${USERS.admin}'::uuid, now(), '${USERS.admin}'::uuid, 1540, 770, grp, job FROM big;
    INSERT INTO public.invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents) SELECT a, '${MILLER}'::uuid, 'x', 100, 52, 10001 FROM big UNION ALL SELECT b, '${OLSON}'::uuid, 'x', 100, 8, 1540 FROM big;
    INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, application_date, sprayed_revision, planned_acres) SELECT grp, 'FPB-${TAG}-' || n, 'job', job, '${MILLER}'::uuid, ${TODAY}, 1, 60 FROM big WHERE n % 4 = 0;
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT grp, '${SOUTH}'::uuid, 40 FROM big WHERE n % 4 = 0 UNION ALL SELECT grp, '${NORTH}'::uuid, 20 FROM big WHERE n % 4 = 0;
    INSERT INTO public.field_app_locations (invoice_group_id, job_id, field_id, applied_acres, sort_order) SELECT grp, job, '${SOUTH}'::uuid, 40, 0 FROM big WHERE n % 4 = 2 UNION ALL SELECT grp, job, '${NORTH}'::uuid, 20, 1 FROM big WHERE n % 4 = 2;
    INSERT INTO public.field_job_billings (job_id, invoice_group_id, invoice_ids, first_spray_day, total_cents, basis, billed_by, idempotency_key, request_fingerprint)
      SELECT job, grp, ARRAY[a, b], ${TODAY}, 11541, jsonb_build_object('payers', jsonb_build_array(jsonb_build_object('customer_id', '${MILLER}', 'fields', jsonb_build_array(jsonb_build_object('field_id', '${SOUTH}', 'acres', 40), jsonb_build_object('field_id', '${NORTH}', 'acres', 12))),
        jsonb_build_object('customer_id', '${OLSON}', 'fields', jsonb_build_array(jsonb_build_object('field_id', '${NORTH}', 'acres', 8)))), 'shared_from', (SELECT string_agg(md5(n::text || k), '') FROM generate_series(1, 125) k)), '${USERS.admin}'::uuid, 'fpb-' || job, 'x' FROM big WHERE n % 4 = 3;`);
  // Read before the tables are counted (ANALYZE) and after: the plan may differ.
  const timed = () => { const start = Date.now(); report(2120); const took = Date.now() - start; assert.ok(took < 5000, `the big season took ${took} ms`); assert.equal(says(2120), 'Miller North Eighty 48000, Miller South Forty 160000, Olson North Eighty 32000'); assert.equal(money(2120), billed(2120)); return (took / 1000).toFixed(1); };
  const cold = timed();
  psql('ANALYZE;');
  say(`[size] 8,000 bills of 4,000 jobs in one season: about ${cold} s, and ${timed()} s once the tables are counted`);

  assert.equal(undo(), 'done');
  assert.equal(functions(), wasFunctions);
  for (const [name, c] of Object.entries(cases)) assert.equal(says(c.season), c.before, `undone: ${name}`);
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'applied');
  right();
  if (REUSE) assert.equal(undo(), 'done');
  say('[undo] the old report is back byte for byte with its owner, settings and grants; it applies again');
  say('\nFIELD_PROFITABILITY_NAMES_FIELDS_PROOF_PASS');
} finally {
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
