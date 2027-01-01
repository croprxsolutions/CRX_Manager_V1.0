#!/usr/bin/env node
/**
 * Real-schema proof for supabase/migrations/20270507060000_logbook_one_farm.sql.
 * Contract: docs/plans/2027-01-01-logbook-one-farm-CONTRACT.md.
 *
 *   node scripts/smoke/prove-logbook-one-farm-real-schema.mjs   (needs Docker; prints LOGBOOK_ONE_FARM_PROOF_PASS)
 *
 * Builds the production baseline and every earlier migration in a container with no network, files invented spray records, and reads
 * three farms' By Customer logbooks as the real roles before the migration, after it, after its undo and after a second apply. What it
 * expects is worked out here from the acres each record was filed with. Invented data only. KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-logbook-one-farm-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270507060000_logbook_one_farm';
const FN = 'public.get_logbook_by_customer(uuid,date,date)';
const DAY = '2027-04-06', RANGE = `'${DAY}', '${DAY}'`, TAG = randomUUID().slice(0, 8);
const say = (text) => console.log(text);
/** Fixtures, written past the triggers. */
const seed = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8').replaceAll('\r\n', '\n');
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });
const said = (r) => (r.status === 0 ? 'done' : /ERROR:\s+(?:LOGBOOK_ONE_FARM_(?:PREFLIGHT|POSTFLIGHT|REVERSE): )?([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => said(applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }));
const undo = () => said(run(read('scripts', 'smoke', 'logbook-one-farm-reverse.sql')));
const smoke = (name) => said(run(read('scripts', 'smoke', name)));
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
/** Body, mode, settings, owner, grants, arguments and columns of every logbook and the Field Dashboard. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.proisstrict, p.proparallel, p.provolatile, p.proconfig, p.proowner::regrole,
    (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), pg_get_function_arguments(p.oid), md5(pg_get_function_result(p.oid))), E' / ' ORDER BY p.proname)
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'get\\_logbook\\_%' OR p.proname = 'get_field_dashboard');`);
const stored = () => ['application_records', 'application_record_fields', 'invoices', 'fields', 'customers', 'blend_tickets', 'blend_ticket_fields']
  .map((t) => scalar(`SELECT md5(COALESCE(string_agg(x::text, ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');

const farm = (name) => { const id = randomUUID(); seed(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', '${name}', 1, true);`); return { id, name }; };
const field = (owner, name, legal) => {
  const id = randomUUID();
  seed(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, legal_description, county, state)
      VALUES ('${id}', '${owner.id}', '${name}', 100, true, ${legal ? `'${legal}'` : 'NULL'}, 'Adams', 'IL');`);
  return { id, name, legal, owner };
};
const invoice = (customer, number, group, status = 'draft') => {
  const id = randomUUID();
  seed(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_group_id, status, posted_at, created_by) VALUES ('${id}', '${number}', '${customer.id}', ${group ? `'${group}'` : 'NULL'}, '${status}', ${status === 'voided' ? 'now()' : 'NULL'}, '${USERS.admin}');`);
  return id;
};
const PLANE = randomUUID();
const VOLUME = 500;
const PRODUCTS = [
  { product_id: randomUUID(), product_name: 'Invented Herbicide', quantity: 90.05, planned_quantity: 100, unit: 'gal', rate_per_acre: 0.5, rate_unit: 'gal/ac', epa_registration: '987-654', is_rup: true, customer_supplied: false },
  { product_id: randomUUID(), product_name: 'Invented Adjuvant', quantity: 7.974999999999999, unit: 'oz', rate_per_acre: 0.04, rate_unit: 'oz/ac', epa_registration: null, is_rup: false, customer_supplied: false, mixed_sources: true, crx_quantity: 5, customer_quantity: 2.974999999999999 },
];
const AMOUNTS = ['quantity', 'crx_quantity', 'customer_quantity'];

try {
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  seed(`INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, category, status) VALUES ('${PLANE}', 'Invented plane ${TAG}', 'air', 'spray', 'active');`);
  const FARMS = ['Miller', 'Olson', 'Hayes'].map((n) => farm(`${n} Farm`));
  const [MILLER, OLSON, HAYES] = FARMS;
  // River was Miller's when it was sprayed and is Hayes's now.
  const [NORTH, SOUTH, EAST, WEST, RIVER] = [field(MILLER, 'North', 'SW 1'), field(MILLER, 'South', null), field(OLSON, 'East', 'NE 4'), field(HAYES, 'West', 'NW 2'), field(HAYES, 'River', 'SE 3')];

  const LABEL = {}, FILED = {};
  /** One filed record. `lines`: [field, acres] in the record's order; null for a record from before the field list. */
  const record = (label, customer, total, lines, { first = lines?.[0][0], invoiceId = null, entered = null } = {}) => {
    const id = randomUUID(), ticket = randomUUID();
    if (entered) seed(`INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, ticket_date, status, review_status, customer_id, total_acres, source) VALUES ('${ticket}', 'OF-T-${id.slice(0, 8)}', '${USERS.admin}', '${DAY}', 'completed', 'approved', '${customer.id}', ${total}, 'manual');
      INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, planned_acres, sort_order) VALUES ${lines.map(([f], i) => `('${ticket}', '${f.id}', ${entered[i] ?? 'NULL'}, ${i})`).join(', ')};`);
    seed(`INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id, applicator_name, application_date, total_acres, total_volume, total_volume_unit, vehicle_id, invoice_id, season, product_data)
        VALUES ('${id}', 'OF-${label}', '${entered ? 'blend_ticket' : 'job'}', ${entered ? `'${ticket}'` : 'gen_random_uuid()'}, '${customer.id}', '${first.id}', '${USERS.applicator}', 'Invented Applicator', '${DAY}', ${total}, ${VOLUME}, 'gal', '${PLANE}', ${invoiceId ? `'${invoiceId}'` : 'NULL'}, 2027, '${JSON.stringify(PRODUCTS)}');
      ${lines ? `INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ${lines.map(([f, a], i) => `('${id}', '${f.id}', ${a}, ${i})`).join(', ')};` : ''}`);
    LABEL[id] = label; FILED[label] = { lines, notEntered: (lines ?? []).filter((_, i) => entered && entered[i] === null).map(([f]) => f) };
  };
  const BILL = randomUUID(), OLD_BILL = randomUUID();
  const A1 = invoice(MILLER, `A1-${TAG}`, BILL); invoice(OLSON, `A2-${TAG}`, BILL);
  const B1 = invoice(MILLER, `B1-${TAG}`, null), C1 = invoice(OLSON, `C1-${TAG}`, OLD_BILL); invoice(MILLER, `C2-${TAG}`, OLD_BILL);
  const D1 = invoice(HAYES, `D1-${TAG}`, null);
  // Shared, and every part is known.
  record('three', MILLER, 180.1, [[NORTH, 75.1], [SOUTH, 41.2], [EAST, 63.8]], { invoiceId: A1 }); // two of Miller's fields, one of Olson's
  record('trio', MILLER, 75.5, [[NORTH, 40], [EAST, 25.5], [WEST, 10]], { invoiceId: D1 }); // three farms, billed to Hayes alone
  record('thirds', OLSON, 30.02, [[NORTH, 10.01], [EAST, 10.01], [WEST, 10.01]]); // rounded one by one: 30.03 against 30.02
  record('entered', MILLER, null, [[NORTH, 40], [EAST, 20]], { entered: [40, 20] }); // a ticket with no total of its own
  record('partSold', MILLER, 50, [[NORTH, 30], [RIVER, 20]]); // Miller sold one of its two fields since
  // Shared, and a part is not known.
  record('zero', MILLER, 30, [[EAST, 0], [NORTH, 30]]);
  record('blank', MILLER, 0, [[NORTH, 0], [EAST, 0]]);
  record('ticket', MILLER, 80, [[NORTH, 80], [EAST, 100]], { entered: [80, null] }); // nobody entered acres for East: its whole size was filed
  record('oneBlank', MILLER, 200, [[NORTH, 80], [SOUTH, 100], [EAST, 20]], { entered: [80, null, 20] }); // the same for one of Miller's two
  record('off', MILLER, 100, [[NORTH, 40], [EAST, 30]]); // 70 of 100
  // The record's customer owns none of its fields now.
  record('sold', MILLER, 50, [[RIVER, 50]], { invoiceId: A1 });
  record('soldTwo', MILLER, 50, [[RIVER, 30], [EAST, 20]]);
  // One farm.
  record('single', MILLER, 40, [[SOUTH, 40]], { invoiceId: B1 });
  record('both', MILLER, 99, [[NORTH, 10], [SOUTH, 12.5]]); // does not add up either, and nothing is shared
  record('ownTicket', MILLER, 80, [[NORTH, 80], [SOUTH, 100]], { entered: [80, null] });
  record('old', OLSON, 60, null, { first: EAST });
  // One farm, and a bill another payer shares (oldBill, bill) or pays alone (elsewhere).
  record('oldBill', OLSON, 60, null, { first: EAST, invoiceId: C1 });
  record('bill', MILLER, 20, [[SOUTH, 20]], { invoiceId: A1 });
  record('elsewhere', MILLER, 20, [[SOUTH, 20]], { invoiceId: D1 });

  /** A farm's logbook as the database writes each row, by the record's label. */
  const texts = (who, uid = USERS.admin) => {
    const list = JSON.parse(ok(attempt(uid, `${asUser(`SELECT COALESCE(jsonb_agg(jsonb_build_array(x.record_id, to_jsonb(x)::text)), '[]'::jsonb) INTO r FROM public.get_logbook_by_customer('${who.id}', ${RANGE}) x;`)} v := r::text;`)));
    assert.equal(new Set(list.map(([id]) => id)).size, list.length, `${who.name}: one row for each record`);
    return Object.fromEntries(list.map(([id, text]) => [LABEL[id], text]).sort(([a], [b]) => a.localeCompare(b)));
  };
  const books = (uid) => Object.fromEntries(FARMS.map((who) => [who.name, texts(who, uid)]));
  const labels = (all) => Object.fromEntries(Object.entries(all).map(([name, list]) => [name, Object.keys(list).join(' ')]));
  /** Every read that must not change: the other three logbooks and the dashboards. */
  const elsewhere = () => [`get_logbook_by_applicator('${USERS.applicator}', ${RANGE})`, `get_logbook_faa(${RANGE})`, ...[NORTH, SOUTH, EAST, WEST, RIVER].map((f) => `get_logbook_by_field('${f.id}', ${RANGE})`)]
    .map((call) => ok(attempt(USERS.admin, `${asUser(`SELECT jsonb_agg(to_jsonb(x) ORDER BY x.record_id) INTO r FROM public.${call} x;`)} v := r::text;`)))
    .concat([NORTH, EAST].map((f) => ok(attempt(USERS.admin, `${asUser(`r := public.get_field_dashboard('${f.id}', 2027);`)} v := r::text;`))));

  // ── Before ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const before = books(), wasFunctions = functions(), wasElsewhere = elsewhere(), wasStored = stored();
  const LISTED = {
    'Miller Farm': 'bill blank both elsewhere entered off oneBlank ownTicket partSold single sold soldTwo thirds three ticket trio zero',
    'Olson Farm': 'blank entered off old oldBill oneBlank soldTwo thirds three ticket trio zero', 'Hayes Farm': 'partSold sold soldTwo thirds trio' };
  assert.deepEqual(labels(before), LISTED);
  const gap = JSON.parse(before['Olson Farm'].three);
  assert.deepEqual([gap.customer_name, gap.field_name, gap.total_acres, gap.invoice_number], ['Miller Farm, Olson Farm', 'North (75.1 ac), South (41.2 ac), East (63.8 ac)', 180.1, `A1-${TAG}, A2-${TAG}`]);
  assert.match(smoke('smoke-logbook-one-farm.sql'), /SMOKE_FAIL: farm 1 reads \[SMOKE\] A \w+, \[SMOKE\] B/);
  assert.match(undo(), /is not in the ledger/);
  say(`[before] in Olson's logbook the shared record reads "${gap.customer_name}", "${gap.field_name}", ${gap.total_acres} ac, ${gap.total_volume} gal, ${gap.invoice_number}`);

  // ── What the apply and the undo refuse ──────────────────────────────────────────────────────────────────────────
  const super_ = { user: 'supabase_admin' };
  const PINS = {
    'another body': [`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${FN}'::regprocedure), 'KI-119', 'KI-119 edited'); END $x$;`, `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${FN}'::regprocedure), 'KI-119 edited', 'KI-119'); END $x$;`],
    'run as the owner': [`ALTER FUNCTION ${FN} SECURITY DEFINER;`, `ALTER FUNCTION ${FN} SECURITY INVOKER;`],
    'another volatility': [`ALTER FUNCTION ${FN} VOLATILE;`, `ALTER FUNCTION ${FN} STABLE;`],
    'another setting': [`ALTER FUNCTION ${FN} SET statement_timeout = '9s';`, `ALTER FUNCTION ${FN} RESET statement_timeout;`],
    'a grant more': [`GRANT EXECUTE ON FUNCTION ${FN} TO anon;`, `REVOKE EXECUTE ON FUNCTION ${FN} FROM anon;`],
    'a grant less': [`REVOKE EXECUTE ON FUNCTION ${FN} FROM authenticated;`, `GRANT EXECUTE ON FUNCTION ${FN} TO authenticated;`],
    'another owner': [`ALTER FUNCTION ${FN} OWNER TO supabase_admin;`, `ALTER FUNCTION ${FN} OWNER TO postgres;`],
  };
  const refusesEach = (step) => {
    const was = functions();
    for (const [name, [change, back]] of Object.entries(PINS)) {
      psql(change, super_); const changed = functions(); assert.notEqual(changed, was, name);
      assert.match(step(), /the logbook is not the body, mode, owner, setting or grants/, name); assert.equal(functions(), changed, name);
      psql(back, super_); assert.equal(functions(), was, name);
    }
  };
  refusesEach(apply);
  assert.notEqual(said(run(read('supabase', 'migrations', `${STEM}.sql`))), 'done', 'statement by statement it refuses');
  assert.equal(functions(), wasFunctions);

  // ── A season of records on file, for the time the read takes ────────────────────────────────────────────────────
  // 5,000 records of three fields of two farms, each on a bill of two; half of them from blend tickets.
  const bulk = () => seed(`CREATE TABLE public.of_bulk AS SELECT n, gen_random_uuid() AS bill, gen_random_uuid() AS one, gen_random_uuid() AS ticket FROM generate_series(1, 5000) n;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_group_id, status, created_by, salesman_id)
      SELECT one, 'OF-B1-' || n, '${MILLER.id}'::uuid, bill, 'draft', '${USERS.admin}'::uuid, '${USERS.rep}'::uuid FROM public.of_bulk UNION ALL SELECT gen_random_uuid(), 'OF-B2-' || n, '${OLSON.id}', bill, 'draft', '${USERS.admin}', '${USERS.rep}' FROM public.of_bulk;
    WITH made AS (INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id, application_date, total_acres, total_volume, vehicle_id, season, product_data, invoice_id)
      SELECT gen_random_uuid(), 'OF-BULK-' || n, CASE WHEN n % 2 = 0 THEN 'job' ELSE 'blend_ticket' END, ticket, '${MILLER.id}', '${NORTH.id}', '${USERS.applicator}', DATE '2026-01-01' + (n % 300), 75, 750, '${PLANE}', 2026, '${JSON.stringify(PRODUCTS)}', one FROM public.of_bulk RETURNING id)
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) SELECT m.id, f.id, 25, f.at FROM made m, (VALUES ('${NORTH.id}'::uuid, 1), ('${SOUTH.id}'::uuid, 2), ('${EAST.id}'::uuid, 3)) f(id, at);
    ANALYZE public.invoices; ANALYZE public.application_records; ANALYZE public.application_record_fields;`);
  /** The middle of five reads by a sales rep, in milliseconds, timed inside the database. */
  const timed = () => [MILLER, OLSON].map((who) => Number(ok(attempt(USERS.rep, `SET LOCAL ROLE authenticated; r := '[]';
      FOR i IN 1..6 LOOP t := clock_timestamp()::text; SELECT count(*) INTO n FROM public.get_logbook_by_customer('${who.id}', '2026-01-01', '2026-12-31') x WHERE x.product_data IS NOT NULL;
        IF n <> 5000 THEN RAISE EXCEPTION 'read % rows', n; END IF;
        IF i > 1 THEN r := r || to_jsonb(extract(epoch FROM clock_timestamp() - t::timestamptz) * 1000); END IF; END LOOP;
      SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms::numeric))::text INTO v FROM jsonb_array_elements_text(r) ms; RESET ROLE;`))));
  bulk();
  const slowBefore = timed();

  // ── After ───────────────────────────────────────────────────────────────────────────────────────────────────────
  assert.equal(apply(), 'done');
  assert.match(apply(), /the logbook is not the body.*already applied/);
  const nowFunctions = functions();
  const changed = (a, b) => a.split(' / ').filter((line, i) => line !== b.split(' / ')[i]).map((line) => line.split('(')[0]);
  assert.deepEqual(changed(wasFunctions, nowFunctions), ['get_logbook_by_customer']);
  const after = books();
  assert.deepEqual(labels(after), LISTED);
  assert.deepEqual(elsewhere(), wasElsewhere);

  // Rows of one farm: the same text, whoever pays.
  const SAME = { 'Miller Farm': ['both', 'ownTicket', 'single', 'bill', 'elsewhere'], 'Olson Farm': ['old', 'oldBill'] };
  for (const [name, list] of Object.entries(SAME)) for (const label of list) assert.equal(after[name][label], before[name][label], `${name}: ${label}`);
  say(`[after] the same records in each logbook; ${Object.values(SAME).flat().join(', ')} (one farm) the same text; the other three logbooks and the Field Dashboard as before`);
  const numberOf = (name, label) => JSON.parse(after[name][label]).invoice_number;
  const KEPT = [numberOf('Miller Farm', 'bill'), numberOf('Miller Farm', 'elsewhere'), numberOf('Miller Farm', 'sold')];
  assert.deepEqual(KEPT, [`A1-${TAG}, A2-${TAG}`, `D1-${TAG}`, `A1-${TAG}, A2-${TAG}`]);
  say(`[after] Miller's one-farm record billed to Miller and Olson keeps "${KEPT[0]}", the one billed to Hayes alone "${KEPT[1]}", the one on the field sold since "${KEPT[2]}"`);

  // Every other row, worked out here from what was filed.
  const PART_UNKNOWN = ['zero of Olson Farm', 'blank', 'ticket', 'oneBlank', 'off'];
  /** The farm's own invoices of a shared record. */
  const INVOICE = { 'three of Miller Farm': `A1-${TAG}`, 'three of Olson Farm': `A2-${TAG}`, 'trio of Hayes Farm': `D1-${TAG}` };
  /** Numbers to nine decimals, so that a third is a third on both sides. */
  const near = (value) => JSON.parse(JSON.stringify(value, (_, x) => (typeof x === 'number' ? Number(x.toFixed(9)) : x)));
  const shown = {};
  for (const who of FARMS) for (const [label, text] of Object.entries(after[who.name])) {
    const row = JSON.parse(text), was = JSON.parse(before[who.name][label]), at = `${label} of ${who.name}`, lines = FILED[label].lines ?? [];
    const own = lines.filter(([f]) => f.owner === who), isShared = own.length > 0 && own.length < lines.length;
    const want = { ...was, customer_name: who.name };
    if (isShared) {
      want.invoice_number = INVOICE[at] ?? null;
      const unknown = PART_UNKNOWN.includes(label) || PART_UNKNOWN.includes(at);
      const acres = own.reduce((sum, [, a]) => sum + a, 0), filed = lines.reduce((sum, [, a]) => sum + a, 0);
      const part = (amount) => (unknown ? null : (amount * acres) / filed);
      want.field_name = own.length === 1 ? own[0][0].name : own.map(([f, a]) => (FILED[label].notEntered.includes(f) ? f.name : `${f.name} (${a} ac)`)).join(', ');
      want.field_legal_description = own.length === 1 ? own[0][0].legal : own.filter(([f]) => f.legal).map(([f]) => `${f.name}: ${f.legal}`).join('; ');
      want.total_acres = own.some(([f]) => FILED[label].notEntered.includes(f)) ? null : acres;
      want.total_volume = part(VOLUME);
      want.product_data = PRODUCTS.map((p) => Object.fromEntries(Object.entries(p).map(([key, value]) => [key, AMOUNTS.includes(key) ? part(value) : key === 'planned_quantity' ? null : value])));
      shown[at] = `"${row.field_name}" ${row.total_acres ?? 'not known'} ac, ${row.total_volume ?? 'not known'} gal, ${row.product_data.map((p) => p.quantity ?? 'not known').join(' and ')}`;
    }
    assert.deepEqual(near(row), near(want), at);
    // No row shows another farm's name, and a shared one not its fields or invoices either.
    const others = FARMS.filter((other) => other !== who).map((other) => other.name.split(' ')[0]);
    const theirs = lines.filter(([f]) => own.length > 0 && f.owner !== who).flatMap(([f]) => [f.name, f.legal]).filter(Boolean);
    const numbers = ['A1', 'A2', 'B1', 'C1', 'C2', 'D1'].map((n) => `${n}-${TAG}`).filter((n) => isShared && n !== INVOICE[at]);
    for (const word of [...others, ...theirs, ...numbers]) assert.ok(!text.includes(word), `${at} shows ${word}`);
  }
  for (const label of ['three', 'trio', 'thirds', 'entered', 'partSold', 'zero', 'blank', 'ticket', 'oneBlank', 'off']) {
    say(`[after] ${label}: ${Object.entries(shown).filter(([at]) => at.startsWith(`${label} of`)).map(([at, text]) => `${at.split(' of ')[1]} ${text}`).join(' | ')}`);
  }
  const miller = (label) => JSON.parse(after['Miller Farm'][label]);
  assert.deepEqual([miller('sold').field_name, miller('sold').total_acres, miller('soldTwo').field_name, miller('soldTwo').total_volume], ['River', 50, 'River (30 ac), East (20 ac)', VOLUME]);
  say(`[after] Miller owns none of the fields now: sold reads "${miller('sold').field_name}" ${miller('sold').total_acres} ac, soldTwo "${miller('soldTwo').field_name}" ${miller('soldTwo').total_acres} ac, ${miller('soldTwo').total_volume} gal, and only "${miller('sold').customer_name}"`);

  // The farms' parts together are the filed record.
  for (const label of ['three', 'trio', 'thirds', 'entered', 'partSold']) {
    const parts = FARMS.map((who) => after[who.name][label]).filter(Boolean).map((text) => JSON.parse(text));
    const sum = (pick) => parts.reduce((total, row) => total + pick(row), 0);
    const same = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${what} ${a}, filed ${b}`);
    same(sum((r) => r.total_acres), FILED[label].lines.reduce((t, [, a]) => t + a, 0), 'acres');
    same(sum((r) => r.total_volume), VOLUME, 'gallons');
    PRODUCTS.forEach((p, i) => AMOUNTS.filter((key) => key in p).forEach((key) => same(sum((r) => r.product_data[i][key]), p[key], `${p.product_name} ${key}`)));
    say(`[sums] ${label}: ${parts.map((r) => r.total_volume).join(' + ')} = ${sum((r) => r.total_volume)} gal, ${parts.map((r) => r.product_data[0].quantity).join(' + ')} = ${sum((r) => r.product_data[0].quantity)} gal of the herbicide (filed ${VOLUME} and ${PRODUCTS[0].quantity})`);
  }
  // A cancelled or deleted invoice of this farm's gives way to its others, and to none of the neighbor's.
  seed(`UPDATE public.invoices SET status = 'cancelled' WHERE id = '${A1}';`);
  assert.deepEqual([miller('three').invoice_number, JSON.parse(texts(MILLER).three).invoice_number, JSON.parse(texts(OLSON).three).invoice_number], [`A1-${TAG}`, `A1-${TAG}`, `A2-${TAG}`]);
  const A3 = invoice(MILLER, `A3-${TAG}`, BILL);
  assert.equal(JSON.parse(texts(MILLER).three).invoice_number, `A3-${TAG}`);
  seed(`DELETE FROM public.invoices WHERE id = '${A3}'; UPDATE public.invoices SET status = 'draft' WHERE id = '${A1}';`);

  // ── Who may read it ─────────────────────────────────────────────────────────────────────────────────────────────
  const noNumbers = (all) => JSON.stringify(all).replace(/\\"invoice_number\\": (?:null|\\"[^"]*\\")/g, '');
  const rep = books(USERS.rep);
  assert.equal(noNumbers(rep), noNumbers(after));
  assert.equal(JSON.parse(rep['Miller Farm'].three).invoice_number, null);
  const call = `public.get_logbook_by_customer('${MILLER.id}', ${RANGE})`;
  const tries = (uid) => attempt(uid, asUser(`PERFORM * FROM ${call};`));
  for (const uid of [USERS.driver, USERS.applicator]) assert.match(tries(uid), /^42501\|PAGE_ACCESS_DENIED/);
  seed(`UPDATE public.profiles SET denied_pages = ARRAY['reports'] WHERE id = '${USERS.rep}';`);
  assert.match(tries(USERS.rep), /^42501\|PAGE_ACCESS_DENIED/);
  seed(`UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${USERS.rep}';`);
  assert.match(attempt(USERS.admin, `SET LOCAL ROLE anon; PERFORM * FROM ${call};`), /^42501\|permission denied/);
  assert.notEqual(attempt(USERS.admin, `PERFORM set_config('request.jwt.claims', '{}', true); PERFORM set_config('request.jwt.claim.sub', '', true); ${asUser(`PERFORM * FROM ${call};`)}`).slice(0, 3), 'ok|');
  say('[who] an admin and a sales rep read the same rows, the rep without the numbers of invoices they may not open; a driver, an applicator, a rep with Reports hidden and a caller who is not signed in are refused');

  for (const name of ['smoke-logbook-one-farm.sql', 'smoke-logbooks-name-every-farm.sql', 'smoke-logbook-multi-field.sql']) assert.match(smoke(name), /SMOKE_PASS_ROLLBACK/, name);
  say('[smoke] this chain and the two earlier logbook chains pass');

  const slowAfter = timed();
  say(`[time] 5,000 shared records as a rep, ms before and after: Miller ${slowBefore[0]} and ${slowAfter[0]}, Olson ${slowBefore[1]} and ${slowAfter[1]}`);
  slowAfter.forEach((ms, i) => assert.ok(ms <= 2 * slowBefore[i] + 100, `${ms} ms against ${slowBefore[i]}`));
  seed(`DELETE FROM public.application_record_fields WHERE application_record_id IN (SELECT id FROM public.application_records WHERE record_number LIKE 'OF-BULK-%'); DELETE FROM public.application_records WHERE record_number LIKE 'OF-BULK-%';
    DELETE FROM public.invoices WHERE invoice_number LIKE 'OF-B_-%'; DROP TABLE public.of_bulk;`);
  assert.equal(stored(), wasStored);

  // ── The undo, and on again ──────────────────────────────────────────────────────────────────────────────────────
  refusesEach(undo);
  for (const [version, name] of [['29990101000000', '29990101000000_later'], ['20260101000001', '29990101000000_later'], ['29990101000000', '20260101000000_older_file']]) {
    psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('${version}', '${name}', ARRAY[]::text[]);`);
    assert.equal(undo(), `later migrations are applied: ${name}. Undo them first, newest first.`);
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${version}';`);
  }
  assert.equal(functions(), nowFunctions);
  say(`[refused] the apply and the undo, each time with one thing changed: ${Object.keys(PINS).join(', ')}; the undo while a later migration is in the ledger`);
  const ledger = () => scalar("SELECT md5(string_agg(version || name, ',' ORDER BY version, name)) || ' ' || count(*) FROM supabase_migrations.schema_migrations WHERE name <> '20270507060000_logbook_one_farm';");
  const others = ledger();
  assert.equal(undo(), 'done');
  assert.equal(functions(), wasFunctions);
  assert.deepEqual(books(), before);
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`), '0');
  assert.equal(ledger(), others);
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'done');
  assert.equal(functions(), nowFunctions);
  assert.deepEqual(books(), after);
  assert.equal(stored(), wasStored);
  say('[undo] the earlier body is back byte for byte with its owner, setting and grants, only its own ledger row is gone, and it applies again with the same rows; no stored row changed');
  say('LOGBOOK_ONE_FARM_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
