#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270507180000_field_profitability_names_fields.
 * Contract: docs/plans/2026-12-30-field-profitability-names-fields-CONTRACT.md.
 *
 *   node scripts/smoke/prove-field-profitability-names-fields-real-schema.mjs
 *
 * Builds the production baseline and every earlier migration in its own network-disabled container, bills invented jobs with the app's own
 * functions, reads the report before the apply (the bug shows) and after it, undoes it and applies it again. Tank jobs are set up with the
 * field billing proofs' own tools (field-billing-preview-proof-cases.mjs), as prove-field-job-invoices-real-schema.mjs does.
 * KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-field-profit-${process.pid}-${Date.now().toString(36)}`;
const { H, CASES: TOOL_CASES, SQL, HASH, CANDIDATE, REVERSE, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { prove } = await import('./field-billing-preview-proof-cases.mjs');
const { applyAsOneMessage, asUser, attempt, docker, psql, removeContainer, replay, scalar, NAME, ROOT, USERS } = H;

const STEM = '20270507180000_field_profitability_names_fields';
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
/** Posted by the app's own function, with the version of each invoice on the screen. */
function postedByTheApp(job) {
  const [group, versions] = JSON.parse(scalar(`SELECT jsonb_build_array(min(invoice_group_id::text), jsonb_object_agg(id, public._invoice_post_version(id))) FROM public.invoices WHERE job_id = '${job}' AND deleted_at IS NULL;`));
  call(USERS.admin, `public.post_invoice_group('${group}', '${USERS.admin}', '${JSON.stringify(versions)}'::jsonb, 'fpn-p-${job}')`);
  return job;
}
/** Posted by writing the status, as the report counts only posted bills. */
const posted =(job, status = 'posted') => { seedSql(`UPDATE public.invoices SET status = '${status}', posted_at = now(), posted_by = '${USERS.admin}' WHERE job_id = '${job}';`); return job; };
const report = (season) => JSON.parse(ok(attempt(USERS.admin, `${asUser(`SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.customer_name, x.field_name), '[]'::jsonb) INTO r FROM public.get_field_profitability('${season}') x;`)} v := r::text;`)));
/** Without this run's tag, and the tank jobs' names without their mark and number. */
const plain = (name) => name.replace(` ${TAG}`, '').replace(/^\[FB\] (Field \w|P\d).*$/, '$1');
const says = (season) => report(season).map((r) => `${plain(r.customer_name)} ${plain(r.field_name)} ${Number(r.total_acres_applied.toFixed(4))}`).join(', ');
const money = (season) => { const r = report(season); return [r.reduce((s, x) => s + x.revenue_cents, 0), r.reduce((s, x) => s + x.cost_cents, 0)].join(' '); };
const billed = (season) => scalar(`SELECT concat_ws(' ', sum(total_amount_cents), sum(COALESCE(total_cost_cents, 0))) FROM public.invoices WHERE season = ${season} AND invoice_type = 'field_application' AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL;`);
let PRODUCT;
/** What invoice_field_job saves for each field of a payer. The report reads all but the name and product_acres. */
const FIELD_KEYS = ['acres number', 'application_acres number', 'field_id string', 'field_name string', 'product_acres number'];
/** Fails unless every payer and field of these saved bills has the app's keys. Gives how many fields it looked at. */
function asTheAppSaves(where) {
  const payers = JSON.parse(scalar(`SELECT COALESCE(jsonb_agg(p.value), '[]') FROM public.field_job_billings b JOIN public.jobs j ON j.id = b.job_id CROSS JOIN LATERAL jsonb_array_elements(b.basis -> 'payers') p WHERE ${where};`));
  for (const p of payers) {
    assert.equal(typeof p.customer_id, 'string');
    assert.ok(p.fields.length > 0);
    for (const f of p.fields) assert.deepEqual(Object.entries(f).map(([k, v]) => `${k} ${typeof v}`).sort(), FIELD_KEYS);
  }
  return payers.flatMap((p) => p.fields).length;
}

try {
  prepareDatabase();
  let tools;
  await prove({ H, say, CASES: TOOL_CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true, afterApply: () => replay({ stopBefore: `${STEM}.sql` }), extra: (t) => { tools = t; } });
  assert.ok(TOOL_CASES.every((c) => c.pass));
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

  /** Each case has a season of its own: what the report says before, and after. `perAcre`: a farm's margin per acre, given by hand where its margin
   *  over its acres does not say it: one of its bills shows no acres there, or the acres repeat. */
  const cases = {};
  const add = (name, season, before, after, perAcre = {}) => { cases[name] = { season, before, after, perAcre }; };
  const none = (...farms) => farms.map((f) => `${f} (unassigned field) 0`).join(', ');

  posted(transfer(sprayedJob(MILLER, ALL, 2101)));
  add('Transfer to Invoice, two payers', 2101, none('Miller', 'Olson'), 'Miller North Eighty 45.06, Miller South Forty 41.2, Olson North Eighty 30.04, Olson Olson East 63.8');
  posted(transfer(sprayedJob(OLSON, { [SOUTH]: 12.55 }, 2102)));
  add('Transfer to Invoice, the only payer is not the job customer', 2102, none('Miller'), 'Miller South Forty 12.55');
  posted(split(sprayedJob(MILLER, TWO, 2103), TWO), 'paid');
  add('Split Billing of a job', 2103, 'Miller North Eighty 17.6508, Miller South Forty 33.1492, Olson North Eighty 2.8492, Olson South Forty 5.3508', 'Miller North Eighty 12.3, Miller South Forty 38.5, Olson North Eighty 8.2');
  // The same two jobs, posted by the app's own function.
  for (const [season, like, job] of [[2141, 'Transfer to Invoice, two payers', () => transfer(sprayedJob(MILLER, ALL, 2141))], [2142, 'Split Billing of a job', () => split(sprayedJob(MILLER, TWO, 2142), TWO)]]) {
    postedByTheApp(job());
    add(`${like}, posted by the app`, season, cases[like].before, cases[like].after);
  }
  // The split saved on the fields changes after billing: the bill's own does not.
  const later = posted(transfer(sprayedJob(MILLER, { [NORTH]: 10 }, 2104)));
  add('payers changed on the field after billing', 2104, none('Miller', 'Olson'), 'Miller North Eighty 6, Olson North Eighty 4');
  // One field at 0 acres: not billed, so not in the report.
  posted(transfer(sprayedJob(MILLER, { [SOUTH]: 20, [EAST]: 0 }, 2105)));
  add('a field sprayed 0 acres', 2105, none('Miller'), 'Miller South Forty 20');

  /** The part of a saved tank bill the report reads, in the app's shape. `payers`: [[farm, { field: acres }]], each paying chemical and spraying. */
  const savedBasis = (payers) => JSON.stringify({ payers: payers.map(([customer_id, fields]) => ({ customer_id, fields: Object.entries(fields).map(([field_id, acres]) => ({ field_id, acres, product_acres: acres, application_acres: acres, field_name: NAMES[field_id] ?? 'gone' })) })) });
  /** Miller's posted bill of a tank job, written by hand for what the app cannot make. The job's plan is 100 acres of South Forty, so a report
   *  that read the plan would say so. */
  function tankBill(season, fields, returned = false) {
    made += 1;
    const job = randomUUID(), invoice = randomUUID();
    seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, season, invoice_id)
        VALUES ('${job}', 'FPN-${TAG}-${made}', '${MILLER}', ${TODAY}, 'invoiced', '${USERS.admin}', 100, 'batch', ${season}, '${invoice}');
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${SOUTH}', 100, 0);
      INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${job}', '${SOUTH}', '${MILLER}', 100, true);
      INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, season, created_by, posted_at, posted_by, total_amount_cents, total_cost_cents, job_id)
        VALUES ('${invoice}', 'FPN-${TAG}-${made}', '${MILLER}', 'field_application', 'posted', ${season}, '${USERS.admin}', now(), '${USERS.admin}', 5000, 101, '${job}');
      INSERT INTO public.invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents)
        VALUES ('${invoice}', '${MILLER}', 'x', 100, ${Object.values(fields).reduce((s, a) => s + a, 0)}, 5000);
      INSERT INTO public.field_job_billings (job_id, invoice_group_id, invoice_ids, first_spray_day, total_cents, basis, billed_by, idempotency_key, request_fingerprint${returned ? ', returned_by, returned_at, return_reason, return_key, return_fingerprint, return_result' : ''})
        VALUES ('${job}', gen_random_uuid(), ARRAY['${invoice}']::uuid[], ${TODAY}, 5000, '${savedBasis([[MILLER, fields]])}'::jsonb, '${USERS.admin}', 'fpn-b-${job}', 'x'${returned ? `, '${USERS.admin}', now(), 'wrong', 'fpn-r-${job}', 'x', '{}'` : ''});`);
    return job;
  }

  // ── Tank jobs billed by the app: crew's tanks and passes, closed, invoice_field_job, posted. ──
  const { P1, P2, SOLE, XLINE, SVC, mkJob, tank, pass, close, spray } = tools;
  const perform = (statement) => ok(attempt(USERS.admin, `${asUser(`PERFORM ${statement};`)} v := 'done';`, { commit: true }));
  const key = () => `fpn-${randomUUID()}`;
  call(USERS.admin, `public.set_field_billing_start_date('2026-01-01', ${scalar("SELECT COALESCE((SELECT quote_literal(updated_at) || '::timestamptz' FROM public.app_settings WHERE setting_key = 'field_billing_start_date'), 'NULL');")}, '${key()}')`);
  const shown = (J) => JSON.parse(call(USERS.admin, `public.get_field_job_invoices('${J.job}')`));
  const bill = (J, season) => {
    seedSql(`UPDATE public.jobs SET season = ${season} WHERE id = '${J.job}';`);
    const { ready, state, reasons } = JSON.parse(call(USERS.admin, `public.preview_field_job_invoices('${J.job}')`));
    assert.ok(ready, JSON.stringify(reasons));
    call(USERS.admin, `public.invoice_field_job('${J.job}', '${state}', NULL, '${key()}')`);
    return J;
  };
  /** One invoice is posted by itself, several as a set, each with the version on the screen. */
  const post = (J) => {
    const { set } = shown(J), versions = JSON.parse(scalar(`SELECT jsonb_object_agg(id, public._invoice_post_version(id)) FROM public.invoices WHERE id IN ('${set.invoices.map((i) => i.invoice_id).join("','")}');`));
    const [one, another] = Object.entries(versions);
    perform(another ? `public.post_invoice_group('${set.invoice_group_id}', '${USERS.admin}', '${JSON.stringify(versions)}'::jsonb, '${key()}')` : `public.post_invoice('${one[0]}', '${one[1]}', '${key()}')`);
    return J;
  };
  const sendBack = (J) => { const { set } = shown(J); call(USERS.admin, `public.return_field_job_invoices('${J.job}', '${set.invoice_group_id}', '${set.group_state}', 'wrong tank amount', '${key()}')`); };

  // One payer, two fields: one planned at 45 acres and sprayed on 40, one added in the cab.
  const added = mkJob({ fields: [{ acres: 1, split: SOLE }, { acres: 25, split: SOLE }], recipe: [] }).fields[1];
  const onePayer = mkJob({ fields: [{ acres: 45, split: SOLE }], recipe: [XLINE], service: SVC });
  const load = tank(onePayer, [{ product: XLINE.product, amount: 15.625, line: onePayer.lines[0] }], { acres: 62.5 });
  pass(onePayer, onePayer.fields[0], [[load, 40]]); pass(onePayer, added, [[load, 22.5]]); close(onePayer);
  post(bill(onePayer, 2130));
  add('the app\'s tank bill, one payer, a field added in the cab', 2130, none('P1'), 'P1 Field A 40, P1 Field B 22.5');
  // P2 pays only the chemical on field A and P1 only its spraying; field B is all P1's; they share field C 60 to 40. 130 acres in all.
  const share = (shares) => [{ from: '2026-01-01', shares }];
  const shareJob = () => { const J = mkJob({ fields: [{ acres: 61, split: share({ [P1]: [0, 100], [P2]: [100, 0] }) }, { acres: 30, split: SOLE }, { acres: 40, split: share({ [P1]: 60, [P2]: 40 }) }], recipe: [XLINE], service: SVC }); spray(J, [60, 30, 40]); return J; };
  const twoPayers = post(bill(shareJob(), 2131));
  const SHARED = 'P1 Field A 60, P1 Field B 30, P1 Field C 24, P2 Field A 0, P2 Field C 16';
  add('the app\'s tank bills, one pays the chemical and another the spraying', 2131, none('P1', 'P2'), SHARED);
  // The same, and the bill with the spraying voided: the field's acres are on the chemical's bill.
  const oneVoided = post(bill(shareJob(), 2132));
  perform(`public.void_invoice('${shown(oneVoided).set.invoices.find((i) => i.customer_id === P1).invoice_id}', 'wrong', '${key()}')`);
  add('the app\'s tank bills, the one with the spraying voided', 2132, none('P2'), 'P2 Field A 60, P2 Field C 16');
  // Nobody is billed for the spraying: the acres are the chemical's.
  const onlyChemical = mkJob({ fields: [{ acres: 50, split: SOLE }], recipe: [XLINE] });
  spray(onlyChemical, [50]); post(bill(onlyChemical, 2133));
  add('the app\'s tank bill with only chemical', 2133, none('P1'), 'P1 Field A 50');
  // P2 pays only the chemical of 100 acres on one job, 600 dollars of margin and 0 acres, and all of another job on that field: 400 dollars on 100 acres.
  const chemicalFirst = mkJob({ fields: [{ acres: 100, split: share({ [P1]: [0, 100], [P2]: [100, 0] }) }], recipe: [XLINE], service: SVC });
  spray(chemicalFirst, [100]); post(bill(chemicalFirst, 2135));
  seedSql(`INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${chemicalFirst.fields[0]}', '${P2}', 100, true);`);
  const allOfIt = posted(transfer(sprayedJob(P2, { [chemicalFirst.fields[0]]: 100 }, 2135)));
  seedSql(`UPDATE public.invoices SET total_amount_cents = 60000, total_cost_cents = 0 WHERE job_id = '${chemicalFirst.job}' AND customer_id = '${P2}';
    UPDATE public.invoices SET total_amount_cents = 50000, total_cost_cents = 10000 WHERE job_id = '${allOfIt}';`);
  add('only the chemical on one job and everything on a later one', 2135, none('P1', 'P2'), 'P1 Field A 100, P2 Field A 100', { P2: 400 });
  // The bill with the spraying has other acres than its fields, so it stays as it was: the field's acres are on the chemical's bill.
  const notCertain = post(bill(shareJob(), 2136));
  const wrongShare = (job, customer, change) => seedSql(`UPDATE public.invoice_shares SET ${change} WHERE invoice_id IN (SELECT id FROM public.invoices WHERE job_id = '${job}' AND customer_id = '${customer}');`);
  wrongShare(notCertain.job, P1, 'acres = acres + 5');
  add('the app\'s tank bills, the one with the spraying not certain', 2136, none('P1', 'P2'), 'P1 (unassigned field) 0, P2 Field A 60, P2 Field C 16');
  // The payer row of an invoice names another farm than the invoice does.
  const otherName = mkJob({ fields: [{ acres: 50, split: SOLE }], recipe: [XLINE], service: SVC });
  spray(otherName, [50]); post(bill(otherName, 2140)); wrongShare(otherName.job, P1, `customer_id = '${P2}'`);
  add('a tank bill whose payer row names another farm', 2140, none('P2'), none('P2'));
  const REAL = `b.job_id IN ('${[onePayer, twoPayers, oneVoided, onlyChemical, chemicalFirst, notCertain, otherName].map((J) => J.job).join("','")}')`;

  // Three payers of 33.33 each: Split Billing stretches them to a third.
  const [A, B, C] = ['Thirds A', 'Thirds B', 'Thirds C'].map(farm);
  const SECTION = field(A, 'Section', [[A, 33.33], [B, 33.33], [C, 33.33]]);
  posted(split(sprayedJob(A, { [SECTION]: 600, [EAST]: 40 }, 2121), { [SECTION]: 600, [EAST]: 40 }));
  add('Split Billing with three payers of 33.33', 2121, `Olson Olson East 2.5, Olson Section 37.5, ${['A', 'B', 'C'].map((n) => `Thirds ${n} Olson East 12.5, Thirds ${n} Section 187.5`).join(', ')}`,
    `Olson Olson East 40, ${['A', 'B', 'C'].map((n) => `Thirds ${n} Section 200`).join(', ')}`);
  // The same three on fields of 200 and 400 acres, each with 600 dollars of margin: 3 dollars per acre on both, 66.666666666666666667 acres or not.
  const [SMALLER, LARGER] = ['Field of 200', 'Field of 400'].map((name) => field(A, name, [[A, 33.33], [B, 33.33], [C, 33.33]]));
  const thirds = posted(split(sprayedJob(A, { [SMALLER]: 200, [LARGER]: 400 }, 2143), { [SMALLER]: 200, [LARGER]: 400 }));
  seedSql(`UPDATE public.invoices SET total_amount_cents = 60000, total_cost_cents = 0 WHERE job_id = '${thirds}';`);
  const onBoth = ['A', 'B', 'C'].map((n) => `Thirds ${n} Field of 200 66.6667, Thirds ${n} Field of 400 133.3333`).join(', ');
  add('Split Billing with three payers of 33.33 on two fields', 2143, onBoth, onBoth, { 'Thirds A': 300, 'Thirds B': 300, 'Thirds C': 300 });
  // Six fields of 10.0049 acres and one of 40: Miller's bill says 60.03, and Split Billing keeps 10.00 for each field.
  const SIX = [1, 2, 3, 4, 5, 6].map((n) => field(MILLER, `Six ${n}`)), small = { ...Object.fromEntries(SIX.map((f) => [f, 10.0049])), [EAST]: 40 };
  const sixes = (farmName, acres) => SIX.map((_, i) => `${farmName} Six ${i + 1} ${acres}`).join(', ');
  const rounded = posted(split(sprayedJob(MILLER, small, 2137), small));
  assert.equal(scalar(`SELECT (SELECT string_agg(s.acres::text, ' ' ORDER BY i.customer_id = '${OLSON}') FROM public.invoices i JOIN public.invoice_shares s ON s.invoice_id = i.id WHERE i.job_id = '${rounded}') || ', rows ' || sum(l.applied_acres) FILTER (WHERE l.field_id <> '${EAST}') FROM public.field_app_locations l WHERE l.job_id = '${rounded}';`), '60.03 40.00, rows 60.00');
  add('Split Billing of six fields of 10.0049 acres', 2137, `Miller Olson East 24.012, ${sixes('Miller', 6.003)}, Olson Olson East 16, ${sixes('Olson', 4)}`, `${sixes('Miller', 10.005)}, Olson Olson East 40`);
  // The payer row of one of two invoices names another farm than the invoice does: that one stays as it was.
  wrongShare(posted(split(sprayedJob(MILLER, TWO, 2138), TWO)), MILLER, `customer_id = '${A}'`);
  add('Split Billing, one payer row names another farm', 2138, cases['Split Billing of a job'].before, 'Miller North Eighty 17.6508, Miller South Forty 33.1492, Olson North Eighty 8.2');
  wrongShare(posted(transfer(sprayedJob(MILLER, ALL, 2139))), MILLER, `customer_id = '${A}'`);
  add('Transfer to Invoice, one payer row names another farm', 2139, none('Olson', 'Thirds A'), 'Olson North Eighty 30.04, Olson Olson East 63.8, Thirds A (unassigned field) 0');
  // Of two farms' bills one is not posted, and of another two one is voided: the other keeps its own fields.
  const half = posted(transfer(sprayedJob(MILLER, ALL, 2122)));
  seedSql(`UPDATE public.invoices SET status = 'unposted', posted_at = NULL, posted_by = NULL WHERE job_id = '${half}' AND customer_id = '${OLSON}';`);
  add('one of two bills not posted', 2122, none('Miller'), 'Miller North Eighty 45.06, Miller South Forty 41.2');
  const voided = posted(transfer(sprayedJob(MILLER, ALL, 2123)));
  seedSql(`UPDATE public.invoices SET status = 'voided' WHERE job_id = '${voided}' AND customer_id = '${OLSON}';`);
  add('one of two bills voided', 2123, none('Miller'), 'Miller North Eighty 45.06, Miller South Forty 41.2');

  // What is not certain stays as it was.
  const same = (name, season, text) => add(name, season, text, text);
  tankBill(2107, { [NORTH]: 45, [randomUUID()]: 5 });
  same('a tank bill with work on a field not in the list', 2107, none('Miller'));
  tankBill(2108, { [NORTH]: 45 }, true);
  same('a tank bill taken back, its invoice still posted', 2108, none('Miller'));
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
  const tankOwn = tankBill(2117, { [NORTH]: 45 });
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

  // The bills written by hand have what the app saves for each payer and field, and one payer's invoice has no group there either.
  const [realFields, handFields] = [asTheAppSaves(REAL), asTheAppSaves(`NOT ${REAL}`)];
  assert.deepEqual([realFields, handFields], [21, 4]);
  assert.equal(scalar(`SELECT string_agg(CASE WHEN i.invoice_group_id IS NULL THEN 'none' WHEN i.invoice_group_id = b.invoice_group_id THEN 'the set' ELSE 'other' END, ', ' ORDER BY b.billed_at) FROM public.field_job_billings b JOIN public.invoices i ON i.id = ANY (b.invoice_ids) WHERE ${REAL};`),
    'none, the set, the set, the set, the set, none, the set, the set, the set, the set, none');
  say(`[shape] every payer's field saved by the app (${realFields}) and by hand (${handFields}) has the same keys: ${FIELD_KEYS.join(', ')}`);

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
        assert.equal(r.margin_per_acre_cents, c.perAcre[plain(r.customer_name)] ?? (r.total_acres_applied === 0 ? 0 : Math.trunc(r.margin_cents / r.total_acres_applied)), `margin per acre: ${name}`);
      }
    }
  };
  right();
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  // Each farm's own money and cost too, on each case: what its invoices say.
  const farmMoney = (season) => {
    const byFarm = {};
    for (const r of report(season)) { const [cents, cost] = byFarm[r.customer_id] ?? [0, 0]; byFarm[r.customer_id] = [cents + r.revenue_cents, cost + r.cost_cents]; }
    assert.deepEqual(byFarm, JSON.parse(scalar(`SELECT COALESCE(jsonb_object_agg(customer_id, jsonb_build_array(cents, cost)), '{}') FROM (SELECT customer_id, sum(total_amount_cents) AS cents, sum(COALESCE(total_cost_cents, 0)) AS cost FROM public.invoices WHERE season = ${season} AND status IN ('posted', 'paid') AND deleted_at IS NULL GROUP BY 1) x;`)));
    return Object.values(byFarm).map(([cents, cost]) => `${cents} (cost ${cost})`).join(' + ');
  };
  // Not where a payer row names another farm than its invoice: unassigned money follows that row, as before.
  for (const { season } of Object.values(cases).filter((c) => ![2112, 2139, 2140].includes(c.season))) farmMoney(season);
  for (const [name, c] of Object.entries(cases)) say(`[after] ${name}: ${c.before === c.after ? 'unchanged, ' : ''}${c.after}`);
  const P2row = report(2135).find((r) => plain(r.customer_name) === 'P2');
  say(`[margin] P2's row of season 2135: ${P2row.revenue_cents} less ${P2row.cost_cents} is ${P2row.margin_cents} cents, and ${P2row.margin_per_acre_cents} cents per acre on ${P2row.total_acres_applied} acres`);
  say(`[margin] three payers of 33.33 on two fields, cents per acre: ${report(2143).map((r) => `${plain(r.field_name)} ${r.margin_per_acre_cents}`).join(', ')}`);
  assert.deepEqual([money(2141), money(2142)], [money(2101), money(2103)]);
  say(`[posted by the app] the same report as with the status written: ${says(2141)} | ${says(2142)}`);
  for (const season of [2130, 2131, 2132, 2133]) say(`[after] money of season ${season}, farm by farm as on its invoices: ${farmMoney(season)}`);

  // A set in the report, then unposted and sent back: gone. Billed again: there once, though the job now has two saved bills.
  const sent = post(bill(shareJob(), 2134));
  assert.equal(says(2134), SHARED);
  call(USERS.admin, `public.unpost_invoice_group('${shown(sent).set.invoice_group_id}', '${USERS.admin}', '${key()}')`);
  sendBack(sent);
  assert.equal(says(2134), '');
  post(bill(sent, 2134));
  assert.equal(says(2134), SHARED);
  assert.equal(money(2134), billed(2134));
  say(`[sent back] the app's set was in the report, was gone once sent back, and is there once after billing again: ${farmMoney(2134)}; saved bills of that job ${scalar(`SELECT count(*) || ', taken back ' || count(returned_at) FROM public.field_job_billings WHERE job_id = '${sent.job}';`)}`);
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
      SELECT job, grp, ARRAY[a, b], ${TODAY}, 11541, '${savedBasis([[MILLER, { [SOUTH]: 40, [NORTH]: 12 }], [OLSON, { [NORTH]: 8 }]])}'::jsonb || jsonb_build_object('shared_from', (SELECT string_agg(md5(n::text || k), '') FROM generate_series(1, 125) k)),
        '${USERS.admin}'::uuid, 'fpb-' || job, 'x' FROM big WHERE n % 4 = 3;`);
  assert.equal(asTheAppSaves('j.season = 2120'), 3000);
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
  say('[undo] the old report is back byte for byte with its owner, settings and grants; it applies again');
  say('\nFIELD_PROFITABILITY_NAMES_FIELDS_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
