#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270508170000_farm_own_spray_rate: on a tank job each farm pays its own spray rate.
 * Contract: docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md, "Each farm's own spray rate". The codes in the case names are its rules.
 *
 *   node scripts/smoke/prove-farm-own-spray-rate-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container. Sprays and closes invented tank jobs
 * with the app's own functions, bills them on the version before (rolled back: the old amounts show), applies the file and bills them again.
 * Then the undo, which must put back every function in the database, and a second apply. Every expected amount is worked out by hand from the
 * contract's rules and written here in cents. UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 runs it in a container already built that
 * far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-farm-rate-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270508170000_farm_own_spray_rate';
const { admin: ADMIN, applicator: APP, rep: REP } = USERS;
const TAG = randomUUID().slice(0, 8);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/FARM_RATE_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
let undoSaid = '';
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); undoSaid = r.stderr; return r.status === 0 ? 'done' : tail(r); };
/** Body, mode, settings, owner, grants, arguments with defaults and result of every function in the database. */
const functions = () => scalar(`SELECT count(*) || ' ' || md5(string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proisstrict, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)), ' / ' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace;`);
let checks = 0;
const same = (name, got, want) => { assert.equal(got, want, name); checks += 1; console.log(`PASS ${name}: ${want}`); };

const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const words = (raw) => raw.split('|').slice(1).join('|');
const call = (uid, expression) => JSON.parse(ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit: true })));
const read = (uid, expression) => JSON.parse(ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`)));
const ago = (days) => scalar(`SELECT (now() AT TIME ZONE 'America/Chicago')::date - ${days};`);

// ── Invented farms: Oak is the job's customer, all on price level 1. ─────────────────────────────────────────────────────────────────
const farmId = (n) => `fb${n}00000-0000-4000-8000-${TAG}0000`;
const [OAK, ELM, ASH] = [1, 2, 3].map(farmId);
const nameOf = { [OAK]: 'Oak', [ELM]: 'Elm', [ASH]: 'Ash' };
const [RIG, PRODUCT] = [randomUUID(), randomUUID()];
const SPLIT = `'{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${REP}","percentage":100}]}'::jsonb`;
/** A service with its standard rate and cost, and farms' own rates, in cents an acre, for 2026 (the jobs' season) unless a year is given. */
function service(standard, own = {}, { cost = 500 } = {}) {
  const id = randomUUID();
  seedSql(`INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, bills_customer) VALUES ('${id}', 'Spraying ${id.slice(0, 8)}', ${standard}, ${cost}, true, true);
    ${Object.entries(own).map(([farm, rate]) => setRate(id, farm, rate)).join('\n')}`);
  return id;
}
const setRate = (id, farm, rate, season = 2026) => `INSERT INTO public.customer_application_rates (customer_id, application_service_id, rate_per_acre_cents, season) VALUES ('${farm}', '${id}', ${rate}, ${season})
  ON CONFLICT (customer_id, application_service_id, season) DO UPDATE SET rate_per_acre_cents = excluded.rate_per_acre_cents;`;

let made = 0;
/** A tank job mixed, sprayed 10 days ago and closed. fields: [{ acres, pays: { farm: percent } }]. Each acre takes a tenth of a gallon at 30.00. */
function job(serviceId, fields, { customer = OAK, season = 2026 } = {}) {
  made += 1;
  const [id, load, chem] = [randomUUID(), randomUUID(), randomUUID()]; const spots = fields.map(() => randomUUID()); const total = fields.reduce((s, f) => s + f.acres, 0);
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ${fields.map((f, i) => `('${spots[i]}', '${Object.keys(f.pays)[0]}', 'Field ${made}-${i + 1}', ${f.acres}, true, 'IA')`).join(', ')};
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, created_at, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, season, stock_path, application_service_id, commission_split)
      VALUES ('${id}', 'FR-${TAG}-${made}', '${customer}', '${ago(10)}', 'scheduled', '${ADMIN}', now() - interval '30 days', '${APP}', '${RIG}', ${total}, 10, ${season}, 'batch', '${serviceId}', ${SPLIT});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${fields.map((f, i) => `('${id}', '${spots[i]}', ${f.acres}, ${i})`).join(', ')};
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied, warehouse)
      VALUES ('${chem}', '${id}', '${PRODUCT}', ${total / 10}, 'gal', 0.1, 'gal', 3000, 500, 0, false, 'Main Warehouse');
    ${fields.map((f, i) => { const version = randomUUID(); return `INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES ('${version}', '${spots[i]}', 1, '2026-01-01');
      ${Object.entries(f.pays).map(([farm, pct]) => `INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) VALUES ('${version}', '${farm}', ${pct * 1e6}, ${(f.sprayPays?.[farm] ?? pct) * 1e6});`).join('\n')}
      ${Object.entries(f.jobSplit ?? {}).map(([farm, pct]) => `INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct) VALUES ('${id}', '${spots[i]}', '${farm}', ${pct});`).join('\n')}`; }).join('\n')}`);
  call(ADMIN, `public.confirm_field_load('${load}'::uuid, '${RIG}'::uuid, '[UNDO] Applicator', ${total * 10 + 100}, 0, 0, 'ran_dry', ARRAY['${id}'::uuid],
    '[{"product_id":"${PRODUCT}","amount":${total / 10},"unit":"gal","job_id":"${id}","job_chemical_id":"${chem}"}]'::jsonb, 'fr-mix-${load}')`);
  const revision = scalar(`SELECT current_revision_id FROM public.field_loads WHERE id = '${load}';`); const at = `${ago(10)}T09:00:00-06:00`;
  fields.forEach((f, i) => call(APP, `public.save_field_work_pass('${id}'::uuid, ${q(JSON.stringify({ applicator_id: APP, vehicle_id: RIG, field_id: spots[i], start_at: at, end_at: at, crew_member_ids: [], rup_values: [],
    segments: [{ load_id: load, sprayed_revision_id: revision, observed_revision_id: revision, applied_acres: f.acres }] }))}::jsonb, NULL, NULL, NULL, 'fr-pass-${randomUUID()}')`));
  call(ADMIN, `public.close_field_job('${id}'::uuid, 'fr-close-${id}')`);
  return { id, spots };
}
/** The preview as the browser gets it: a read-only transaction. */
function preview(J, uid = ADMIN) {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN READ ONLY; ${claims(uid)}
      SET LOCAL ROLE authenticated; SELECT 'ANSWER|' || public.preview_field_job_invoices('${J.id}'::uuid)::text; ROLLBACK;`, allowFailure: true });
  const m = /ANSWER\|([^\n]*)/.exec(r.stdout); assert.ok(m, r.stderr); return JSON.parse(m[1]);
}
/** Bills a job as this person; keep = commit it. Answers "Oak 60 x 800 = 48000, ..." for the spraying on each invoice, or the refusal. Every invoice must add up. */
function bill(J, { uid = ADMIN, reason = null, keep = false, state = null, whole = false } = {}) {
  const strip = "- ARRAY['id','invoice_id','invoice_number','invoice_group_id','created_at','updated_at','idempotency_key','row_version']";
  const raw = attempt(uid, `${asUser(`t := ${state ? q(state) : `public.preview_field_job_invoices('${J.id}'::uuid)->>'state'`}; r := public.invoice_field_job('${J.id}'::uuid, t, ${reason ? q(reason) : 'NULL'}, 'fr-b-${randomUUID()}');`)}
    v := (SELECT COALESCE(jsonb_agg(to_jsonb(i) ${strip} || jsonb_build_object('items', (SELECT jsonb_agg(to_jsonb(x) ${strip} ORDER BY x.sort_order) FROM public.invoice_items x WHERE x.invoice_id = i.id),
        'shares', (SELECT jsonb_agg(to_jsonb(x) ${strip} ORDER BY x.sort_order) FROM public.invoice_shares x WHERE x.invoice_id = i.id),
        'paid', (SELECT jsonb_agg(to_jsonb(x) ${strip} ORDER BY x.recipient) FROM public.commissions x WHERE x.invoice_id = i.id)) ORDER BY i.customer_id), '[]'::jsonb)
      FROM public.invoices i WHERE i.job_id = '${J.id}' AND i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL)::text;`, { commit: keep });
  if (!raw.startsWith('ok|')) return words(raw);
  const invoices = JSON.parse(raw.slice(3)); const sum = (xs) => xs.reduce((s, x) => s + x, 0);
  for (const i of invoices) {
    assert.equal(sum(i.items.map((l) => l.extended_cents)), i.total_amount_cents, 'the lines are the total');
    assert.equal(sum(i.shares.map((s) => s.amount_cents)), i.total_amount_cents, 'the share row is the total');
    assert.equal(sum(i.items.map((l) => (l.is_application_fee ? l.cost_cents : Math.round((l.cost_cents * Math.round(l.quantity * 10000)) / 10000)))), i.total_cost_cents, 'the lines are the cost');
  }
  return whole ? JSON.stringify(invoices) : spray(invoices.flatMap((i) => i.items.filter((l) => l.is_application_fee).map((l) => [i.customer_id, l.quantity, l.unit_price_cents, l.extended_cents])));
}
const spray = (rows) => rows.sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([farm, acres, rate, cents]) => `${nameOf[farm]} ${Number(acres)} x ${rate} = ${cents}`).join(', ');
const shown = (p) => spray(p.payers.flatMap((y) => y.lines.filter((l) => l.kind === 'service').map((l) => [y.customer_id, l.quantity, l.unit_price_cents, l.amount_cents])));
const line = (p) => { const l = p.lines.find((x) => x.kind === 'service'); return `${l.unit_price_cents} ${l.amount_cents} ${l.price_source} ${l.one_price}`; };
const asks = (p) => p.reasons.map((r) => [r.code, ...(r.payers ?? []).map((n) => n.split(' ')[0])].join(' ')).join(', ') || 'ready';
const setOffice = (J, value, from = null) => call(ADMIN, `public.choose_field_job_billing('${J.id}'::uuid, ${q(preview(J).state)}, 'service_rate', NULL, '${value}', ${value === 'auto' || from ? 'NULL' : "'agreed rate'"}, 'fr-p-${randomUUID()}', ${from ? q(from) : 'NULL'})`);
const billed = (J) => read(ADMIN, `public.get_field_job_invoices('${J.id}'::uuid)`);
const usage = (J) => { const u = JSON.parse(scalar(`SELECT public._field_job_usage_changed(id) FROM public.field_job_billings WHERE job_id = '${J.id}' ORDER BY billed_at DESC LIMIT 1;`));
  return `${u.changed} ${u.payers.map((p) => `${nameOf[p.customer_id]} ${p.billed_cents} to ${p.now_cents}`).join(', ')}${u.unknown.map((x) => ` unknown ${x.why}`).join('')}`.trim(); };
/** Who pays for the second field changes after the job is billed: half Elm, half Ash. */
const ashJoins = (J) => seedSql(`UPDATE public.field_billing_split_payers SET product_share_micro_pct = 50000000, application_share_micro_pct = 50000000 WHERE version_id = (SELECT id FROM public.field_billing_split_versions WHERE field_id = '${J.spots[1]}');
  INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) SELECT id, '${ASH}', 50000000, 50000000 FROM public.field_billing_split_versions WHERE field_id = '${J.spots[1]}';`);
const HALVES = [{ acres: 60, pays: { [OAK]: 100 } }, { acres: 40, pays: { [ELM]: 100 } }];

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  const wasFunctions = functions();
  seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active, default_commission_split) VALUES ${[OAK, ELM, ASH].map((id) => `('${id}', '${nameOf[id]} Farm ${TAG}', 1, true, ${SPLIT})`).join(', ')};
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${RIG}', 'Rig ${TAG}', 'ground', 'active');
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, epa_registration)
      VALUES ('${PRODUCT}', 'Mix ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 30, 27, 24, 1, true, 'EPA-FR');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 100000, 0, 0);
    UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
    UPDATE public.app_settings SET setting_value = '2026-01-01' WHERE setting_key = 'field_billing_start_date';`);

  // ── Jobs sprayed on the version before. Mason's example: Oak's job, Oak 8.00 an acre, Elm 9.50, 40 acres of Elm's. ──────────────────
  const S = service(1100, { [OAK]: 800, [ELM]: 950 });
  const J = job(S, HALVES);
  const SAME = 'Oak 60 x 800 = 48000, Elm 40 x 800 = 32000', OWN = 'Oak 60 x 800 = 48000, Elm 40 x 950 = 38000';
  same('before: Elm pays Oak\'s rate', `${shown(preview(J))} | ${bill(J)}`, `${SAME} | ${SAME}`);
  // S5: everyone at one rate is billed as before, every column. Odd acres and shares; one farm alone; a rate the office typed.
  const flat = service(875); const [odd, alone, typedBefore] = [job(flat, [{ acres: 51.3, pays: { [OAK]: 100 } }, { acres: 110.7, pays: { [OAK]: 33.34, [ELM]: 66.66 } }, { acres: 23.1, pays: { [ASH]: 100 } }]), job(S, [{ acres: 33.3, pays: { [OAK]: 100 } }]), job(S, HALVES)];
  setOffice(typedBefore, '825');
  const unchanged = () => [odd, alone, typedBefore].map((x) => bill(x, { whole: true })); const wasBills = unchanged();
  assert.ok(wasBills.every((b) => b.startsWith('[{')), wasBills.join('\n'));
  // S6: billed on the version before and kept.
  const old = job(S, HALVES); same('before: billed and kept', bill(old, { keep: true }), SAME); const wasOld = JSON.stringify(billed(old));

  same('apply', apply(), 'applied');
  const newFunctions = functions();

  // S1, S2. Each farm at its own rate, in the preview and on the invoices; the job's line says so.
  same('S1: each farm pays its own rate', `${shown(preview(J))} | ${bill(J)}`, `${OWN} | ${OWN}`);
  same('S1: the job\'s line has no one rate', line(preview(J)), 'null 86000 null false');
  same('S1: as a sales rep', bill(J, { uid: REP }), OWN);
  {
    // Each farm is billed what the sharing gives it when the whole job is at its rate, so the job customer keeps its odd cents.
    const shared = [{ acres: 10.1, pays: { [OAK]: 33.33, [ELM]: 66.67 } }];
    const alone = { [OAK]: bill(job(service(800), shared)).split(', ')[0], [ELM]: bill(job(service(950), shared)).split(', ')[1] };
    same('S1: on a split field, each to the cent as if all were at its rate', bill(job(S, shared)), `${alone[OAK]}, ${alone[ELM]}`);
    same('S1: and those cents', `${alone[OAK]}, ${alone[ELM]}`, 'Oak 3.3663 x 800 = 2694, Elm 6.7337 x 950 = 6396');
    // Three farms on one field of 10 acres: 3.334 x 8.00, 3.333 x 9.50 and 3.333 x 11.00.
    same('S1: three farms on one field', bill(job(S, [{ acres: 10, pays: { [OAK]: 33.34, [ELM]: 33.33, [ASH]: 33.33 } }])), 'Oak 3.334 x 800 = 2668, Elm 3.333 x 950 = 3166, Ash 3.333 x 1100 = 3666');
  }
  same('S2: a farm with no rate of its own pays the standard rate', bill(job(S, [{ acres: 60, pays: { [OAK]: 100 } }, { acres: 40, pays: { [ASH]: 100 } }])), 'Oak 60 x 800 = 48000, Ash 40 x 1100 = 44000');
  same('S2: Elm alone pays for all of Oak\'s job, and the line has Elm\'s rate', (() => { const K = job(S, [{ acres: 40, pays: { [ELM]: 100 } }]); return `${line(preview(K))} | ${bill(K)}`; })(), '950 38000 null true | Elm 40 x 950 = 38000');
  {
    // The job customer's rate is the first spray day's; another farm's is the season's when it is billed. Last season's is never read.
    const T = service(1100, { [OAK]: 800, [ELM]: 950 }); const K = job(T, HALVES); seedSql(`${setRate(T, OAK, 850)} ${setRate(T, ELM, 975)} ${setRate(T, ASH, 700, 2025)}`);
    same('S2: rates changed after spraying', bill(K), 'Oak 60 x 800 = 48000, Elm 40 x 975 = 39000');
    same('S2: last season\'s rate is not this season\'s', bill(job(T, [{ acres: 60, pays: { [OAK]: 100 } }, { acres: 40, pays: { [ASH]: 100 } }])), 'Oak 60 x 850 = 51000, Ash 40 x 1100 = 44000');
  }
  {
    // Elm buys the product and pays none of the spraying on a field: no rate of Elm's is asked or billed.
    const T = service(0, { [OAK]: 800 }); const K = job(T, [{ acres: 60, pays: { [OAK]: 100 } }, { acres: 40, pays: { [OAK]: 0, [ELM]: 100 }, sprayPays: { [OAK]: 100, [ELM]: 0 } }]);
    same('S2: a farm that pays no spraying needs no rate', `${asks(preview(K))} | ${bill(K)}`, 'ready | Oak 100 x 800 = 80000');
  }

  // S3. The office's rate is for everybody, until it is dropped.
  same('S3: a rate the office typed before', bill(typedBefore), 'Oak 60 x 825 = 49500, Elm 40 x 825 = 33000');
  setOffice(typedBefore, 'auto'); same('S3: dropped, so each pays its own', bill(typedBefore), OWN);
  setOffice(typedBefore, '800', 'spray_day'); same('S3: the first spray day\'s rate clicked', bill(typedBefore), SAME);
  setOffice(typedBefore, 'auto');

  // S4. No usable rate for one farm is asked by name, and never billed at $0 or at another farm's.
  {
    const T = service(0, { [OAK]: 800 }); const K = job(T, HALVES); const p = preview(K);
    same('S4: Elm has no rate', `${asks(p)} | ${p.complete} | ${line(p)}`, 'SERVICE_RATE_NEEDED Elm | false | null null null false');
    assert.match(bill(K), /^FIELD_BILLING_NOT_READY/); checks += 1;
    setOffice(K, '900'); same('S4: the office sets one for the job', bill(K), 'Oak 60 x 900 = 54000, Elm 40 x 900 = 36000');
    same('S4: a rate of $0 of its own is asked too, not the standard rate', asks(preview(job(service(1100, { [OAK]: 800, [ELM]: 0 }), HALVES))), 'SERVICE_RATE_NEEDED Elm');
    const M = job(service(0, { [ELM]: 950 }), HALVES);
    same('S4: the job customer has none: asked once, as before', asks(preview(M)), 'SERVICE_RATE_NEEDED');
  }
  // Below cost is judged at each farm's own rate: 9.00 an acre is over Oak's 8.00 and under Elm's 9.50. The cost goes by acres then: 540.00 and 360.00.
  {
    const K = job(service(1100, { [OAK]: 800, [ELM]: 950 }, { cost: 900 }), HALVES);
    assert.match(bill(K), /^FIELD_BILLING_BELOW_COST/); checks += 1;
    same('S1: below cost for one farm takes a reason', bill(K, { reason: 'agreed with Oak' }), OWN);
    same('S1: the cost by acres', JSON.parse(bill(K, { reason: 'agreed with Oak', whole: true })).map((i) => i.items.find((l) => l.is_application_fee).cost_cents).join(' '), '54000 36000');
  }
  same('S1: no reason is asked when only a farm that pays no spraying has a rate below cost', bill(job(service(1100, { [OAK]: 800, [ELM]: 950 }, { cost: 900 }), [{ acres: 40, pays: { [ELM]: 100 } }])), 'Elm 40 x 950 = 38000');
  // S7. With nobody below cost it goes by acres too: 100 acres at 5.00 are 300.00 and 200.00, whatever each farm pays.
  const costs = (K, reason = null) => { const b = bill(K, { reason, whole: true }); return b.startsWith('[{') ? JSON.parse(b).map((i) => i.items.find((l) => l.is_application_fee)).map((l) => `${l.cost_cents} of ${l.extended_cents}`).join(', ') : b; };
  same('S7: each farm carries the cost of its own acres', costs(job(S, HALVES)), '30000 of 48000, 20000 of 38000');
  same('S7: on a split field of odd acres the costs are the whole cost', costs(job(S, [{ acres: 10.1, pays: { [OAK]: 33.33, [ELM]: 66.67 } }])), '1683 of 2694, 3367 of 6396');
  {
    // A quarter acre each. Elm and Ash pay exactly the cost of 5.03, Oak a cent more. The cost by acres is 125, 126 and 126; neither of the two
    // has more than 125 to carry it, Oak has room for one cent, and the last cent is on no invoice. Before, the database refused this bill.
    const T = service(503, { [OAK]: 504 }, { cost: 503 });
    same('S7: no farm\'s cost is rounded over its charge', costs(job(T, [OAK, ELM, ASH].map((farm) => ({ acres: 0.25, pays: { [farm]: 100 } })))), '126 of 126, 125 of 125, 125 of 125');
    // Oak at 4.00 is below cost and keeps its acres' share, for the typed reason. The other two are at cost and still not over their charge.
    const quarters = [OAK, ELM, ASH].map((farm) => ({ acres: 0.25, pays: { [farm]: 100 } }));
    same('S7: beside a farm below cost, one at cost is not put over', costs(job(service(503, { [OAK]: 400 }, { cost: 503 }), quarters), 'agreed with Oak'), '125 of 100, 125 of 125, 125 of 125');
    // 1.25 acres, Elm and Ash a thousandth each at 7.99: less than a cent, so only Oak has a line. Of the 999 cost it carries the 998 it is charged.
    same('S7: also when the other rates have no line', costs(job(service(799, { [OAK]: 800 }, { cost: 799 }), [{ acres: 1.25, pays: { [OAK]: 99.8, [ELM]: 0.1, [ASH]: 0.1 } }])), '998 of 998');
  }
  // S5. What is shown is what is billed: a rate changed after the preview is refused.
  {
    const T = service(1100, { [OAK]: 800, [ELM]: 950 }); const K = job(T, HALVES); const { state } = preview(K); seedSql(setRate(T, ELM, 990));
    assert.match(bill(K, { state }), /^FIELD_BILLING_CHANGED/); checks += 1; console.log('PASS S5: a rate changed since the preview refuses');
    // The other split answer too: the job says Elm pays half of the first field.
    const L = job(S, [{ acres: 60, pays: { [OAK]: 100 }, jobSplit: { [OAK]: 50, [ELM]: 50 } }, { acres: 40, pays: { [ELM]: 100 } }]);
    same('S5: the totals beside the split not in use', preview(L).splits[0].payer_totals_other.map((x) => `${nameOf[x.customer_id]} ${x.total_cents}`).join(', '), 'Oak 33000, Elm 87500');
  }
  setOffice(typedBefore, '825');
  same('S5: everyone at one rate, the customer\'s or the office\'s: every invoice row as before', unchanged().every((b, i) => b === wasBills[i]), true);

  // S6. "Usage changed" keeps each farm at the rate it was billed.
  same('S6: an older bill reads the same, and nothing changed', `${JSON.stringify(billed(old)) === wasOld} ${usage(old)}`, 'true false');
  ashJoins(old);
  // Elm was billed 40 x 8.00 and 4 gallons: 44000. Half goes to Ash, at the one rate that bill was made at.
  same('S6: an older bill has one rate for whoever joins', usage(old), 'true Ash 0 to 22000, Elm 44000 to 22000');
  {
    // Billed at 9.00 for everyone by the office: Elm 36000 and 4 gallons, 48000. Half goes to Ash, at that rate and not at Ash's own.
    const K = job(S, HALVES); setOffice(K, '900'); bill(K, { keep: true }); ashJoins(K);
    same('S6: a bill at the office\'s rate has that rate for whoever joins', usage(K), 'true Ash 0 to 24000, Elm 48000 to 24000');
  }
  let tiny = null;
  bill(J, { keep: true }); seedSql(setRate(S, ELM, 990));
  same('S6: billed at their own rates, then a rate changed', usage(J), 'false'); ashJoins(J);
  // Elm was billed 38000 + 12000. Ash pays 20 acres at the standard 11.00 and 2 gallons: 22000 + 6000.
  same('S6: a farm that pays only since then pays its own rate', usage(J), 'true Ash 0 to 28000, Elm 50000 to 25000');
  seedSql(`UPDATE public.application_services SET default_rate_per_acre_cents = 0 WHERE id = '${S}';`);
  same('S6: and with no rate the spraying cannot be compared', /^true .* unknown price$/.test(usage(J)), true);
  seedSql(`UPDATE public.application_services SET default_rate_per_acre_cents = 1100 WHERE id = '${S}'; ${setRate(S, ELM, 950)}`);
  {
    // A thousandth of an acre of Elm's comes to no cent, so Elm has no line. Its rate is kept with the bill: one raised later changes nothing.
    const T = service(1100, { [OAK]: 800, [ELM]: 950 }); const K = job(T, [{ acres: 10, pays: { [OAK]: 99.99, [ELM]: 0.01 } }]); bill(K, { keep: true }); seedSql(setRate(T, ELM, 3000)); tiny = K;
    same('S6: a share that came to no cent keeps its rate too', usage(K), 'false');
  }
  const { set } = billed(J);
  call(ADMIN, `public.return_field_job_invoices('${J.id}'::uuid, '${set.invoice_group_id}'::uuid, ${q(set.group_state)}, 'wrong payer', 'fr-r-${J.id}')`);
  same('S6: sent back and billed again', bill(J, { keep: true }), 'Oak 60 x 800 = 48000, Elm 20 x 950 = 19000, Ash 20 x 1100 = 22000');

  same('private', scalar(`SELECT count(*) FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname IN ('_field_job_payer_rates','_field_job_bill_basis','_field_job_split_bill','_field_job_total_reasons','_field_job_as_billed') AND has_function_privilege(r, p.oid, 'EXECUTE');`), '0');
  same('smoke', runFile('smoke-farm-own-spray-rate.sql'), 'SMOKE_PASS_ROLLBACK');

  // The undo puts back every function, and the jobs bill as before; then the file goes on again.
  same('undo', runFile('farm-own-spray-rate-reverse.sql'), 'done');
  same('undo: names the jobs billed at several rates, and no other', /billed at several spray rates: ([^.]*)\./.exec(undoSaid)?.[1], scalar(`SELECT string_agg(job_number, ', ' ORDER BY job_number) FROM public.jobs WHERE id IN ('${J.id}', '${tiny.id}');`));
  same('undo: every function as before', functions(), wasFunctions);
  same('undo: bills at the typed rate, as before', bill(typedBefore), 'Oak 60 x 825 = 49500, Elm 40 x 825 = 33000');
  setOffice(typedBefore, 'auto'); same('undo: and without it at one rate for all, as before', bill(typedBefore), SAME);
  setOffice(typedBefore, '825');
  assert.match(runFile('farm-own-spray-rate-reverse.sql'), /not in the ledger/); checks += 1;
  same('applied again', apply(), 'applied');
  same('every function as after the first apply', functions(), newFunctions);
  same('a second apply refuses', apply(), 'already applied');
  console.log(`FARM_OWN_SPRAY_RATE_PROOF_PASS ${checks} checks`);
} finally {
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
