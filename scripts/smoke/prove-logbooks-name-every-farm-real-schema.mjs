#!/usr/bin/env node
/**
 * Real-schema proof for supabase/migrations/20270506100000_logbooks_name_every_farm.sql.
 * Contract: docs/plans/2026-12-25-logbook-multi-field-CONTRACT.md, "Second part".
 *
 * Builds the production baseline and every earlier migration in a container with no network, files invented spray records, reads the
 * four logbooks and the Field Dashboard as the real roles before the migration (the gaps), after it, after its undo, and after a
 * second apply. Invented data only.
 *
 *   node scripts/smoke/prove-logbooks-name-every-farm-real-schema.mjs   (needs Docker; prints LOGBOOK_FARMS_PROOF_PASS)
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-logbook-farms-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270506100000_logbooks_name_every_farm';
const FUNCTIONS = ['get_logbook_by_customer', 'get_logbook_by_field', 'get_logbook_by_applicator', 'get_logbook_faa', 'get_field_dashboard'];
const DAY = '2027-04-06', RANGE = `'${DAY}', '${DAY}'`, TAG = randomUUID().slice(0, 8);
const seed = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const file = (name) => readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n');
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });
const said = (r) => (r.status === 0 ? 'done' : /ERROR:\s+(?:LOGBOOK_FARMS_(?:PREFLIGHT|POSTFLIGHT|REVERSE): )?([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => said(applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }));
const undo = () => said(run(file('logbooks-name-every-farm-reverse.sql')));
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
/** A read as the signed-in person, every row as JSON. */
const rows = (uid, from) => JSON.parse(ok(attempt(uid, `${asUser(`SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO r FROM ${from} x;`)} v := r::text;`)));
/** Body, mode, settings, owner, grants, arguments and columns of every function this touches, and of the dashboard it must not. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), md5(pg_get_function_result(p.oid))), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('${FUNCTIONS.join("','")}');`);
const say = (text) => console.log(text);

const farm = (name) => { const id = randomUUID(); seed(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', '${name}', 1, true);`); return id; };
const field = (owner, name, legal, county, state = 'IL') => {
  const id = randomUUID(), text = (v) => (v == null ? 'NULL' : `'${v}'`);
  seed(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, legal_description, county, state)
      VALUES ('${id}', '${owner}', '${name}', 100, true, ${text(legal)}, ${text(county)}, ${text(state)});`);
  return id;
};
const invoice = (customer, number, group, status = 'draft') => {
  const id = randomUUID();
  seed(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_group_id, status, posted_at, created_by) VALUES ('${id}', '${number}', '${customer}', ${group ? `'${group}'` : 'NULL'}, '${status}', ${status === 'voided' ? 'now()' : 'NULL'}, '${USERS.admin}');`);
  return id;
};
const PLANE = randomUUID();

try {
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  seed(`INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, category, status) VALUES ('${PLANE}', 'Invented plane ${TAG}', 'air', 'spray', 'active');`);
  const [MILLER, OLSON, HAYES] = ['Miller', 'Olson', 'Hayes'].map((n) => farm(`${n} Farm`));
  const NORTH = field(MILLER, 'North', 'SW 1', 'Adams'), SOUTH = field(MILLER, 'South', null, 'Adams'), EAST = field(OLSON, 'East', 'NE 4', 'Clay');
  /** `lines`: [field, acres] in the record's order; null for a record from before the field list. */
  const record = (customer, total, lines, { first = lines[0][0], invoiceId = null, ticket = null } = {}) => {
    const id = randomUUID();
    seed(`INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id, applicator_name, application_date, total_acres, total_volume, vehicle_id, invoice_id, season, product_data)
        VALUES ('${id}', 'LF-${id.slice(0, 8)}', '${ticket ? 'blend_ticket' : 'job'}', ${ticket ? `'${ticket}'` : 'gen_random_uuid()'}, '${customer}', '${first}', '${USERS.applicator}', 'Invented Applicator', '${DAY}', ${total}, 500, '${PLANE}', ${invoiceId ? `'${invoiceId}'` : 'NULL'}, 2027, '[]');
      ${lines ? `INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ${lines.map(([f, a], i) => `('${id}', '${f}', ${a}, ${i})`).join(', ')};` : ''}`);
    return id;
  };
  const BILL = randomUUID();
  const oaks = invoice(MILLER, `A1-${TAG}`, BILL); invoice(OLSON, `A2-${TAG}`, BILL);
  invoice(HAYES, `A3-${TAG}`, BILL, 'voided'); // not on the bill any more
  const alone = invoice(MILLER, `B1-${TAG}`, null);
  const OLD_BILL = randomUUID(), oldInvoice = invoice(OLSON, `C1-${TAG}`, OLD_BILL); invoice(MILLER, `C2-${TAG}`, OLD_BILL);
  const three = record(MILLER, 180.1, [[NORTH, 75.1], [SOUTH, '41.20'], [EAST, 63.8]], { invoiceId: oaks });
  const skipped = record(MILLER, 30, [[EAST, 0], [NORTH, '29.999999999999996']]); // the first field listed, and the record's own, is another farm's with 0
  const single = record(MILLER, 40, [[SOUTH, 40]], { invoiceId: alone });
  const shared = record(MILLER, 20, [[SOUTH, 20]], { invoiceId: oaks }); // one field, on the bill of two farms
  const hired = record(MILLER, 5, [[EAST, 5]]); // one field, another farm's
  const old = record(OLSON, 60, null, { first: EAST, invoiceId: oldInvoice });
  // An 80-acre ticket: nobody entered acres for East, so its whole 100 were filed.
  const TICKET = randomUUID();
  seed(`INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, ticket_date, status, review_status, customer_id, total_acres, source) VALUES ('${TICKET}', 'LF-T-${TAG}', '${USERS.admin}', '${DAY}', 'completed', 'approved', '${MILLER}', 80, 'manual');
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, planned_acres, actual_acres, sort_order) VALUES ('${TICKET}', '${NORTH}', 80, NULL, 1), ('${TICKET}', '${EAST}', NULL, NULL, 2);`);
  const ticket = record(MILLER, 80, [[NORTH, 80], [EAST, 100]], { ticket: TICKET });
  const LABEL = { [hired]: 'hired', [three]: 'three', [skipped]: 'skipped', [single]: 'single', [shared]: 'shared', [old]: 'old', [ticket]: 'ticket' };

  const BOOKS = {
    Miller: `get_logbook_by_customer('${MILLER}', ${RANGE})`, Olson: `get_logbook_by_customer('${OLSON}', ${RANGE})`, Hayes: `get_logbook_by_customer('${HAYES}', ${RANGE})`,
    North: `get_logbook_by_field('${NORTH}', ${RANGE})`, South: `get_logbook_by_field('${SOUTH}', ${RANGE})`, East: `get_logbook_by_field('${EAST}', ${RANGE})`,
    applicator: `get_logbook_by_applicator('${USERS.applicator}', ${RANGE})`, aerial: `get_logbook_faa(${RANGE})`,
  };
  /** Every logbook: what it says of each record, by the record's label. */
  const books = (uid = USERS.admin) => Object.fromEntries(Object.entries(BOOKS).map(([name, call]) => {
    const list = rows(uid, `public.${call}`);
    assert.equal(new Set(list.map((r) => r.record_id)).size, list.length, `${name}: one row for each record`);
    return [name, Object.fromEntries(list.map((r) => [LABEL[r.record_id], r]).sort(([a], [b]) => a.localeCompare(b)))];
  }));
  const found = (all) => Object.fromEntries(Object.entries(all).map(([name, list]) => [name, Object.keys(list).join(' ')]));
  const dashboards = () => [NORTH, SOUTH, EAST].map((f) => ok(attempt(USERS.admin, `${asUser(`r := public.get_field_dashboard('${f}', 2027);`)} v := r::text;`)));
  const ALL = 'hired old shared single skipped three ticket';

  const before = books(), beforeFunctions = functions(), beforeDashboards = dashboards();
  assert.deepEqual(found(before), { Miller: 'hired shared single skipped three ticket', Olson: 'old', Hayes: '', North: 'skipped three ticket', South: 'shared single three', East: 'hired old skipped three ticket', applicator: ALL, aerial: ALL });
  assert.deepEqual([before.applicator.three.customer_name, before.applicator.three.field_name, before.applicator.three.invoice_number], ['Miller Farm', 'North, South, East', `A1-${TAG}`]);
  assert.match(run(file('smoke-logbooks-name-every-farm.sql')).stderr, /SMOKE_FAIL: a farm's logbook does not have the record once/);
  say('[before] the record of two farms is missing from Olson\'s logbook, names Miller only and one of the two invoices (the gap)');

  // Refusals change nothing.
  assert.match(undo(), /is not in the ledger/);
  psql(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.get_logbook_faa(date,date)'::regprocedure), 'KI-119', 'KI-119 edited'); END $x$;`);
  const edited = functions();
  assert.match(apply(), /a logbook is not the body/);
  assert.equal(functions(), edited);
  psql(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.get_logbook_faa(date,date)'::regprocedure), 'KI-119 edited', 'KI-119'); END $x$;`);
  assert.equal(functions(), beforeFunctions);
  assert.notEqual(said(run(readFileSync(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), 'utf8').replaceAll('\r\n', '\n'))), 'done', 'statement by statement it refuses');
  assert.equal(functions(), beforeFunctions);

  assert.equal(apply(), 'done');
  assert.match(apply(), /a logbook is not the body.*already applied/);
  const after = books();
  assert.deepEqual(found(after), { ...found(before), Olson: 'hired old skipped three ticket' });
  say(`[after] Olson's logbook lists ${found(after).Olson}; every other logbook lists the same records as before`);

  // What changed, and nothing else.
  const both = `A1-${TAG}, A2-${TAG}`, farms = 'Miller Farm, Olson Farm';
  const NAMED = { three: 'North (75.1 ac), South (41.2 ac), East (63.8 ac)', skipped: 'East (0 ac), North (30 ac)', ticket: 'North (80 ac), East' };
  for (const [name, list] of Object.entries(after)) {
    const whole = !['North', 'South', 'East'].includes(name);
    for (const [label, row] of Object.entries(list)) {
      const was = before[name][label] ?? before.applicator[label];
      const want = { ...was };
      if (NAMED[label]) { want.customer_name = farms; if (whole) want.field_name = NAMED[label]; }
      if (label === 'hired') want.customer_name = farms;
      if (label === 'three' || label === 'shared') want.invoice_number = both;
      if (label === 'old') want.invoice_number = `C1-${TAG}, C2-${TAG}`;
      assert.deepEqual(row, want, `${name}: ${label}`);
    }
  }
  assert.deepEqual([after.aerial.three.field_county, after.aerial.three.field_state, after.aerial.three.field_legal_description], ['Adams IL, Clay IL', null, 'North: SW 1; East: NE 4']);
  assert.deepEqual([after.East.ticket.total_acres, after.East.skipped.total_acres, after.East.three.total_acres], [null, 0, 63.8]);
  assert.deepEqual(dashboards(), beforeDashboards, 'the Field Dashboard reads as before');
  say(`[after] "${NAMED.three}", "${farms}", "${both}"; a 0 stays named, a ticket field with no acres entered has none; one field, no field list and the dashboard read as before, with every invoice of the bill`);

  // A rep reads the same records, and only the numbers of invoices they may open.
  const noNumbers = (all) => Object.fromEntries(Object.entries(all).map(([n, list]) => [n, Object.fromEntries(Object.entries(list).map(([l, r]) => [l, { ...r, invoice_number: null }]))]));
  const rep = books(USERS.rep);
  assert.deepEqual(noNumbers(rep), noNumbers(after));
  const number = (uid) => rows(uid, `public.${BOOKS.Olson}`).find((r) => r.record_id === three).invoice_number;
  const visible = () => rows(USERS.rep, `(SELECT invoice_number FROM public.invoices WHERE invoice_group_id = '${BILL}' AND status <> 'voided' ORDER BY 1)`).map((r) => r.invoice_number).join(', ') || null;
  assert.deepEqual([number(USERS.rep), visible()], [null, null]);
  // The bill is found through the invoice the record points at: a rep who may open only the other one sees no number.
  seed(`UPDATE public.invoices SET salesman_id = '${USERS.rep}' WHERE invoice_number = 'A2-${TAG}';`);
  assert.deepEqual([number(USERS.rep), visible()], [null, `A2-${TAG}`]);
  seed(`UPDATE public.invoices SET salesman_id = NULL WHERE invoice_number = 'A2-${TAG}'; UPDATE public.invoices SET salesman_id = '${USERS.rep}' WHERE id = '${oaks}';`);
  assert.equal(number(USERS.rep), visible());
  const repReads = number(USERS.rep);
  assert.match(repReads, new RegExp(`^A1-${TAG}`));
  // Cancelled and deleted invoices drop out; when none is left, the one the record points at.
  seed(`UPDATE public.invoices SET status = 'cancelled' WHERE id = '${oaks}';`);
  assert.equal(number(USERS.admin), `A2-${TAG}`);
  seed(`UPDATE public.invoices SET deleted_at = now() WHERE invoice_number = 'A2-${TAG}';`);
  assert.equal(number(USERS.admin), `A1-${TAG}`);
  seed(`UPDATE public.invoices SET deleted_at = NULL, status = 'draft', salesman_id = NULL WHERE invoice_group_id = '${BILL}' AND status <> 'voided';`);
  assert.deepEqual(books(), after);
  say(`[after] a rep sees the same records and only the invoice numbers they may open ("${repReads}" for one they sold)`);

  // Who may read: as before.
  const refusedFor = (uid) => Object.values(BOOKS).every((call) => /^42501\|PAGE_ACCESS_DENIED/.test(attempt(uid, asUser(`PERFORM * FROM public.${call};`))));
  assert.ok(refusedFor(USERS.applicator) && refusedFor(USERS.driver));
  seed(`UPDATE public.profiles SET denied_pages = ARRAY['reports'] WHERE id = '${USERS.rep}';`);
  assert.ok(refusedFor(USERS.rep));
  seed(`UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${USERS.rep}';`);
  for (const call of Object.values(BOOKS)) {
    assert.match(attempt(USERS.admin, `SET LOCAL ROLE anon; PERFORM * FROM public.${call};`), /^42501\|permission denied/);
  }
  say(`[access] applicator, driver, rep with Reports off and signed out are refused`);

  for (const smoke of ['smoke-logbooks-name-every-farm.sql', 'smoke-logbook-multi-field.sql']) assert.match(run(file(smoke)).stderr, /SMOKE_PASS_ROLLBACK/, smoke);
  say('[smoke] this chain and the earlier one pass');

  // A season of records, each on a bill of two: the logbooks stay quick.
  seed(`CREATE TABLE public.lf_bulk AS SELECT n, gen_random_uuid() AS bill, gen_random_uuid() AS one FROM generate_series(1, 5000) n;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_group_id, status, created_by, salesman_id)
      SELECT one, 'LF-B1-' || n, '${MILLER}'::uuid, bill, 'draft', '${USERS.admin}'::uuid, '${USERS.rep}'::uuid FROM public.lf_bulk UNION ALL SELECT gen_random_uuid(), 'LF-B2-' || n, '${OLSON}', bill, 'draft', '${USERS.admin}', '${USERS.rep}' FROM public.lf_bulk;
    ANALYZE public.invoices;
    WITH made AS (INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id, application_date, total_acres, vehicle_id, season, product_data, invoice_id)
      SELECT gen_random_uuid(), 'LF-BULK-' || n, 'job', gen_random_uuid(), '${MILLER}', '${NORTH}', '${USERS.applicator}', DATE '2026-01-01' + (n % 300), 100, '${PLANE}', 2026, '[]', one FROM public.lf_bulk RETURNING id)
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) SELECT m.id, f.id, 25, f.at FROM made m, (VALUES ('${NORTH}'::uuid, 1), ('${SOUTH}'::uuid, 2), ('${EAST}'::uuid, 3)) f(id, at);
    ANALYZE public.application_records; ANALYZE public.application_record_fields;`);
  const YEAR = `'2026-01-01', '2026-12-31'`;
  const timed = (numbers, calls) => calls.map((call) => {
    const at = Date.now(), list = rows(USERS.rep, `public.${call}`), took = Date.now() - at;
    assert.equal(list.length, 5000);
    assert.ok(list.every((r) => numbers.test(r.invoice_number)));
    assert.ok(took < 4000, `${call} took ${took} ms`);
    return `${call.split('(')[0]} ${took} ms`;
  }).join(', ');
  const QUICK = [`get_logbook_by_field('${EAST}', ${YEAR})`, `get_logbook_by_applicator('${USERS.applicator}', ${YEAR})`, `get_logbook_faa(${YEAR})`];
  const speed = timed(/^LF-B1-\d+, LF-B2-\d+$/, [`get_logbook_by_customer('${OLSON}', ${YEAR})`, ...QUICK]);

  // Undo, and on again.
  seed(`INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('29990101000000', '29990101000000_later');`);
  assert.match(undo(), /later migrations are applied: 29990101000000_later/);
  seed(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '29990101000000';`);
  const afterFunctions = functions();
  psql('GRANT EXECUTE ON FUNCTION public.get_logbook_faa(date, date) TO anon;');
  assert.match(undo(), /not the body, mode, setting or grants/);
  psql('REVOKE EXECUTE ON FUNCTION public.get_logbook_faa(date, date) FROM anon;');
  assert.equal(undo(), 'done');
  assert.equal(functions(), beforeFunctions);
  assert.deepEqual(books(), before);
  say(`[speed] 5,000 records of three fields and two invoices, as a rep: ${speed}; the earlier bodies: ${timed(/^LF-B1-\d+$/, QUICK)}`);
  seed(`DELETE FROM public.application_record_fields WHERE application_record_id IN (SELECT id FROM public.application_records WHERE record_number LIKE 'LF-BULK-%'); DELETE FROM public.application_records WHERE record_number LIKE 'LF-BULK-%';
    DELETE FROM public.invoices WHERE invoice_number LIKE 'LF-B_-%'; DROP TABLE public.lf_bulk;`);
  assert.equal(apply(), 'done');
  assert.equal(functions(), afterFunctions);
  assert.deepEqual(books(), after);
  say('[undo] every function, grant and answer is back as it was, and the migration applies again');
  say('LOGBOOK_FARMS_PROOF_PASS');
} finally {
  removeContainer();
}
