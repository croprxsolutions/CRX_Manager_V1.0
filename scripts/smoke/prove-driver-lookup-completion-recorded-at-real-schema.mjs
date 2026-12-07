#!/usr/bin/env node
/**
 * #2395 real-schema proof. Run from the repo root with Docker available:
 *   node scripts/smoke/prove-driver-lookup-completion-recorded-at-real-schema.mjs
 * All data and SQL stay in the harness's network-disabled disposable container.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  asUser, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer,
  ROOT, scalar, seedUsers, USERS,
} from './undo-paths/harness.mjs';
import { run as proveDeliveryUndo } from './undo-paths/deliveries.mjs';

const CANDIDATE = '20270418130000_driver_lookup_completion_recorded_at.sql';
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const { admin, rep, driver, applicator } = USERS;
const driver2 = id('2395d2');
const inactive = id('2395d3');
const product = id('2395b1');
const productName = '2395 Proof Product';
const phone = '555-0100';
const chicagoDay = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const today = `DATE '${chicagoDay}'`;
const oldDate = `(${today} - 10)`;
const ancient = `(${today} - 30)`;
const PSQL = ['exec', '-i', NAME, 'psql', '-X', '-q', '-A', '-t', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];
const fileText = (p) => readFileSync(p, 'utf8').replaceAll('\r\n', '\n');
const candidate = fileText(path.join(MIGRATIONS, CANDIDATE));
const sqlText = (v) => "'" + String(v).replaceAll("'", "''") + "'";
const uuid = (v) => `${sqlText(v)}::uuid`;
const json = (v) => `${sqlText(JSON.stringify(v))}::jsonb`;
const stamp = (v) => `${sqlText(v)}::timestamptz`;
const date = (v) => `${sqlText(v)}::date`;
const ticket = (day) => `(${day} + time '17:00') AT TIME ZONE 'UTC'`;
const ids = (...values) => `ARRAY[${values.map(uuid).join(', ')}]::uuid[]`;
const apply = (flags = []) => docker([...PSQL, ...flags, '-f', '-'], { input: candidate, allowFailure: true });
const output = (result) => `${result.stdout}\n${result.stderr}`;
const lookupSql = (farms) => `public.get_driver_customers(${ids(...farms)})`;
const fakeStamp = "TIMESTAMPTZ '2090-01-01 00:00:00+00'";

function probe(who, body, label, commit = false) {
  const result = attempt(who, body, { commit });
  assert.match(result, /^ok\|/, `${label}: ${result}`);
  return result.slice(3);
}

function call(who, expression, label, commit = false) {
  return JSON.parse(probe(who, `${asUser(`r := ${expression};`)} v := r::text;`, label, commit));
}

function write(who, sql, label) {
  // RETURNING proves the intended row was actually written under RLS.
  return probe(who, asUser(`${sql} RETURNING id INTO u; v := u::text;`), label, true);
}

function lookup(who, ...farms) {
  return call(who, lookupSql(farms), 'farm lookup').rows;
}

function expectFarm(who, farm, visible) {
  assert.deepEqual(lookup(who, farm).map((row) => row.id), visible ? [farm] : [], `farm ${farm} for ${who}`);
}

function adminFixture(sql) {
  psql(`BEGIN;\n${claims(admin)}\n${sql}\nCOMMIT;`);
}

function seedPeopleAndStock() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    (${uuid(driver2)}, '2395-driver2@example.invalid', '{"full_name":"2395 Driver Two","role":"driver"}'),
    (${uuid(inactive)}, '2395-inactive@example.invalid', '{"full_name":"2395 Inactive","role":"driver"}');`);
  // Order lines need a catalog cost (COST_BASIS_REQUIRED); the pricing guard only allows that via the governed path.
  adminFixture(`ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, sku, unit_size, product_form, inventory_unit, current_cost, tier1_price, is_active)
      VALUES (${uuid(product)}, ${sqlText(productName)}, 'PROOF-2395', 'Gal', 'liquid', 'Gal', 6, 10, true);
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked)
      VALUES (${uuid(product)}, 'Main Warehouse', 'Gal', 1000, 100);`);
  assert.equal(scalar(`SELECT count(*) FROM public.accounting_periods
    WHERE status = 'closed' AND period_start <= ${today} + 2 AND period_end >= ${ancient};`), '0',
  'fixture dates must be in open accounting periods');
}

function farmFixture(farm, shipping) {
  return `INSERT INTO public.customers (id, farm_name, contact_name, email, phone, billing_address, shipping_address)
    VALUES (${uuid(farm)}, ${sqlText('Proof ' + farm.slice(-4))}, 'Proof Grower', 'farm2395@example.invalid',
      ${sqlText(phone)}, ' Billing 2395 ', ${sqlText(shipping)});`;
}

function fixture(number, {
  farm = id(0xc000 + number), owner = driver, scheduled = oldDate, status = 'in_progress', newFarm = true, shipping = ' Shipping 2395 ',
  insertDelivery = true,
} = {}) {
  const d = {
    id: id(0xd000 + number), order: id(0xe000 + number), line: id(0xf000 + number),
    item: id(0x10000 + number), farm, owner, number,
  };
  const orderSql = `${newFarm ? farmFixture(farm, shipping) : ''}
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw, salesman_id, order_date)
      VALUES (${uuid(d.order)}, '2395-O-${number}', ${uuid(farm)}, 'confirmed', false, ${uuid(admin)}, ${scheduled});
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed,
        quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit, total_price, profit, net_margin)
      VALUES (${uuid(d.line)}, ${uuid(d.order)}, ${uuid(product)}, ${sqlText(productName)}, 'Gal', 2, 0, 2, 10, 6, 20, 8, 40);`;
  const deliverySql = `INSERT INTO public.deliveries
       (id, delivery_number, order_id, customer_id, created_by, assigned_driver, scheduled_date, status)
      VALUES (${uuid(d.id)}, '2395-D-${number}', ${uuid(d.order)}, ${uuid(farm)}, ${uuid(admin)},
        ${owner ? uuid(owner) : 'NULL'}, ${scheduled}, 'scheduled');
    INSERT INTO public.delivery_items (id, delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      VALUES (${uuid(d.item)}, ${uuid(d.id)}, ${uuid(d.line)}, ${uuid(product)}, 2, 0, 'Gal');
    ${status === 'scheduled' ? '' : `UPDATE public.deliveries SET status = ${sqlText(status)} WHERE id = ${uuid(d.id)};`}`;
  adminFixture(orderSql + (insertDelivery ? deliverySql : ''));
  return d;
}

function linesSeen(d) {
  return [{ order_item_id: d.line, product_id: product, quantity: 2, delivered: 2 }];
}

function uploadTicket(d) {
  const photoId = id(0x20000 + d.number);
  const key = `delivery-photos/${d.id}/ticket.jpg`;
  // The harness has a storage.objects catalog, without the Storage HTTP endpoint.
  // Seed the uploaded image metadata, then record the photo as the assigned driver.
  psql(`INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('delivery-photos', ${sqlText(key)}, ${sqlText(d.owner)}, '{"mimetype":"image/jpeg","size":1024}');`);
  assert.equal(write(d.owner, `INSERT INTO public.delivery_photos
    (id, delivery_id, storage_path, image_url, uploaded_by, caption, sort_order, lines_seen)
    VALUES (${uuid(photoId)}, ${uuid(d.id)}, ${sqlText(key)}, ${sqlText(key)}, ${uuid(d.owner)},
      'Signed paper delivery ticket', 0, ${json(linesSeen(d))})`, 'save ticket photo'), photoId);
  return photoId;
}

function completion(d, { start = false, email = false, deliveredOn = ticketDay } = {}) {
  const photoId = uploadTicket(d);
  const key = `2395-complete-${d.number}`;
  const args = `p_delivery_id => ${uuid(d.id)}, p_signed_by => 'Proof Grower', p_performed_by => ${uuid(d.owner)},
    p_quantities => ${json({ [d.item]: 2 })}, p_idempotency_key => ${sqlText(key)},
    p_evidence => 'paper_ticket', p_evidence_ref => ${sqlText(photoId)}, p_lines_seen => ${json(linesSeen(d))}`;
  return start
    ? `public.start_and_complete_delivery(${args}, p_delivered_on => ${date(deliveredOn)})`
    : `public.complete_delivery(${args}, p_completed_at => ${ticket(date(deliveredOn))}, p_email_receipt => ${email})`;
}

function rowStamp(d) {
  return scalar(`SELECT COALESCE(completion_recorded_at::text, 'NULL') FROM public.deliveries WHERE id = ${uuid(d.id)};`);
}

function statusOf(d) {
  return scalar(`SELECT status FROM public.deliveries WHERE id = ${uuid(d.id)};`);
}

function completeAndCheck(d, expression, { final = true } = {}) {
  const before = scalar('SELECT clock_timestamp();');
  const result = call(d.owner, expression, `complete ${d.number}`, true);
  const after = scalar('SELECT clock_timestamp();');
  assert.equal(result.status, 'completed');
  assert.equal(result.delivery_id, d.id);
  const recorded = final
    ? `AND completion_recorded_at BETWEEN ${stamp(before)} AND ${stamp(after)}`
    : '';
  assert.equal(scalar(`SELECT (status = 'completed' AND completed_at = ${ticket(date(ticketDay))}
    ${recorded})::text FROM public.deliveries WHERE id = ${uuid(d.id)};`), 'true', 'ticket and completion clock');
  const rows = lookup(d.owner, d.farm);
  assert.deepEqual(rows.map((row) => row.id), final ? [d.farm] : [], 'overdue farm scope after completion');
  if (final) assert.equal(rows[0].phone, phone);
  return result;
}

function accounting(d) {
  return JSON.parse(scalar(`SELECT jsonb_build_object(
    'delivery_date', (d.completed_at AT TIME ZONE 'America/Chicago')::date,
    'invoice_dates', (SELECT COALESCE(jsonb_agg(i.invoice_date ORDER BY i.invoice_date), '[]'::jsonb)
       FROM public.invoices i WHERE i.delivery_id = d.id AND i.deleted_at IS NULL),
    'movements', (SELECT COALESCE(jsonb_agg(jsonb_build_object('type', t.transaction_type, 'quantity', t.quantity,
         'product', t.product_id, 'from', t.from_location, 'to', t.to_location)
         ORDER BY t.transaction_type, t.quantity, t.product_id, t.from_location, t.to_location), '[]'::jsonb)
       FROM public.inventory_transactions t WHERE t.delivery_id = d.id),
    'receipts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('recipient', c.email,
         'requested_by', q.requested_by, 'delivered_on', q.receipt->>'delivered_on') ORDER BY c.email), '[]'::jsonb)
       FROM public.delivery_receipt_queue q JOIN public.customers c ON c.id = q.customer_id
       WHERE q.delivery_id = d.id)
  ) FROM public.deliveries d WHERE d.id = ${uuid(d.id)};`));
}

function voidStop(d) {
  call(admin, `public.void_delivery(${uuid(d.id)}, 'Proof undo', ${uuid(admin)}, '2395-void-${d.number}')`, 'void delivery', true);
  assert.equal(statusOf(d), 'voided');
}

let ticketDay;
function offlineCases(d) {
  const action = id('2395ac');
  const key = '2395-offline';
  const staged = call(driver, `public.stage_offline_action(${uuid(action)}, 'complete_delivery', ${uuid(d.id)}, 1,
    now(), jsonb_build_object('signed_by', 'Proof Grower', 'completed_at', ${ticket(date(ticketDay))}),
    '${key}', (SELECT updated_at FROM public.deliveries WHERE id = ${uuid(d.id)}))`, 'stage offline', true);
  assert.equal(staged.status, 'received');
  assert.equal(rowStamp(d), 'NULL');
  const stagedAt = scalar('SELECT clock_timestamp();');
  psql('SELECT pg_sleep(1);');
  const processedAt = scalar('SELECT clock_timestamp();');
  assert.equal(scalar(`SELECT (${stamp(processedAt)} - ${stamp(stagedAt)} >= interval '1 second')::text;`), 'true');

  // process_offline_action forwards no evidence. The current completion RPC
  // does not write a fresh completion without it, even when a photo exists.
  const process = `public.process_offline_action(${uuid(action)}, '${key}')`;
  const result = call(driver, process, 'process offline', true);
  assert.equal(result.status, 'needs_review');
  assert.equal(result.failure_code, 'PAYLOAD_INVALID');
  assert.equal(statusOf(d), 'in_progress');
  assert.equal(rowStamp(d), 'NULL');
  const effects = accounting(d);
  assert.deepEqual(effects.movements, []);
  assert.deepEqual(effects.receipts, []);
  assert.equal(attempt(driver, asUser(`PERFORM ${process};`), { commit: true }), 'P0001|OFFLINE_ACTION_NEEDS_REVIEW');
  assert.equal(rowStamp(d), 'NULL');
  assert.deepEqual(accounting(d), effects);
}

function session(sql) {
  const process = spawn('docker', PSQL, { cwd: ROOT });
  let out = '';
  process.stdout.on('data', (chunk) => { out += chunk; });
  process.stderr.on('data', (chunk) => { out += chunk; });
  process.stdin.on('error', () => {}); // Process errors surface through done and out.
  const done = new Promise((resolve, reject) => {
    process.once('error', reject);
    process.once('close', (status) => resolve({ status, out }));
  });
  // Observe failures even if the other session fails first.
  done.catch(() => {});
  process.stdin.write(sql + '\n');
  return { process, done };
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 100; i += 1) {
    if (scalar(predicate) === 'true') return;
    await delay(100);
  }
  assert.fail(label);
}

async function proveLockWait(d) {
  const expression = completion(d);
  const holder = session(`SET application_name = '2395-holder'; SET idle_in_transaction_session_timeout = '25s';
    BEGIN; SELECT id FROM public.deliveries WHERE id = ${uuid(d.id)} FOR UPDATE;`);
  let writer;
  try {
    await waitFor(`SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name = '2395-holder'
      AND state = 'idle in transaction' AND query LIKE '%FOR UPDATE%')::text;`, 'holder never acquired the delivery row');
    writer = session(`SET application_name = '2395-writer'; SET statement_timeout = '25s';
      BEGIN;
      SELECT 'START|' || now()::text;
      ${claims(d.owner)}
      SET LOCAL ROLE authenticated;
      SELECT 'RESULT|' || (${expression})::text;
      COMMIT;`);
    writer.process.stdin.end();
    await waitFor(`SELECT EXISTS (
      SELECT FROM pg_stat_activity w JOIN pg_stat_activity h ON h.pid = ANY(pg_blocking_pids(w.pid))
      WHERE w.application_name = '2395-writer' AND h.application_name = '2395-holder')::text;`,
    'the real completion never waited on the delivery row');

    holder.process.stdin.end(`SELECT clock_timestamp() + interval '1 second' AS release_floor \\gset
SELECT pg_sleep_until(:'release_floor'::timestamptz);
COMMIT;
SELECT 'FLOOR|' || :'release_floor';\n`);
    const [a, b] = await Promise.all([holder.done, writer.done]);
    assert.equal(a.status, 0, a.out);
    assert.equal(b.status, 0, b.out);
    const floor = /^FLOOR\|(.+)$/m.exec(a.out)?.[1]?.trim();
    const started = /^START\|(.+)$/m.exec(b.out)?.[1]?.trim();
    const result = /^RESULT\|(.+)$/m.exec(b.out)?.[1];
    assert.ok(floor && started && result, a.out + b.out);
    assert.equal(JSON.parse(result).status, 'completed');
    assert.equal(scalar(`SELECT (${stamp(started)} < ${stamp(floor)}
      AND completion_recorded_at >= ${stamp(floor)})::text FROM public.deliveries WHERE id = ${uuid(d.id)};`),
    'true', 'a blocked completion must use the write clock, after the holder sleep');
  } finally {
    holder.process.stdin.destroy();
    holder.process.kill();
    writer?.process.stdin.destroy();
    writer?.process.kill();
  }
}

function retryAndDirectWrites(cases) {
  for (const [d, expression, original] of cases) {
    const recordedAt = rowStamp(d);
    const effects = accounting(d);
    assert.deepEqual(call(d.owner, expression, 'exact completion retry', true), original);
    assert.equal(rowStamp(d), recordedAt, 'same-key retry keeps the exact stamp');
    assert.deepEqual(accounting(d), effects, 'same-key retry adds no movements or receipts');
  }

  const [d] = cases[0];
  const recordedAt = rowStamp(d);
  const target = `WHERE id = ${uuid(d.id)}`;
  assert.equal(write(admin, `UPDATE public.deliveries SET delivery_notes = 'Proof edit' ${target}`, 'admin notes edit'), d.id);
  assert.equal(rowStamp(d), recordedAt);
  for (const who of [admin, rep]) {
    assert.equal(write(who, `UPDATE public.deliveries SET completion_recorded_at = ${fakeStamp} ${target}`, 'discard supplied stamp'), d.id);
    assert.equal(rowStamp(d), recordedAt);
  }

  const fresh = fixture(51, { insertDelivery: false });
  const insertWithStamp = (status) => `INSERT INTO public.deliveries
    (id, delivery_number, order_id, customer_id, created_by, assigned_driver, scheduled_date, status, completion_recorded_at)
    VALUES (${uuid(fresh.id)}, '2395-D-51', ${uuid(fresh.order)}, ${uuid(fresh.farm)},
      ${uuid(admin)}, ${uuid(driver)}, ${oldDate}, '${status}', ${fakeStamp})`;
  const evidenceGuard = /^23514\|COMPLETION_EVIDENCE_REQUIRED:/;
  assert.match(attempt(admin, asUser(insertWithStamp('completed') + ';')), evidenceGuard);
  assert.equal(write(admin, insertWithStamp('scheduled'), 'direct scheduled insert'), fresh.id);
  assert.equal(rowStamp(fresh), 'NULL');

  const direct = fixture(53);
  assert.match(attempt(admin, asUser(`UPDATE public.deliveries SET status = 'completed',
    completed_at = ${ticket(date(ticketDay))}, completion_recorded_at = ${fakeStamp}
    WHERE id = ${uuid(direct.id)};`)), evidenceGuard);
  assert.equal(statusOf(direct), 'in_progress');
  assert.equal(rowStamp(direct), 'NULL');

  // The live table's evidence guard disallows direct completed inserts, even
  // for an admin. Exercise the stamp function's INSERT arm on a scratch table.
  assert.equal(probe(admin, `CREATE TEMP TABLE stamp_insert (status text, completion_recorded_at timestamptz) ON COMMIT DROP;
    CREATE TRIGGER stamp_insert BEFORE INSERT ON stamp_insert FOR EACH ROW
      EXECUTE FUNCTION public._stamp_delivery_completion_recorded_at();
    t := clock_timestamp()::text;
    INSERT INTO stamp_insert VALUES ('completed', ${fakeStamp});
    v := (SELECT (completion_recorded_at BETWEEN t::timestamptz AND clock_timestamp())::text FROM stamp_insert);`,
  'completed INSERT trigger branch'), 'true');

  voidStop(d);
  assert.equal(rowStamp(d), recordedAt, 'void preserves stamp');
  expectFarm(driver, d.farm, false);
}

function fixDeliveryLifecycle() {
  const original = fixture(61);
  completeAndCheck(original, completion(original));
  const originalStamp = rowStamp(original);
  const preview = call(admin, `public.preview_fix_delivery(${uuid(original.id)})`, 'preview Fix Delivery');
  assert.equal(preview.can_fix, true, JSON.stringify(preview.refusals));
  assert.ok(preview.plan_token);
  const fixed = call(admin, `public.fix_delivery(${uuid(original.id)}, 'Proof correction', ${sqlText(preview.plan_token)}, '2395-fix')`, 'Fix Delivery', true);
  assert.equal(fixed.success, true);
  assert.equal(statusOf(original), 'voided');
  assert.equal(rowStamp(original), originalStamp);
  assert.equal(scalar(`SELECT count(*) FROM public.deliveries WHERE order_id = ${uuid(original.order)};`), '1',
    'Fix Delivery itself creates no replacement');
  expectFarm(driver, original.farm, false);

  const created = call(admin, `public.create_delivery_with_items(${uuid(original.order)}, ${uuid(original.farm)},
    ${date(ticketDay)}, ${json([{ order_item_id: original.line, product_id: product, quantity: 2, unit_size: 'Gal' }])},
    p_assigned_driver => ${uuid(driver2)}, p_idempotency_key => '2395-create-replacement')`, 'New Delivery', true);
  assert.match(created.delivery_id, /^[a-f0-9-]{36}$/);
  assert.notEqual(created.delivery_id, original.id);
  const replacement = { ...original, id: created.delivery_id, owner: driver2, number: 62,
    item: scalar(`SELECT id FROM public.delivery_items WHERE delivery_id = ${uuid(created.delivery_id)};`) };
  assert.equal(scalar(`SELECT order_id::text || '|' || assigned_driver::text FROM public.deliveries
    WHERE id = ${uuid(replacement.id)};`), `${original.order}|${driver2}`);
  assert.equal(scalar(`SELECT assigned_driver FROM public.deliveries WHERE id = ${uuid(original.id)};`), driver);
  completeAndCheck(replacement, completion(replacement, { start: true }));
  expectFarm(driver2, replacement.farm, true);
  expectFarm(driver, replacement.farm, false);
}

// An actual UTC CURRENT_DATE cut-off always differs from Chicago midnight.
const utcStart = "(CURRENT_DATE - 1)::timestamp AT TIME ZONE 'UTC'";
function utcDiscriminator(final) {
  // Compare the two lookup rules at the RPC transaction's actual clock time.
  const start = "((now() AT TIME ZONE 'America/Chicago')::date - 1)::timestamp AT TIME ZONE 'America/Chicago'";
  const cases = [
    [`LEAST(${utcStart}, ${start})`, 'NULL', final ? `${start} < ${utcStart}` : `${utcStart} < ${start}`],
    ['now()', `(${start} - interval '1 microsecond')`, final ? 'false' : 'true'],
    [ticket(ancient), 'now()', final ? 'true' : 'false'],
  ].map(([completed, recorded, expected], i) => ({
    completed, recorded, expected, farm: id(0xc710 + i), delivery: id(0xd710 + i),
  }));
  const result = probe(driver, `SET LOCAL TimeZone = 'UTC';
    ${cases.map(({ farm }) => farmFixture(farm, ' Shipping 2395 ')).join('\n')}
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver,
                                   scheduled_date, status, completed_at${final ? ', completion_recorded_at' : ''})
      VALUES ${cases.map(({ delivery, farm, completed, recorded }, i) => `(${uuid(delivery)}, '2395-clock-${i}',
        gen_random_uuid(), ${uuid(farm)}, ${uuid(admin)}, ${uuid(driver)}, ${ancient}, 'completed',
        ${completed}${final ? ', ' + recorded : ''})`).join(',\n')};
    SET LOCAL session_replication_role = origin;
    ${asUser(`r := ${lookupSql(cases.map(({ farm }) => farm))};`)}
    v := ((${utcStart} <> ${start}) AND ${cases.map(({ farm, expected }) => `(EXISTS (
      SELECT FROM jsonb_array_elements(r->'rows') e WHERE e->>'id' = ${sqlText(farm)}) = (${expected}))`).join(' AND ')})::text;`,
  'UTC cut-off discriminator');
  assert.equal(result, 'true');
}

function windowBoundaries(older) {
  const cases = [
    ['stamp at cutoff', 't::timestamptz', ticket(ancient), ancient, true],
    ['stamp before cutoff', "t::timestamptz - interval '1 microsecond'", ticket(ancient), ancient, false],
    ['legacy at cutoff', 'NULL', 't::timestamptz', ancient, true],
    ['legacy before cutoff', 'NULL', "t::timestamptz - interval '1 microsecond'", ancient, false],
    ['expired stamp suppresses recent ticket (old lookup includes)', "t::timestamptz - interval '1 microsecond'", 'now()', ancient, false],
    ['scheduled at cutoff', ticket(ancient), ticket(ancient), "timezone('America/Chicago', t::timestamptz)::date", true],
    ['scheduled before cutoff', ticket(ancient), ticket(ancient), "timezone('America/Chicago', t::timestamptz)::date - 1", false],
    ['recent stamp with ancient ticket (old lookup excludes)', 'now()', ticket(ancient), ancient, true],
  ].map(([label, recorded, completed, scheduled, visible], i) => ({
    label, recorded, completed, scheduled, visible, farm: id(0xc700 + i), delivery: id(0xd700 + i),
  }));
  for (const zone of ['UTC', 'Pacific/Kiritimati']) {
    const result = probe(driver, `SET LOCAL TimeZone = ${sqlText(zone)};
      t := public._driver_lookup_window_start(now())::text;
      ${cases.map(({ farm }) => farmFixture(farm, ' Shipping 2395 ')).join('\n')}
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver,
                                      status, scheduled_date, completed_at, completion_recorded_at) VALUES
        ${cases.map(({ delivery, farm, scheduled, completed, recorded }, i) => `(${uuid(delivery)},
          '2395-window-${i}', gen_random_uuid(), ${uuid(farm)}, ${uuid(admin)}, ${uuid(driver)},
          'completed', ${scheduled}, ${completed}, ${recorded})`).join(',\n')};
      SET LOCAL session_replication_role = origin;
      ${asUser(`r := ${lookupSql(cases.map(({ farm }) => farm))};`)}
      v := r->'rows';`, `window in ${zone}`);
    const rows = JSON.parse(result);
    for (const { label, farm, visible } of cases) {
      assert.equal(rows.some((row) => row.id === farm), visible, `${zone}: ${label}`);
    }
    assert.equal(rows.length, cases.filter(({ visible }) => visible).length);
  }
  utcDiscriminator(true);

  // The elapsed-time case also supplies P9's older stop. Only this fixed-time
  // fixture gets a seeded stamp. P9 only reads it and uses real writers for
  // the other stops, with every delivery trigger enabled.
  adminFixture(`SET LOCAL session_replication_role = replica;
    UPDATE public.deliveries SET completion_recorded_at = now() - interval '3 days' WHERE id = ${uuid(older.id)};
    SET LOCAL session_replication_role = origin;`);
  assert.notEqual(rowStamp(older), 'NULL');
  expectFarm(driver, older.farm, false);
}

function controlledInstants() {
  const cases = [
    ['Chicago just before midnight', '2027-12-02 23:59:59.999999 America/Chicago', '2027-12-01 06:00+00'],
    ['Chicago midnight', '2027-12-03 00:00 America/Chicago', '2027-12-02 06:00+00'],
    ['UTC just before midnight', '2027-12-02 23:59:59.999999+00', '2027-12-01 06:00+00'],
    ['UTC midnight', '2027-12-03 00:00+00', '2027-12-01 06:00+00'],
    ['spring transition', '2027-03-14 12:00 America/Chicago', '2027-03-13 06:00+00'],
    ['spring yesterday before the switch', '2027-03-15 12:00 America/Chicago', '2027-03-14 06:00+00'],
    ['spring yesterday after the switch', '2027-03-16 12:00 America/Chicago', '2027-03-15 05:00+00'],
    ['fall transition', '2027-11-07 12:00 America/Chicago', '2027-11-06 05:00+00'],
    ['fall yesterday before the switch', '2027-11-08 12:00 America/Chicago', '2027-11-07 05:00+00'],
    ['fall yesterday after the switch', '2027-11-09 12:00 America/Chicago', '2027-11-08 06:00+00'],
  ];
  for (const [label, at, expected] of cases) {
    assert.equal(scalar(`SELECT (public._driver_lookup_window_start(${stamp(at)}) = ${stamp(expected)})::text;`), 'true', label);
  }
}

function perFarm(expired) {
  assert.notEqual(rowStamp(expired), 'NULL');
  expectFarm(driver, expired.farm, false);
  const future = fixture(92, { farm: expired.farm, newFarm: false, scheduled: `${today} + 2`, status: 'scheduled' });
  expectFarm(driver, expired.farm, true);
  // void_delivery requires a completed stop. Keep the future schedule date,
  // complete this second stop, then use the real void RPC.
  const futureCompletion = completion(future, { start: true });
  completeAndCheck(future, futureCompletion);
  voidStop(future);
  expectFarm(driver, expired.farm, false);

  const first = fixture(93);
  const second = fixture(94, { farm: first.farm, newFarm: false });
  completeAndCheck(first, completion(first));
  completeAndCheck(second, completion(second));
  voidStop(first);
  expectFarm(driver, first.farm, true);
  assert.equal(statusOf(second), 'completed');
}

function exactContact(d) {
  return JSON.parse(scalar(`SELECT jsonb_build_object(
    'id', id, 'farm_name', farm_name, 'phone', phone, 'email', email,
    'address', COALESCE(NULLIF(btrim(shipping_address), ''), NULLIF(btrim(billing_address), '')),
    'billing_address', NULLIF(btrim(billing_address), ''), 'shipping_address', NULLIF(btrim(shipping_address), '')
  ) FROM public.customers WHERE id = ${uuid(d.farm)};`));
}

function authorityCases(completed) {
  const ship = fixture(101, { status: 'scheduled' });
  const bill = fixture(102, { status: 'scheduled', shipping: '   ' });
  const other = fixture(103, { status: 'scheduled', owner: driver2 });
  const unassigned = fixture(104, { status: 'scheduled', owner: null });
  const deleted = fixture(105, { status: 'scheduled' });
  adminFixture(`UPDATE public.deliveries SET deleted_at = now() WHERE id = ${uuid(deleted.id)};`);
  const cancelled = fixture(106, { status: 'cancelled', scheduled: today });
  const inactiveDelivery = fixture(107, { status: 'scheduled', owner: inactive });
  adminFixture(`UPDATE public.profiles SET is_active = false WHERE id = ${uuid(inactive)};`);
  const all = [ship, bill, other, unassigned, deleted, cancelled, inactiveDelivery].map((d) => d.farm);
  assert.deepEqual(lookup(driver, ...all), [exactContact(ship), exactContact(bill)]);
  assert.equal(lookup(driver, bill.farm)[0].address, 'Billing 2395');
  assert.equal(lookup(driver, ship.farm)[0].address, 'Shipping 2395');
  const denied = (who, expression) => attempt(who, asUser(`PERFORM ${expression};`));
  for (const who of [inactive, admin, rep, applicator]) {
    assert.equal(denied(who, lookupSql(who === inactive ? [inactiveDelivery.farm] : all)),
      '42501|Not authorized to view farm contacts');
  }
  assert.equal(attempt(driver, `SET LOCAL ROLE anon; PERFORM ${lookupSql(all)};`),
    '42501|permission denied for function get_driver_customers');
  assert.equal(probe(driver, asUser(`v := (SELECT count(*)::text FROM public.customers WHERE id = ANY(${ids(...all)}));`),
    'direct customers read'), '0');

  const many = (n) => `public.get_driver_customers(ARRAY[${uuid(ship.farm)}] ||
    ARRAY(SELECT md5('2395-missing-' || g)::uuid FROM generate_series(1, ${n - 1}) g))`;
  assert.deepEqual(call(driver, many(500), '500 ids').rows, [exactContact(ship)]);
  assert.equal(denied(driver, many(501)), '22023|Pass up to 500 farm ids');
  const originalPages = scalar(`SELECT quote_nullable(denied_pages) FROM public.profiles WHERE id = ${uuid(driver)};`);
  for (const [pages, allowed] of [[['deliveries'], true], [['my-route'], true], [['deliveries', 'my-route'], false]]) {
    // Only an admin may change denied_pages (PROFILE_ROLE_LOCK), so set them as the admin first.
    adminFixture(`UPDATE public.profiles SET denied_pages = ARRAY[${pages.map(sqlText).join(', ')}] WHERE id = ${uuid(driver)};`);
    const result = attempt(driver, `${asUser(`r := ${lookupSql([ship.farm])};`)} v := jsonb_array_length(r->'rows')::text;`);
    assert.equal(result, allowed ? 'ok|1' : '42501|Not authorized to view farm contacts');
  }
  adminFixture(`UPDATE public.profiles SET denied_pages = ${originalPages}::text[] WHERE id = ${uuid(driver)};`);

  const before = rowStamp(completed);
  expectFarm(driver, completed.farm, true);
  expectFarm(driver2, completed.farm, false);
  assert.equal(write(admin, `UPDATE public.deliveries SET assigned_driver = ${uuid(driver2)}
    WHERE id = ${uuid(completed.id)}`, 'admin reassigns completed row'), completed.id);
  assert.equal(rowStamp(completed), before);
  expectFarm(driver, completed.farm, false);
  expectFarm(driver2, completed.farm, true);

  const grants = [
    ['public.get_driver_customers(uuid[])', false, true, true],
    ['public._driver_lookup_window_start(timestamptz)', false, false, false],
    ['public._stamp_delivery_completion_recorded_at()', false, false, false],
  ];
  for (const [signature, ...expected] of grants) {
    const flags = ['anon', 'authenticated', 'service_role'].map((role) =>
      `has_function_privilege('${role}', ${sqlText(signature)}, 'EXECUTE')`);
    assert.deepEqual(JSON.parse(scalar(`SELECT jsonb_build_array(${flags.join(', ')});`)), expected, signature);
  }
}

function pageFor(who, d) {
  const page = call(who, `public.get_deliveries_keyset_page(${today}, ${today} - 6,
    p_customer_id => ${uuid(d.farm)}, p_limit => 1)`, 'Deliveries keyset');
  assert.equal(page.success, true);
  assert.equal(page.total_count, 1);
  assert.equal(page.next_cursor, null);
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].id, d.id);
  assert.ok(Array.isArray(page.summary.strip));
  for (const key of ['visible_count', 'open_count', 'scheduled_today', 'in_progress', 'completed_this_week']) {
    assert.equal(typeof page.summary[key], 'number', key);
  }
  return page.rows[0];
}

const pageRoles = [admin, rep, driver];
function keysetRows(legacy, savedBefore, completed) {
  for (const who of pageRoles) {
    const { completion_recorded_at: oldStamp, ...legacyRow } = pageFor(who, legacy);
    assert.equal(oldStamp, null);
    assert.deepEqual(legacyRow, savedBefore.get(who), 'all pre-existing keys and values are retained');
    const row = pageFor(who, completed);
    assert.ok(row.completion_recorded_at);
    assert.deepEqual(Object.keys(row).sort(), [...Object.keys(legacyRow), 'completion_recorded_at'].sort());
    assert.equal(row.customer_name, exactContact(completed).farm_name);
  }
}

function catalogState() {
  return scalar(`SELECT jsonb_build_object(
    'triggers', (SELECT jsonb_agg(jsonb_build_array(tgname, pg_get_triggerdef(oid), tgenabled) ORDER BY tgname)
      FROM pg_trigger WHERE tgrelid = 'public.deliveries'::regclass AND NOT tgisinternal
        AND tgname <> 'zzz_stamp_delivery_completion_recorded_at'),
    'policies', (SELECT jsonb_agg(jsonb_build_array(tablename, policyname, permissive, roles, cmd, md5(qual), md5(with_check))
      ORDER BY tablename, policyname) FROM pg_policies
      WHERE schemaname = 'public' AND tablename IN ('deliveries', 'customers'))
  );`);
}

function currentDriverFlows() {
  const open = fixture(121, { owner: null, status: 'scheduled' });
  const available = call(driver, 'public.get_available_deliveries_for_driver()', 'driver available deliveries');
  const row = available.rows.find((entry) => entry.id === open.id);
  assert.ok(row, "the driver's open-stop list still shows an unassigned delivery");
  assert.equal(row.customer_name, exactContact(open).farm_name);
  assert.equal(Object.hasOwn(row, 'phone'), false, 'the available list has labels only');
  expectFarm(driver, open.farm, false);

  const attemptWithoutDriver = completion({ ...open, owner: admin }, { start: true })
    .replace(`p_performed_by => ${uuid(admin)}`, `p_performed_by => ${uuid(driver)}`);
  assert.match(attempt(driver, asUser(`PERFORM ${attemptWithoutDriver};`)), /\|Not authorized to complete this delivery/);
  assert.equal(statusOf(open), 'scheduled');
  assert.equal(rowStamp(open), 'NULL');
  assert.deepEqual(accounting(open).movements, []);

  call(driver, `public.reassign_delivery(${uuid(open.id)}, ${uuid(driver)}, NULL, '2395-take')`, 'take open delivery', true);
  expectFarm(driver, open.farm, true);
  expectFarm(driver2, open.farm, false);
  assert.equal(probe(driver, asUser(`UPDATE public.deliveries SET delivery_notes = 'Driver edit'
    WHERE id = ${uuid(open.id)}; GET DIAGNOSTICS n = ROW_COUNT; v := n::text;`), 'driver direct write'), '0');
}

function checkSmoke(file, sentinel = 'SMOKE_PASS_ROLLBACK') {
  const result = docker(PSQL, { input: fileText(path.join(ROOT, 'scripts', 'smoke', file)), allowFailure: true });
  if (sentinel === 'SMOKE_PASS_ROLLBACK') {
    assert.equal(result.status, 3, `${file}: ${output(result)}`);
    assert.match(result.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\r?$/m, file);
  } else {
    assert.equal(result.status, 0, `${file}: ${output(result)}`);
    assert.equal(result.stdout.trim().split(/\r?\n/).at(-1), sentinel, file);
  }
}

function regressionChain() {
  // The older migration-specific executables stop at their own historical
  // bodies. Those pins ran during replay. P1/P6/P9/P10 and these existing
  // business chains exercise their current guarantees with #2395 installed.
  currentDriverFlows();
  proveDeliveryUndo();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (${uuid(id('2395a2'))}, '2395-second-admin@example.invalid', '{"full_name":"2395 Second Admin","role":"admin"}');`);
  // smoke-delivery-order-void-replay-binding-batch3b.sql is container-only and pinned to its own historical schema
  // by its own prover (its fixtures complete without the evidence later migrations require), so it is not run here.
  // smoke-delivery-completion-notice.sql belongs to prove-delivery-completion-notice-concurrency-local.mjs and its
  // historical schema (its 'Ea' product predates the current unit rules), so it is not run on the final schema here.
  checkSmoke('smoke-driver-farm-lookup-chain.sql');
}

function applyCandidate() {
  const auto = apply();
  assert.notEqual(auto.status, 0, 'autocommit must fail');
  assert.match(output(auto), /PREFLIGHT_FAIL: run this file as one transaction/);
  const applied = apply(['-1']);
  assert.equal(applied.status, 0, output(applied));
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  const again = apply(['-1']);
  assert.notEqual(again.status, 0, 're-apply must fail');
  assert.match(output(again), /DRIVER_LOOKUP_COMPLETION_BASELINE_DRIFT/);
}

try {
  const files = readdirSync(MIGRATIONS).filter((file) => /^\d{14}_.+\.sql$/.test(file)).sort();
  assert.deepEqual(files.filter((file) => file.slice(0, 14) >= CANDIDATE.slice(0, 14)), [CANDIDATE],
    'the reserved migration must be unique and last on the actual release base');
  buildContainer({ stopBefore: CANDIDATE });
  seedPeopleAndStock();
  ticketDay = scalar(`SELECT ${oldDate};`);

  const baseline = fixture(1);
  completeAndCheck(baseline, completion(baseline, { email: true }), { final: false });
  const before = accounting(baseline);
  assert.equal(before.delivery_date, ticketDay);
  assert.deepEqual(before.invoice_dates, [ticketDay]);
  assert.equal(before.movements.length, 1);
  assert.equal(before.movements[0].type, 'delivered');
  assert.equal(before.movements[0].quantity, 2);
  assert.deepEqual(before.receipts, [{ recipient: 'farm2395@example.invalid', requested_by: driver, delivered_on: ticketDay }]);
  const older = fixture(91, { status: 'scheduled', scheduled: `${today} - 3` });
  const threeDaysAgo = scalar(`SELECT ${today} - 3;`);
  assert.equal(call(driver, completion(older, { start: true, deliveredOn: threeDaysAgo }), 'legacy older stop', true).status, 'completed');
  const baselinePages = new Map(pageRoles.map((who) => [who, pageFor(who, baseline)]));
  const preflightCatalog = catalogState();
  utcDiscriminator(false);

  applyCandidate();
  assert.equal(catalogState(), preflightCatalog, 'existing delivery trigger definitions and row security policies are unchanged');
  assert.equal(rowStamp(baseline), 'NULL', 'the migration does not backfill an old completion');
  expectFarm(driver, baseline.farm, false);

  const paper = fixture(11);
  const paperCall = completion(paper, { email: true });
  const paperResult = completeAndCheck(paper, paperCall);
  const list = fixture(21, { status: 'scheduled' });
  const listCall = completion(list, { start: true });
  const listResult = completeAndCheck(list, listCall);
  assert.equal(listResult.started, true);
  const offline = fixture(22);
  uploadTicket(offline);
  offlineCases(offline);
  assert.deepEqual(accounting(paper), before, 'same paper-ticket dates, stock movements and receipt as baseline');
  console.log('[P1–P3] paper-ticket writers and accounting, with the existing offline refusal');

  const blocked = fixture(41);
  await proveLockWait(blocked);
  keysetRows(baseline, baselinePages, paper);
  retryAndDirectWrites([[paper, paperCall, paperResult], [list, listCall, listResult]]);
  fixDeliveryLifecycle();
  console.log('[P4–P6] lock wait, committed retries, direct writers and Fix Delivery');

  windowBoundaries(older);
  controlledInstants();
  perFarm(older);
  authorityCases(blocked);
  console.log('[P7–P11] Chicago window, farm scope, caller authority and keyset row shape');
  regressionChain();
  console.log('[P12] existing delivery undo and replay flows plus the farm-lookup smoke chain on the final schema');
  console.log('DRIVER_LOOKUP_COMPLETION_RECORDED_AT_PROOF_PASS');
} finally {
  removeContainer();
}
