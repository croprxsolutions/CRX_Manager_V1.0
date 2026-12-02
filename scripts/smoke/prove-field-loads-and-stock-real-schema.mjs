#!/usr/bin/env node
/**
 * Disposable real-schema proof for the field loads and stock migration.
 * The database is rebuilt from the checked-in production baseline, all pre-candidate
 * migrations are replayed in release order, and the candidate is applied locally.
 * Docker networking is disabled; no remote database URL or Supabase project is used.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attempt, buildContainer, docker, id, NAME, psql, refuse as harnessRefuse, removeContainer, ROOT, scalar,
  seedUsers, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270413210000_field_loads_and_stock.sql';
const STAGING_REF = 'origin/staging';
const PROOF_DIR = process.env.FIELD_LOADS_PROOF_DIR || 'C:\\CRX_wt\\field-db-proof\\2.1';
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
function disallowedMigrationChanges() {
  const result = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', 'supabase/migrations'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error('git status failed before proof: ' + result.stderr);
  const records = result.stdout.split(String.fromCharCode(0));
  const changed = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record) continue;
    const status = record.slice(0, 2);
    const file = record.slice(3);
    if (file !== 'supabase/migrations/' + CANDIDATE) changed.push(file);
    if (status.includes('R') || status.includes('C')) {
      const source = records[++i] ?? '';
      if (source && source !== 'supabase/migrations/' + CANDIDATE) changed.push(source);
    }
  }
  return [...new Set(changed)];
}
const disallowedChanges = disallowedMigrationChanges();
if (disallowedChanges.length) {
  console.error('FIELD_LOADS_PROOF_REFUSED: only ' + CANDIDATE + ' may be modified or untracked under supabase/migrations.');
  for (const file of disallowedChanges) console.error('  ' + file);
  process.exit(1);
}
const SQL = readFileSync(CANDIDATE_PATH, 'utf8').replaceAll('\r\n', '\n');
const HASH = createHash('sha256').update(SQL, 'utf8').digest('hex');
const OUT = [];
const CASES = [];
let customerCollisionProof = null;
const u = (n) => id(n);
const USERS_EXTRA = { inactive: u('a5'), entity: u('a6'), applicator2: u('a7'), applicator3: u('a8'), deniedRep: u('a9'), admin2: u('aa') };
const C = {
  customer: u('c1'), customer2: u('c2'), vendorId: u('c3'), warehouseId: u('c4'), vehicle: u('c5'), vehicle2: u('c6'),
  saveField: u('c7'), vendorOtherId: u('c8'), vendorArchived: u('c9'), quote: u('401'), quoteSection: u('402'),
  quoteOff: u('403'), quoteSectionOff: u('404'), quoteAbsent: u('405'), quoteSectionAbsent: u('406'),
  quoteSiblingSection: u('407'), quoteRaceSection: u('408'),
  crewMixer: u('309'), crewMixerMember1: u('30a'), crewMixerMember2: u('30b'),
  overrideJob: u('e5'),
  liquid: u('b1'), liquid2: u('b2'), dryProduct: u('b3'), missing: u('b4'), directInvoiceProduct: u('b5'),
  j1: u('d1'), j2: u('d2'), short: u('d3'), vendorJob: u('d4'), vendor2Job: u('d5'),
  sub: u('d6'), carry1: u('d7'), carry2: u('d8'), carry3: u('d9'), batchDone: u('da'), old: u('db'), directOld: u('e6'),
  batchScheduledComplete: u('d30'), batchScheduledInvoice: u('d31'), batchProgressInvoice: u('d32'), batchBillingVoid: u('d33'),
  raceJob: u('dc'), completionRace: u('dd'), dryJob: u('de'), noConversion: u('df'), warehouseJob: u('e0'),
  cancel: u('e1'), delete: u('e2'), blendBatch: u('e3'), blendOld: u('e4'),
  receivingRaceJob: u('d10'), lateJob: u('d11'), cancelRaceFirst: u('d12'), deleteRaceFirst: u('d13'), rainEndJob: u('d14'), sameRaceJob: u('d15'),
  line1: u('f1'), line2: u('f2'), lineShort: u('f3'), lineVendor: u('f4'), lineVendor2: u('f5'),
  lineSub: u('f6'), lineCarry1: u('f7'), lineCarry2: u('f8'), lineCarry3: u('f9'), lineBatch: u('fa'), lineBatchBillingVoid: u('115'),
  lineOld: u('fb'), lineRace1: u('fc'), lineRace2: u('fd'), lineDry: u('fe'), lineNoConversion: u('ff'),
  lineWarehouse: u('101'), lineCancel: u('102'), lineDelete: u('103'), lineBlendBatch: u('104'), lineBlendOld: u('105'),
  lineReceiveRace1: u('109'), lineReceiveRace2: u('10a'), lineRainEnd: u('10b'), lineSameRace1: u('10c'), lineSameRace2: u('10d'),
  load1: u('201'), loadRace: u('202'), loadShort: u('203'), loadVendor: u('204'), loadSub: u('205'),
  carrySource: u('206'), carryA: u('207'), carryB: u('208'), loadWarehouse: u('209'), loadDry: u('20a'),
  loadMissing: u('20b'), loadCancel: u('20c'), loadDelete: u('20d'), blendTicket1: u('20e'),
  blendTicket2: u('20f'), blendTicket3: u('210'), blendTicket4: u('211'), blendTicket5: u('212'), blendTicket6: u('213'), loadMixerDup: u('21e'),
  loadVendorSubstitute: u('214'), loadReceiveRace: u('215'), loadLate: u('216'), loadBlendBatch: u('21b'), loadSameRace: u('21c'), loadBookingSibling: u('21d'),
  loadCancelRaceFirst: u('217'), loadDeleteRaceFirst: u('218'), loadCancelRaceLast: u('219'), loadDeleteRaceLast: u('21a'),
  deliveryRaceJob: u('d16'), deliveryLoadJob: u('d17'), rigRaceJob: u('d19'),
  deliveryRaceLine1: u('10e'), deliveryRaceLine2: u('10f'), deliveryLoadLine1: u('110'), deliveryLoadLine2: u('111'),
  deliveryRaceOrder1: u('501'), deliveryRaceOrder2: u('502'), deliveryLoadOrder: u('503'),
  deliveryLoadReverseOrder: u('504'),
  deliveryRaceItem1a: u('511'), deliveryRaceItem1b: u('512'), deliveryRaceItem2a: u('513'), deliveryRaceItem2b: u('514'),
  deliveryLoadItemA: u('515'), deliveryLoadItemB: u('516'), deliveryLoadReverseItemA: u('517'), deliveryLoadReverseItemB: u('518'),
  deliveryRace1: u('521'), deliveryRace2: u('522'), deliveryLoad: u('523'),
  deliveryLoadReverse: u('524'),
  deliveryRace1LineA: u('531'), deliveryRace1LineB: u('532'), deliveryRace2LineA: u('533'), deliveryRace2LineB: u('534'),
  deliveryLoadLineA: u('535'), deliveryLoadLineB: u('536'), deliveryLoadReverseLineA: u('537'), deliveryLoadReverseLineB: u('538'),
  deliveryLoadReverseJob: u('d18'), deliveryLoadReverseChem1: u('112'), deliveryLoadReverseChem2: u('113'),
  loadMixerDupReverse: u('21f'),
  po: u('301'), poItem: u('302'), poRace: u('303'), poRaceItem1: u('304'), poRaceItem2: u('305'),
  customerTextPo: u('740'), poConflictLinked: u('741'), poConflictBilled: u('742'),
  poConflictLinkedVendor: u('743'), poConflictBillVendor: u('744'), poConflictBill: u('745'),
  poProduct: u('747'), billingProduct: u('748'),
  directInvoiceOldJob: u('d22'), directInvoiceOldLine: u('114'),
  linkedInvoiceJob: u('d23'), linkedInvoiceLoad: u('222'), linkedInvoiceTicket: u('223'), linkedInvoice: u('224'),
  linkedInvoiceConfirmLoad: u('227'),
  directInvoiceUnbilledInvoice: u('228'),
  directInvoiceOldTicket: u('225'), directInvoiceBatchTicket: u('226'),
};
const WAREHOUSE_NAME = '2.1 Proof Warehouse';
const MAIN = 'Main Warehouse';
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const refuse = (statement) => harnessRefuse(statement.endsWith(';') ? statement : `${statement};`);
const cInput = (product, amount, extra = {}) => ({ product_id: product, amount, unit: 'gal', ...extra });
const callSaveJob = (job, payload, fields, chemicals, actor, key) =>
  `public.save_job(${job ? `'${job}'::uuid` : 'NULL'}, ${q(JSON.stringify(payload))}::jsonb,
    ${q(JSON.stringify(fields))}::jsonb, ${q(JSON.stringify(chemicals))}::jsonb,
    '${actor}'::uuid, ${key === null ? 'NULL' : q(key)})`;
const callConfirm = ({ load, jobs, inputs, key, vehicle = C.vehicle, finished = 100, water = 0, leftover = 0, disposition = 'ran_dry', actorName = '[UNDO] Applicator' }) => {
  const submittedInputs = inputs.length ? inputs : [cInput(C.missing, 1, { unit: 'cup' })];
  const leftoverSql = leftover === null ? 'NULL' : String(leftover);
  const dispositionSql = disposition === null ? 'NULL' : q(disposition);
  return `public.confirm_field_load('${load}'::uuid, '${vehicle}'::uuid, ${q(actorName)}, ${finished}, ${water}, ${leftoverSql}, ${dispositionSql}, ARRAY[${jobs.map((x) => `'${x}'::uuid`).join(',')}], ${q(JSON.stringify(submittedInputs))}::jsonb, ${q(key)})`;
};
const callAdd = (load, revision, inputs, key) =>
  `public.add_to_field_load('${load}'::uuid, '${revision}'::uuid, ${q(JSON.stringify(inputs))}::jsonb, ${key === null ? 'NULL' : q(key)})`;
const callCorrect = (load, revision, inputs, key, reason = 'proof correction') =>
  `public.correct_field_load('${load}'::uuid, '${revision}'::uuid, ${q(reason)}, ${q(JSON.stringify(inputs))}::jsonb, ${key === null ? 'NULL' : q(key)})`;
const callLeftover = (load, revision, amount, disposition, key) =>
  `public.record_field_load_leftover('${load}'::uuid, '${revision}'::uuid, ${amount}, ${q(disposition)}, ${key === null ? 'NULL' : q(key)})`;
// Any active applicator is in scope while a load has an open batch job; closing them (rolled back) leaves only assigned crew in scope.
const closeLoadJobs = (load) => `PERFORM set_config('app.admin_override','true',true); FOR u IN SELECT job_id FROM public.field_load_jobs WHERE load_id='${load}' LOOP PERFORM set_config('crx.field_review_close',u::text,true); UPDATE public.jobs SET status='completed' WHERE id=u; END LOOP;`;
// Direct table writes are revoked for authenticated; trigger guards are probed as the owner.
const refuseAsOwner = (stmt) => `BEGIN ${stmt}; t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END;`;
const asUser = (stmt) => `SET LOCAL ROLE authenticated; ${stmt} RESET ROLE;`;

function say(line) { OUT.push(line); console.log(line); }
function recordCase(number, name, expected, observed, pass = true) {
  CASES.push({ number, name, expected, observed, pass });
  say(`CASE ${String(number).padStart(2, '0')} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  assert.ok(pass, `case ${number} failed: ${name}; expected ${expected}; observed ${observed}`);
}
function successful(raw, label) {
  assert.ok(raw.startsWith('ok|'), `${label} failed: ${raw}`);
  return raw.slice(3);
}
function resultNotice(result) {
  return result.stderr.match(/RESULT\|([^\r\n]*)/)?.[1] ?? '';
}
function refused(raw, label, expectedText) {
  const message = raw.startsWith('ok|') ? raw.slice(3) : raw;
  assert.notEqual(message, 'NOT REFUSED', `${label} unexpectedly succeeded`);
  if (expectedText) assert.ok(message.includes(expectedText), `${label} returned ${message}, expected ${expectedText}`);
  return message;
}
function setupFixtures({ usersSeeded = false } = {}) {
  if (!usersSeeded) seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${USERS_EXTRA.inactive}', 'field-inactive@example.invalid', '{"full_name":"[UNDO] Inactive Applicator","role":"applicator"}'::jsonb),
    ('${USERS_EXTRA.entity}', 'field-entity@example.invalid', '{"full_name":"[UNDO] Entity","role":"entity_recipient"}'::jsonb),
    ('${USERS_EXTRA.applicator2}', 'field-app-2@example.invalid', '{"full_name":"[UNDO] Applicator 2","role":"applicator"}'::jsonb),
    ('${USERS_EXTRA.applicator3}', 'field-app-3@example.invalid', '{"full_name":"[UNDO] Applicator 3","role":"applicator"}'::jsonb),
    ('${USERS_EXTRA.deniedRep}', 'field-denied-rep@example.invalid', '{"full_name":"[UNDO] Jobs Denied Rep","role":"sales_rep"}'::jsonb),
    ('${USERS_EXTRA.admin2}', 'field-admin-2@example.invalid', '{"full_name":"[UNDO] Admin 2","role":"admin"}'::jsonb);`);
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET is_active = false WHERE id = '${USERS_EXTRA.inactive}';
    UPDATE public.profiles SET role = 'entity_recipient' WHERE id = '${USERS_EXTRA.entity}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true, denied_pages = ARRAY['jobs'] WHERE id = '${USERS_EXTRA.deniedRep}';
  COMMIT;`);
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES
      ('${C.customer}', '[UNDO] Field Proof Farm', true), ('${C.customer2}', '[UNDO] Field Proof Farm 2', true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active)
      VALUES ('${C.saveField}', '${C.customer}', '[UNDO] Field Save Proof', 100, true);
    INSERT INTO public.vendors (id, name) VALUES
      ('${C.vendorId}', '[UNDO] Field Proof Supplier'), ('${C.vendorOtherId}', '[UNDO] Field Proof Supplier 2'),
      ('${C.vendorArchived}', '[UNDO] Archived Field Supplier');
    UPDATE public.vendors SET deleted_at = now() WHERE id = '${C.vendorArchived}';
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, is_active) VALUES
      ('${C.liquid}', '[UNDO] Liquid Proof', 'liquid', 'gal', 'gal', 'gal', true),
      ('${C.liquid2}', '[UNDO] Liquid Proof 2', 'liquid', 'gal', 'gal', 'gal', true),
      ('${C.dryProduct}', '[UNDO] Dry Proof', 'dry', 'oz', 'oz', 'oz', true),
      ('${C.missing}', '[UNDO] Missing Conversion Proof', 'liquid', 'bag', 'bag', 'bag', true),
      ('${C.poProduct}', '[UNDO] Legacy Customer PO Receipt Proof', 'liquid', 'gal', 'gal', 'gal', true),
      ('${C.billingProduct}', '[UNDO] Batch Billing Proof', 'liquid', 'gal', 'gal', 'gal', true);
    UPDATE public.products SET current_cost = 25 WHERE id = '${C.billingProduct}';
    INSERT INTO public.products(id,product_name,sku,product_form,inventory_unit,unit_size,rate_unit,container_unit,
        current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
      VALUES ('${C.directInvoiceProduct}','[UNDO] Direct Invoice Proof','FL21-R10-DI','liquid','Gal','Gal','Gal','Gal',
        30,50,50,50,true,false);
    INSERT INTO public.warehouses (id, name, is_active, is_default) VALUES ('${C.warehouseId}', '${WAREHOUSE_NAME}', true, false)
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES
      ('${C.vehicle}', '[UNDO] Proof Rig', 'ground', 'active'), ('${C.vehicle2}', '[UNDO] Proof Rig 2', 'ground', 'active');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${C.liquid}', '${MAIN}', 100, 0, 0), ('${C.liquid}', '${WAREHOUSE_NAME}', 50, 0, 0),
             ('${C.liquid2}', '${MAIN}', 100, 0, 0), ('${C.dryProduct}', '${MAIN}', 10, 0, 0)
      ON CONFLICT (product_id, location) DO UPDATE SET quantity_available = EXCLUDED.quantity_available,
        quantity_prebooked = 0, quantity_on_order = 0;
    SET LOCAL session_replication_role = origin;
  COMMIT;
  BEGIN;
  UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by) VALUES
    ('${C.j1}', 'FL21-001', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.j2}', 'FL21-002', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.short}', 'FL21-003', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.vendorJob}', 'FL21-004', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.vendor2Job}', 'FL21-005', '${C.customer2}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.sub}', 'FL21-006', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.carry1}', 'FL21-007', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.carry2}', 'FL21-008', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.carry3}', 'FL21-009', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.batchDone}', 'FL21-010', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.raceJob}', 'FL21-012', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle2}', 100, '${USERS.admin}'),
    ('${C.dryJob}', 'FL21-014', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.noConversion}', 'FL21-015', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.warehouseJob}', 'FL21-016', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.cancel}', 'FL21-017', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 0, '${USERS.admin}'),
    ('${C.delete}', 'FL21-018', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 0, '${USERS.admin}'),
    ('${C.blendBatch}', 'FL21-019', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
    ('${C.receivingRaceJob}', 'FL21-021', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle2}', 100, '${USERS.admin}'),
    ('${C.lateJob}', 'FL21-022', '${C.customer}', current_date, 'in_progress', '${USERS_EXTRA.applicator2}', '${C.vehicle2}', 100, '${USERS.admin}'),
    ('${C.cancelRaceFirst}', 'FL21-023', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 0, '${USERS.admin}'),
    ('${C.deleteRaceFirst}', 'FL21-024', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 0, '${USERS.admin}'),
    ('${C.rainEndJob}', 'FL21-025', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 0, '${USERS.admin}'),
     ('${C.sameRaceJob}', 'FL21-026', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle2}', 100, '${USERS.admin}'),
      ('${C.deliveryLoadJob}', 'FL21-027', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle2}', 100, '${USERS.admin}'),
      ('${C.rigRaceJob}', 'FL21-029', '${C.customer}', current_date, 'scheduled', '${USERS.applicator}', '${C.vehicle2}', 0, '${USERS.admin}'),
      ('${C.batchScheduledComplete}', 'FL21-030', '${C.customer}', current_date, 'scheduled', '${USERS.applicator}', '${C.vehicle}', 1, '${USERS.admin}'),
      ('${C.batchScheduledInvoice}', 'FL21-031', '${C.customer}', current_date, 'scheduled', '${USERS.applicator}', '${C.vehicle}', 1, '${USERS.admin}'),
      ('${C.batchProgressInvoice}', 'FL21-032', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 1, '${USERS.admin}'),
      ('${C.batchBillingVoid}', 'FL21-033', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 1, '${USERS.admin}');
  UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by) VALUES
    ('${C.old}', 'FL21-011', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 29, '${USERS.admin}'),
     ('${C.directOld}', 'FL21-OLD-DIRECT', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 0, '${USERS.admin}'),
     ('${C.blendOld}', 'FL21-020', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle}', 100, '${USERS.admin}'),
     ('${C.completionRace}', 'FL21-OLD-RACE', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle2}', 1, '${USERS.admin}'),
     ('${C.deliveryRaceJob}', 'FL21-DELIVERY-RACE', '${C.customer}', current_date, 'in_progress', '${USERS.applicator}', '${C.vehicle2}', 1, '${USERS.admin}');
  UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
  INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      customer_supplied, source_vendor_id, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse) VALUES
    ('${C.line1}', '${C.j1}', '${C.liquid}', 58, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.line2}', '${C.j2}', '${C.liquid}', 58, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineShort}', '${C.short}', '${C.liquid}', 58, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineVendor}', '${C.vendorJob}', '${C.liquid}', 5, 'gal', 1, 'gal', false, '${C.vendorId}', 2500, 5000, 0, '${MAIN}'),
    ('${C.lineVendor2}', '${C.vendor2Job}', '${C.liquid}', 10, 'gal', 1, 'gal', true,
      (SELECT id FROM public.vendors WHERE is_customer_source IS TRUE), 0, 0, 1, '${MAIN}'),
    ('${C.lineSub}', '${C.sub}', '${C.liquid}', 58, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineCarry1}', '${C.carry1}', '${C.liquid}', 58, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineCarry2}', '${C.carry2}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineCarry3}', '${C.carry3}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineBatch}', '${C.batchDone}', '${C.missing}', 2, 'cup', 1, 'cup', false, NULL, 100, 200, 0, '${MAIN}'),
    ('${C.lineOld}', '${C.old}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineRace1}', '${C.raceJob}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineRace2}', '${C.raceJob}', '${C.liquid2}', 3, 'gal', 2, 'gal', false, NULL, 2500, 5000, 1, '${MAIN}'),
    ('${C.lineDry}', '${C.dryJob}', '${C.dryProduct}', 1, 'oz', 1, 'oz', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineNoConversion}', '${C.noConversion}', '${C.missing}', 2, 'cup', 1, 'cup', false, NULL, 100, 200, 0, '${MAIN}'),
    ('${C.lineWarehouse}', '${C.warehouseJob}', '${C.liquid}', 5, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineBlendBatch}', '${C.blendBatch}', '${C.liquid}', 3, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineBlendOld}', '${C.blendOld}', '${C.liquid}', 3, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineReceiveRace1}', '${C.receivingRaceJob}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineReceiveRace2}', '${C.receivingRaceJob}', '${C.liquid2}', 3, 'gal', 1, 'gal', false, NULL, 2500, 5000, 1, '${MAIN}'),
    ('${C.lineRainEnd}', '${C.rainEndJob}', '${C.liquid}', 1, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
    ('${C.lineSameRace1}', '${C.sameRaceJob}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
     ('${C.lineSameRace2}', '${C.sameRaceJob}', '${C.liquid2}', 3, 'gal', 1, 'gal', false, NULL, 2500, 5000, 1, '${MAIN}'),
     ('${C.deliveryLoadLine1}', '${C.deliveryLoadJob}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
     ('${C.deliveryLoadLine2}', '${C.deliveryLoadJob}', '${C.liquid2}', 3, 'gal', 1, 'gal', false, NULL, 2500, 5000, 1, '${MAIN}'),
     ('${C.lineBatchBillingVoid}', '${C.batchBillingVoid}', '${C.billingProduct}', 1, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}');
  INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      customer_supplied, source_vendor_id, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
     VALUES ('${u('106')}', '${C.completionRace}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
            ('${u('107')}', '${C.completionRace}', '${C.liquid2}', 3, 'gal', 2, 'gal', false, NULL, 2500, 5000, 1, '${MAIN}'),
            ('${C.deliveryRaceLine1}', '${C.deliveryRaceJob}', '${C.liquid}', 2, 'gal', 1, 'gal', false, NULL, 2500, 5000, 0, '${MAIN}'),
            ('${C.deliveryRaceLine2}', '${C.deliveryRaceJob}', '${C.liquid2}', 3, 'gal', 2, 'gal', false, NULL, 2500, 5000, 1, '${MAIN}');
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, created_by, stock_path)
    VALUES ('${C.overrideJob}', 'FL21-OVERRIDE', '${C.customer}', current_date, 'scheduled', '${USERS.applicator}', '${C.vehicle}', 1, '${USERS.admin}', 'at_completion');
  INSERT INTO public.quotes (id, quote_number, customer_id, created_by, status, is_planned)
    VALUES ('${C.quote}', 'FL21-QUOTE-PROOF', '${C.customer}', '${USERS.admin}', 'draft', true),
           ('${C.quoteOff}', 'FL21-QUOTE-OFF', '${C.customer}', '${USERS.admin}', 'draft', true),
           ('${C.quoteAbsent}', 'FL21-QUOTE-ABSENT', '${C.customer}', '${USERS.admin}', 'draft', true);
  INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order)
    VALUES ('${C.quoteSection}', '${C.quote}', '[UNDO] Field Source Proof', 0),
           ('${C.quoteSiblingSection}', '${C.quote}', '[UNDO] At-completion Sibling', 1),
           ('${C.quoteRaceSection}', '${C.quote}', '[UNDO] Batch Sibling Race', 2),
           ('${C.quoteSectionOff}', '${C.quoteOff}', '[UNDO] Switch Off Proof', 0),
           ('${C.quoteSectionAbsent}', '${C.quoteAbsent}', '[UNDO] Missing Switch Proof', 0);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost,
      total_units_needed, price_unit, acres, actual_rate, rate_unit)
    VALUES ('${C.quote}', '${C.quoteSection}', '${C.liquid}', 0, 2.50, 1.25, 5, 'gal', 10, 0.5, 'gal'),
           ('${C.quote}', '${C.quoteSection}', '${C.liquid2}', 1, 3.00, 1.50, 5, 'gal', 10, 0.5, 'gal'),
           ('${C.quote}', '${C.quoteSiblingSection}', '${C.liquid}', 0, 2.50, 1.25, 5, 'gal', 10, 0.5, 'gal'),
           ('${C.quote}', '${C.quoteSiblingSection}', '${C.liquid2}', 1, 3.00, 1.50, 5, 'gal', 10, 0.5, 'gal'),
           ('${C.quote}', '${C.quoteRaceSection}', '${C.liquid}', 0, 2.50, 1.25, 5, 'gal', 10, 0.5, 'gal'),
           ('${C.quote}', '${C.quoteRaceSection}', '${C.liquid2}', 1, 3.00, 1.50, 5, 'gal', 10, 0.5, 'gal'),
           ('${C.quoteOff}', '${C.quoteSectionOff}', '${C.liquid}', 0, 2.50, 1.25, 5, 'gal', 10, 0.5, 'gal'),
            ('${C.quoteAbsent}', '${C.quoteSectionAbsent}', '${C.liquid}', 0, 2.50, 1.25, 5, 'gal', 10, 0.5, 'gal');
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.purchase_orders(id,po_number,vendor,status,created_by) VALUES
    ('${C.poRace}','FL21-RECEIVE-RACE','[UNDO] Supplier','submitted','${USERS.admin}');
   INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${C.crewMixer}','[UNDO] Duplicate Mixer Name Crew','${USERS.admin}');
   INSERT INTO public.ground_crew_members(id,crew_id,name,profile_id,is_active) VALUES
     ('${C.crewMixerMember1}','${C.crewMixer}','[UNDO] Shared Mixer',NULL,true),
     ('${C.crewMixerMember2}','${C.crewMixer}','[UNDO] Shared Mixer',NULL,true);
   INSERT INTO public.purchase_order_items(id,purchase_order_id,product_id,quantity_ordered,quantity_received,unit_cost,unit_size)
     VALUES ('${C.poRaceItem1}','${C.poRace}','${C.liquid}',1000,0,1,'gal'),
             ('${C.poRaceItem2}','${C.poRace}','${C.liquid2}',1000,0,1,'gal');
  COMMIT;`);
  assert.equal(scalar(`SELECT count(*) FROM public.jobs WHERE stock_path = 'batch' AND id IN ('${C.j1}','${C.vendorJob}','${C.warehouseJob}');`), '3');
  assert.equal(scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled';`), 'true');
  assert.equal(scalar(`SELECT stock_path FROM public.jobs WHERE id='${C.overrideJob}';`), 'batch', 'insert trigger must override supplied at_completion');
  assert.equal(scalar(`SELECT stock_path FROM public.jobs WHERE id='${C.old}';`), 'at_completion', 'off switch must preserve the old path');
  assert.equal(scalar(`SELECT stock_path FROM public.jobs WHERE id='${C.directOld}';`), 'at_completion', 'direct-close fixture must use the old path');
}

function seedDeliveryRaceFixtures() {
  const line = (id, order, product) => `('${id}','${order}','${product}','[UNDO] H2 stock row',1,1,10,10,0,0,0,10,'gal')`;
  const deliveryLine = (id, delivery, orderItem, product) => `('${id}','${delivery}','${orderItem}','${product}',4,0,'gal')`;
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.orders(id,order_number,customer_id,status,booking_draw) VALUES
      ('${C.deliveryRaceOrder1}','FL21-H2-D1','${C.customer}','confirmed',false),
      ('${C.deliveryRaceOrder2}','FL21-H2-D2','${C.customer}','confirmed',false),
      ('${C.deliveryLoadOrder}','FL21-H2-D3','${C.customer}','confirmed',false),
      ('${C.deliveryLoadReverseOrder}','FL21-H2-D4','${C.customer}','confirmed',false);
    INSERT INTO public.order_items(id,order_id,product_id,product_name,price_per_unit,cost_per_unit,total_units_needed,
        total_price,profit,net_margin,quantity_delivered,quantity_remaining,unit_size) VALUES
      ${line(C.deliveryRaceItem1a,C.deliveryRaceOrder1,C.liquid)},
      ${line(C.deliveryRaceItem1b,C.deliveryRaceOrder1,C.liquid2)},
      ${line(C.deliveryRaceItem2a,C.deliveryRaceOrder2,C.liquid)},
      ${line(C.deliveryRaceItem2b,C.deliveryRaceOrder2,C.liquid2)},
      ${line(C.deliveryLoadItemA,C.deliveryLoadOrder,C.liquid)},
      ${line(C.deliveryLoadItemB,C.deliveryLoadOrder,C.liquid2)},
      ${line(C.deliveryLoadReverseItemA,C.deliveryLoadReverseOrder,C.liquid)},
      ${line(C.deliveryLoadReverseItemB,C.deliveryLoadReverseOrder,C.liquid2)};
    INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,scheduled_date,status,created_by) VALUES
      ('${C.deliveryRace1}','FL21-H2-D1','${C.deliveryRaceOrder1}','${C.customer}',current_date,'in_progress','${USERS.admin}'),
      ('${C.deliveryRace2}','FL21-H2-D2','${C.deliveryRaceOrder2}','${C.customer}',current_date,'in_progress','${USERS.admin}'),
      ('${C.deliveryLoad}','FL21-H2-D3','${C.deliveryLoadOrder}','${C.customer}',current_date,'in_progress','${USERS.admin}'),
      ('${C.deliveryLoadReverse}','FL21-H2-D4','${C.deliveryLoadReverseOrder}','${C.customer}',current_date,'in_progress','${USERS.admin}');
    INSERT INTO public.delivery_items(id,delivery_id,order_item_id,product_id,quantity,quantity_delivered,unit_size) VALUES
      ${deliveryLine(C.deliveryRace1LineA,C.deliveryRace1,C.deliveryRaceItem1a,C.liquid)},
      ${deliveryLine(C.deliveryRace1LineB,C.deliveryRace1,C.deliveryRaceItem1b,C.liquid2)},
      ${deliveryLine(C.deliveryRace2LineA,C.deliveryRace2,C.deliveryRaceItem2a,C.liquid)},
      ${deliveryLine(C.deliveryRace2LineB,C.deliveryRace2,C.deliveryRaceItem2b,C.liquid2)},
      ${deliveryLine(C.deliveryLoadLineA,C.deliveryLoad,C.deliveryLoadItemA,C.liquid)},
      ${deliveryLine(C.deliveryLoadLineB,C.deliveryLoad,C.deliveryLoadItemB,C.liquid2)},
      ${deliveryLine(C.deliveryLoadReverseLineA,C.deliveryLoadReverse,C.deliveryLoadReverseItemA,C.liquid)},
      ${deliveryLine(C.deliveryLoadReverseLineB,C.deliveryLoadReverse,C.deliveryLoadReverseItemB,C.liquid2)};
    SET LOCAL session_replication_role = origin;
    COMMIT;`);
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.jobs (id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,created_by,stock_path)
      VALUES ('${C.deliveryLoadReverseJob}','FL21-028','${C.customer}',current_date,'in_progress','${USERS.applicator}','${C.vehicle2}',100,'${USERS.admin}','batch');
    INSERT INTO public.job_chemicals (id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,
      cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse) VALUES
      ('${C.deliveryLoadReverseChem1}','${C.deliveryLoadReverseJob}','${C.liquid}',2,'gal',1,'gal',false,NULL,2500,5000,0,'${MAIN}'),
      ('${C.deliveryLoadReverseChem2}','${C.deliveryLoadReverseJob}','${C.liquid2}',3,'gal',1,'gal',false,NULL,2500,5000,1,'${MAIN}');
    SET LOCAL session_replication_role = origin;
    COMMIT;`);
}

function prepareConcurrentSql(uid, statement, marker, role = 'authenticated', applicationName = null, startDelaySeconds = 0.25) {
  return `BEGIN; ${`SELECT set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true); SELECT set_config('request.jwt.claim.sub','${uid}',true);`}
    ${applicationName ? `SELECT set_config('application_name',${q(applicationName)},true);` : ''}
    SELECT '${marker}_START'; SELECT pg_sleep(${startDelaySeconds});
    DO $concurrent$
    DECLARE v jsonb;
    BEGIN
      ${role ? `SET LOCAL ROLE ${role};` : ''}
      ${statement}
      ${role ? 'RESET ROLE;' : ''}
      RAISE NOTICE 'RESULT|ok|%', COALESCE(v::text,'<null>');
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'RESULT|error|%', SQLERRM;
    END
    $concurrent$;
    COMMIT;`;
}
function saveJobAttempt(uid, job, payload, fields, chemicals, key, commit = false) {
  const call = callSaveJob(job, payload, fields, chemicals, uid, key);
  return attempt(uid, `${asUser(`SELECT ${call} INTO r;`)} v:=r::text;`, { commit });
}
function startSql(sql) {
  const args = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
  const child = spawn('docker', args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (x) => { stdout += x; }); child.stderr.on('data', (x) => { stderr += x; });
  child.stdin.end(sql);
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}
async function race(sqlA, sqlB) { return Promise.all([startSql(sqlA), startSql(sqlB)]); }
async function waitForDatabaseSleep(applicationName, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (scalar(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
      WHERE application_name=${q(applicationName)} AND wait_event='PgSleep' AND state='active');`) === 't') return true;
    await new Promise((resolve) => setTimeout(resolve, 15));
  } while (Date.now() < deadline);
  return false;
}
async function waitForDatabaseAdvisoryLock(applicationName, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (scalar(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
      WHERE application_name=${q(applicationName)} AND wait_event_type='Lock'
        AND lower(wait_event)='advisory' AND state='active');`) === 't') return true;
    await new Promise((resolve) => setTimeout(resolve, 15));
  } while (Date.now() < deadline);
  return false;
}
function applyCandidate() {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1'], { input: SQL, allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
function gitText(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}
function stagingTailMigrations() {
  const remoteFiles = gitText(['ls-tree', '-r', '--name-only', STAGING_REF, 'supabase/migrations'])
    .split(/\r?\n/).filter((x) => x.startsWith('supabase/migrations/') && x.endsWith('.sql'));
  const localNames = new Set(readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((x) => x.endsWith('.sql')));
  const tail = remoteFiles.filter((x) => !localNames.has(path.basename(x))).sort();
  const localBeforeCandidate = [...localNames].filter((x) => x < CANDIDATE).sort();
  const latestLocalBeforeCandidate = localBeforeCandidate.at(-1);
  const stagingBeforeCandidate = tail.map((x) => path.basename(x)).filter((x) => x < CANDIDATE);
  assert.ok(stagingBeforeCandidate.every((x) => !latestLocalBeforeCandidate || x > latestLocalBeforeCandidate),
    `staging has a missing pre-candidate migration that cannot be replayed after the local prefix: ${stagingBeforeCandidate.join(', ')}`);
  const stagingAfterCandidate = tail.map((x) => path.basename(x)).filter((x) => x > CANDIDATE);
  assert.equal(stagingAfterCandidate.length, 0,
    `origin/staging has migration(s) after ${CANDIDATE} that are missing locally (${stagingAfterCandidate.join(', ')}); rebase onto origin/staging first`);
  const branchDelta = gitText(['diff', '--name-status', 'HEAD', STAGING_REF, '--', 'supabase/migrations'])
    .split(/\r?\n/).filter(Boolean)
    .filter((x) => path.basename(x.slice(1).trim()) !== CANDIDATE); // the candidate is this branch's own addition
  assert.deepEqual(branchDelta.map((x) => x.slice(1).trim()).sort(), tail.sort(),
    'origin/staging has modified or deleted migration files that this staging-tail replay does not account for');
  assert.ok(tail.length > 0 || localNames.has('20270313003100_whole_item_quantities.sql'),
    'neither this worktree nor origin/staging includes the stated 20270313003100 migration');
  return tail;
}
function applyStagingTail(tail) {
  for (const file of tail) {
    const sql = gitText(['show', `${STAGING_REF}:${file}`]).replaceAll('\r\n', '\n');
    const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1'], {
      input: sql, allowFailure: true,
    });
    assert.equal(r.status, 0, `origin/staging migration ${path.basename(file)} failed:\n${r.stdout}\n${r.stderr}`);
    const stem = path.basename(file, '.sql');
    psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
      VALUES ('${stem.slice(0, 14)}', '${stem}', ARRAY[]::text[])
      ON CONFLICT (version) DO NOTHING;`);
    say(`STAGING_MIGRATION_APPLY_OK ${path.basename(file)}`);
  }
}
function attemptAnon(statement) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
    input: `SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SELECT set_config('request.jwt.claim.sub','',true); SET ROLE anon; ${statement};`,
    allowFailure: true,
  });
}

try {
  mkdirSync(PROOF_DIR, { recursive: true });
  say(`FIELD_LOADS_PROOF_START candidate=${CANDIDATE} sha256=${HASH}`);
  const migrationList = spawnSync(process.execPath, ['scripts/list-post-baseline-migrations.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(migrationList.status, 0, migrationList.stderr);
  const chain = migrationList.stdout.split(/\r?\n/).filter((x) => x.startsWith('supabase/migrations/')).map((x) => path.basename(x));
  const beforeCandidate = chain.filter((x) => x < CANDIDATE);
  const stagingTail = stagingTailMigrations();
  const stagingCommit = gitText(['rev-parse', STAGING_REF]).trim();
  assert.ok(chain.includes(CANDIDATE), `${CANDIDATE} missing from release-order migration list`);
  say(`BASELINE_CHAIN staging_ref=${STAGING_REF}@${stagingCommit}; production baseline + ${beforeCandidate.length} local pre-candidate migrations + ${stagingTail.length} staging-only migrations; both requested baselines resolve to this same ordered file set.`);

  buildContainer({ stopBefore: CANDIDATE, cpuLimit: 0.5 });
  applyStagingTail(stagingTail);
  seedUsers();
  const baselineFiles = [...beforeCandidate, ...stagingTail.map((x) => path.basename(x))];
  assert.equal(scalar(`SELECT count(*) FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`), '0', 'switch must be absent before migration');

  // The seed must stop on a normalized collision in either the active or archived vendor set.
  const collisionVendor = u('7f0');
  psql(`INSERT INTO public.vendors(id,name,deleted_at)
    VALUES ('${collisionVendor}','  cUsToMeR   ',now());`);
  customerCollisionProof = applyCandidate();
  assert.notEqual(customerCollisionProof.status, 0, 'normalized archived Customer-name collision unexpectedly applied');
  assert.match(customerCollisionProof.output, /Cannot create the protected Customer vendor: an active or archived vendor already normalizes to "Customer"/);
  assert.equal(scalar(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='vendors' AND column_name='is_customer_source');`), 'f');
  assert.equal(scalar(`SELECT to_regclass('public.field_loads') IS NULL;`), 't');
  psql(`DELETE FROM public.vendors WHERE id='${collisionVendor}';`);
  say('CUSTOMER_VENDOR_COLLISION_REFUSED normalized archived vendor name; candidate transaction rolled back.');

  // A legacy Customer-text PO is allowed only when it is unlinked and has no live bill.
  psql(`INSERT INTO public.purchase_orders(id,po_number,vendor,status,created_by)
    VALUES ('${C.customerTextPo}','FL21-CUSTOMER-LEGACY','  cUsToMeR   ','submitted','${USERS.admin}');`);
  psql(`INSERT INTO public.vendors(id,name) VALUES ('${C.poConflictLinkedVendor}','[UNDO] R8 linked-PO vendor');
    BEGIN;
    SET LOCAL session_replication_role=replica;
    INSERT INTO public.purchase_orders(id,po_number,vendor,vendor_id,status,created_by)
      VALUES ('${C.poConflictLinked}','FL21-CUSTOMER-LINKED',' Customer ','${C.poConflictLinkedVendor}','draft','${USERS.admin}');
    COMMIT;`);
  const linkedCustomerPoPreflight = applyCandidate();
  assert.notEqual(linkedCustomerPoPreflight.status, 0, 'linked Customer-text PO did not stop Customer seeding');
  assert.match(linkedCustomerPoPreflight.output, /purchase order FL21-CUSTOMER-LINKED is printed as Customer and is linked to a vendor or has a live bill/);
  assert.equal(scalar(`SELECT to_regclass('public.field_loads') IS NULL;`), 't');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    DELETE FROM public.purchase_orders WHERE id='${C.poConflictLinked}';
    DELETE FROM public.vendors WHERE id='${C.poConflictLinkedVendor}'; COMMIT;`);

  psql(`INSERT INTO public.vendors(id,name) VALUES ('${C.poConflictBillVendor}','[UNDO] R8 billed-PO vendor');
    BEGIN;
    SET LOCAL session_replication_role=replica;
    INSERT INTO public.purchase_orders(id,po_number,vendor,status,created_by)
      VALUES ('${C.poConflictBilled}','FL21-CUSTOMER-BILLED','Customer','draft','${USERS.admin}');
    INSERT INTO public.vendor_bills(id,vendor_id,purchase_order_id,bill_number,bill_date,due_date,
        subtotal_cents,adjustment_cents,total_cents,paid_cents,status,created_by)
      VALUES ('${C.poConflictBill}','${C.poConflictBillVendor}','${C.poConflictBilled}','FL21-R8-BILL',current_date,current_date,
        100,0,100,0,'unpaid','${USERS.admin}');
    COMMIT;`);
  const billedCustomerPoPreflight = applyCandidate();
  assert.notEqual(billedCustomerPoPreflight.status, 0, 'live bill on Customer-text PO did not stop Customer seeding');
  assert.match(billedCustomerPoPreflight.output, /purchase order FL21-CUSTOMER-BILLED is printed as Customer and is linked to a vendor or has a live bill/);
  assert.equal(scalar(`SELECT to_regclass('public.field_loads') IS NULL;`), 't');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    DELETE FROM public.vendor_bills WHERE id='${C.poConflictBill}';
    DELETE FROM public.purchase_orders WHERE id='${C.poConflictBilled}';
    DELETE FROM public.vendors WHERE id='${C.poConflictBillVendor}'; COMMIT;`);
  say('CUSTOMER_PO_PREFLIGHT_REFUSED linked and live-billed Customer-text POs; unlinked unbilled legacy PO retained.');

  // D1b mutation proof: an enabled switch refuses the migration and leaves no objects behind.
  psql(`INSERT INTO public.app_settings(setting_key, setting_value) VALUES ('field_batch_stock_enabled','true');`);
  const truePreflight = applyCandidate();
  assert.notEqual(truePreflight.status, 0, `enabled-switch preflight unexpectedly applied: ${truePreflight.output}`);
  assert.match(truePreflight.output, /field_batch_stock_enabled is already true/);
  assert.equal(scalar(`SELECT to_regclass('public.field_loads') IS NULL;`), 't');
  psql(`DELETE FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  say('PREFLIGHT true switch refused; no load table created.');

  const applied = applyCandidate();
  assert.equal(applied.status, 0, `candidate failed to apply:\n${applied.output}`);
  say('MIGRATION_APPLY_OK');
  const reapply = applyCandidate();
  assert.notEqual(reapply.status, 0, 'candidate re-apply unexpectedly succeeded');
  assert.match(reapply.output, /slice 2\.1 objects already exist/);
  say('REAPPLY_REFUSED');
  assert.equal(scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`), 'false');

  setupFixtures({ usersSeeded: true });

  psql(`INSERT INTO public.purchase_order_items(id,purchase_order_id,product_id,quantity_ordered,quantity_received,unit_cost,unit_size)
    VALUES ('${u('746')}','${C.customerTextPo}','${C.poProduct}',1,0,1,'gal');`);
  const legacyCustomerPoReceive = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.receive_po_items('[{"po_item_id":"${u('746')}","quantity":1,"condition":"good"}]'::jsonb,
      '${USERS.admin}'::uuid,'field-r8-legacy-customer-po-receive',false) INTO r;`)} v:=r::text;`, { commit: true }),
  'receipt against a pre-existing Customer-text PO');
  const legacyCustomerPoState = scalar(`SELECT po.status || ':' || poi.quantity_received::text || ':'
    || (po.vendor_id IS NOT NULL)::text FROM public.purchase_orders po
    JOIN public.purchase_order_items poi ON poi.purchase_order_id=po.id WHERE po.id='${C.customerTextPo}';`);
  recordCase('R8-po-legacy-customer', 'pre-existing Customer-text PO remains receivable',
    'the legacy PO receipt commits and moves its item to received without the vendor guard blocking its lifecycle update',
    `result=${legacyCustomerPoReceive}; state=${legacyCustomerPoState}`,
    legacyCustomerPoState.startsWith('fully_received:1:'));

  const f2AdminBatch = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.get_new_job_stock_path() INTO v;`)}`), 'admin new-job stock path');
  const f2RepBatch = successful(attempt(USERS.rep,
    `${asUser(`SELECT public.get_new_job_stock_path() INTO v;`)}`), 'sales rep new-job stock path');
  const f2Denied = [];
  for (const [role, uid] of [
    ['applicator', USERS.applicator], ['inactive_applicator', USERS_EXTRA.inactive],
    ['driver', USERS.driver], ['entity_recipient', USERS_EXTRA.entity], ['jobs_denied_rep', USERS_EXTRA.deniedRep],
  ]) {
    f2Denied.push(refused(attempt(uid,
      `${refuse(`PERFORM public.get_new_job_stock_path()`)} v:=t;`), `new-job stock path ${role}`, 'INSUFFICIENT_ROLE'));
  }
  const f2Anon = attemptAnon('SELECT public.get_new_job_stock_path()');
  assert.notEqual(f2Anon.status, 0, 'anon unexpectedly read the new-job stock path');
  const f2NoLock = scalar(`SELECT (position('FOR SHARE' IN upper(pg_get_functiondef('public.get_new_job_stock_path()'::regprocedure))) = 0)::text;`);
  recordCase('F2-roles', 'new-job stock path reader role and lock boundary',
    'admin and active sales rep with jobs access read batch; applicator, inactive, driver, entity recipient, jobs-denied rep and anon are refused; function takes no setting-row lock',
    `admin=${f2AdminBatch}; rep=${f2RepBatch}; denied=${f2Denied.length}; anon_status=${f2Anon.status}; no_for_share=${f2NoLock}`,
    f2AdminBatch === 'batch' && f2RepBatch === 'batch' && f2Denied.length === 5 && f2Anon.status !== 0 && f2NoLock === 'true');

  const fieldVendorRowsSql = `SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'archived', archived)
      ORDER BY id), '[]'::jsonb) INTO r
    FROM public.get_field_vendor_names(ARRAY['${C.vendorArchived}'::uuid]);`;
  const f3AdminRows = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(fieldVendorRowsSql)} v:=r::text;`), 'admin archived vendor names'));
  const f3RepRows = JSON.parse(successful(attempt(USERS.rep,
    `${asUser(fieldVendorRowsSql)} v:=r::text;`), 'sales rep archived vendor names'));
  const f3Denied = [];
  for (const [role, uid] of [
    ['applicator', USERS.applicator], ['inactive_applicator', USERS_EXTRA.inactive],
    ['driver', USERS.driver], ['entity_recipient', USERS_EXTRA.entity], ['jobs_denied_rep', USERS_EXTRA.deniedRep],
  ]) {
    f3Denied.push(refused(attempt(uid,
      `${refuse(`PERFORM public.get_field_vendor_names(ARRAY['${C.vendorArchived}'::uuid])`)} v:=t;`),
      `field vendor names ${role}`, 'INSUFFICIENT_ROLE'));
  }
  const f3Anon = attemptAnon(`SELECT * FROM public.get_field_vendor_names(ARRAY['${C.vendorArchived}'::uuid])`);
  assert.notEqual(f3Anon.status, 0, 'anon unexpectedly read field vendor names');
  const archivedNameOk = (rows) => rows.length === 1 && rows[0].id === C.vendorArchived
    && rows[0].name === '[UNDO] Archived Field Supplier' && rows[0].archived === true
    && Object.keys(rows[0]).sort().join(',') === 'archived,id,name';
  recordCase('F3', 'archived vendor names safe lookup',
    'admin and active sales rep receive only id/name/archived for archived vendors; applicator, inactive, driver, entity recipient, jobs-denied rep and anon are refused',
    `admin=${JSON.stringify(f3AdminRows)}; rep=${JSON.stringify(f3RepRows)}; denied=${f3Denied.length}; anon_status=${f3Anon.status}`,
    archivedNameOk(f3AdminRows) && archivedNameOk(f3RepRows) && f3Denied.length === 5 && f3Anon.status !== 0);

  // D1/D3: the deployed quote-section scheduler and public save_job both pass through the
  // shared insert trigger. save_job also derives vendor treatment and whole-cent totals in
  // the same transaction as its line rewrite.
  const quoteScheduled = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.create_job_from_quote_section('${C.quote}'::uuid,'${C.quoteSection}'::uuid,'${USERS.admin}'::uuid,'field-quote-create-1') INTO r;`)} v:=r::text;`,
    { commit: true }), 'quote-section scheduler'));
  const quotePath = scalar(`SELECT stock_path FROM public.jobs WHERE id='${quoteScheduled.job_id}';`);
  const quoteSource = scalar(`SELECT string_agg(customer_supplied::text || ':' || COALESCE(source_vendor_id::text,'CRX'), ',' ORDER BY product_id)
    FROM public.job_chemicals WHERE job_id='${quoteScheduled.job_id}';`);
  recordCase('D1-quote', 'quote-section creation trigger', 'real quote scheduler creates a batch job with the default CRX source',
    `job=${quoteScheduled.job_id}; stock_path=${quotePath}; source=${quoteSource}`,
    quotePath === 'batch' && quoteSource.split(',').every((x) => x === 'false:CRX') && quoteSource.split(',').length === 2);

  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  const f2FalsePath = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.get_new_job_stock_path() INTO v;`)}`), 'false-switch new-job stock path');
  const quoteOff = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.create_job_from_quote_section('${C.quoteOff}'::uuid,'${C.quoteSectionOff}'::uuid,'${USERS.admin}'::uuid,'field-quote-off-create-1') INTO r;`)} v:=r::text;`,
    { commit: true }), 'quote-section off-switch scheduler'));
  const quoteOffPath = scalar(`SELECT stock_path FROM public.jobs WHERE id='${quoteOff.job_id}';`);
  recordCase('F2-values', 'new-job stock path reads the release switch',
    'setting true returns batch and false returns at_completion; lookup does not take FOR SHARE',
    `true_admin=${f2AdminBatch}; true_rep=${f2RepBatch}; false=${f2FalsePath}; no_for_share=${f2NoLock}`,
    f2AdminBatch === 'batch' && f2RepBatch === 'batch' && f2FalsePath === 'at_completion' && f2NoLock === 'true');
  recordCase('D1-off-quote', 'quote-section creation while switch is off', 'the real quote-section scheduler creates an at_completion job while the switch is false',
    `job=${quoteOff.job_id}; stock_path=${quoteOffPath}`, quoteOffPath === 'at_completion');

  const quoteSibling = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.create_job_from_quote_section('${C.quote}'::uuid,'${C.quoteSiblingSection}'::uuid,'${USERS.admin}'::uuid,'field-quote-sibling-off-1') INTO r;`)} v:=r::text;`,
    { commit: true }), 'at_completion booking sibling'));
  const quoteSiblingPath = scalar(`SELECT stock_path FROM public.jobs WHERE id='${quoteSibling.job_id}';`);
  const quoteSiblingParent = scalar(`SELECT quote_id::text FROM public.jobs WHERE id='${quoteSibling.job_id}';`);
  psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  const quoteRaceBatch = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.create_job_from_quote_section('${C.quote}'::uuid,'${C.quoteRaceSection}'::uuid,'${USERS.admin}'::uuid,'field-quote-sibling-on-1') INTO r;`)} v:=r::text;`,
    { commit: true }), 'batch booking sibling'));
  const quoteRacePath = scalar(`SELECT stock_path FROM public.jobs WHERE id='${quoteRaceBatch.job_id}';`);
  const quoteRaceParent = scalar(`SELECT quote_id::text FROM public.jobs WHERE id='${quoteRaceBatch.job_id}';`);
  for (const jobId of [quoteScheduled.job_id, quoteSibling.job_id, quoteRaceBatch.job_id]) {
    psql(`SELECT public._sync_job_holds('${jobId}'::uuid,'${USERS.admin}'::uuid);`);
  }
  const siblingDraws = scalar(`SELECT count(*) FROM public.job_product_draws WHERE job_id IN ('${quoteScheduled.job_id}','${quoteSibling.job_id}','${quoteRaceBatch.job_id}');`);
  const siblingHolds = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id IN ('${quoteScheduled.job_id}','${quoteSibling.job_id}','${quoteRaceBatch.job_id}')
      AND hold_type='job' AND is_active;`);
  recordCase('R-booking-siblings', 'real quote-section siblings span both stock paths', 'three scheduled jobs share one planned quote; batch and at_completion paths stay immutable; booking draw and job hold rows exist before any load/completion',
    `batch_job=${quoteScheduled.job_id}; old_sibling=${quoteSibling.job_id}; race_batch=${quoteRaceBatch.job_id}; paths=batch/${quoteSiblingPath}/${quoteRacePath}; parent_ids=${quoteSiblingParent}/${quoteRaceParent}; draws=${siblingDraws}; active_holds=${siblingHolds}`,
    quotePath === 'batch' && quoteSiblingPath === 'at_completion' && quoteRacePath === 'batch'
      && quoteSiblingParent === C.quote && quoteRaceParent === C.quote && Number(siblingDraws) >= 6 && Number(siblingHolds) >= 6);
  psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);

  const sourceFields = [{ field_id: C.saveField, acres_to_treat: 10, sort_order: 0 }];
  const sourceChemicals = [
    { product_id: C.liquid, quantity: 5, unit: 'gal', rate_per_acre: 0.5, rate_unit: 'gal',
      cost_per_unit_cents: 2500, price_per_unit_cents: 5000, customer_supplied: false,
      source_vendor_id: C.vendorId, vendor: '[UNDO] Field Proof Supplier', sort_order: 1, driver: 'rate' },
    { product_id: C.liquid, quantity: 5, unit: 'gal', rate_per_acre: 0.5, rate_unit: 'gal',
      cost_per_unit_cents: 2500, price_per_unit_cents: 5000, customer_supplied: false,
      source_vendor_id: null, sort_order: 0, driver: 'rate' },
  ];
  const sourceJobPayload = {
    customer_id: C.customer, job_date: '2026-11-26', status: 'scheduled',
    notes: '[UNDO] Source-aware field proof', chemicals_source_aware: true,
  };
  const nullSaveKey = refused(saveJobAttempt(USERS.admin, null,
    { ...sourceJobPayload }, sourceFields, sourceChemicals, null), 'batch save without key', 'IDEMPOTENCY_KEY_REQUIRED');
  const sourceSaveRaw = successful(saveJobAttempt(USERS.admin, null, sourceJobPayload,
    sourceFields, sourceChemicals, 'field-save-source-1', true), 'source-aware save_job create');
  const sourceSaved = JSON.parse(sourceSaveRaw);
  const saveJobId = sourceSaved.job_id;
  const saveSummary = scalar(`SELECT j.stock_path || ':' || j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      string_agg(COALESCE(jc.source_vendor_id::text,'CRX') || '=' || jc.customer_supplied::text || '=' || jc.cost_per_unit_cents::text, ',' ORDER BY jc.sort_order)
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${saveJobId}' GROUP BY j.id;`);
  const sourceReplay = JSON.parse(successful(saveJobAttempt(USERS.admin, null, sourceJobPayload,
    sourceFields, sourceChemicals, 'field-save-source-1'), 'source-aware save_job replay'));
  recordCase('D3-save', 'source-aware save_job atomic source and money', 'batch path, outside-vendor line false and priced like CRX stock, CRX line unsupplied, header 25,000/50,000 cents; keyed retry returns same job',
    `job=${saveJobId}; replay_job=${sourceReplay.job_id}; ${saveSummary}; null_key=${nullSaveKey}`,
    sourceSaved.job_id === sourceReplay.job_id && saveSummary.startsWith('batch:25000:50000:')
      && saveSummary.includes(`${C.vendorId}=false=2500`) && saveSummary.includes('CRX=false=2500')
      && nullSaveKey.includes('IDEMPOTENCY_KEY_REQUIRED'));

  const r14CustomerSourceId = scalar(`SELECT id::text FROM public.vendors WHERE is_customer_source IS TRUE;`);
  assert.match(r14CustomerSourceId, /^[0-9a-f-]{36}$/i, 'Customer source vendor must exist');
  const r14Payload = { ...sourceJobPayload, notes: '[UNDO] R14 sales-rep retry across switch-off' };
  const r14Chemicals = [
    { product_id: C.directInvoiceProduct, quantity: 1, unit: 'Gal', rate_per_acre: 0.1, rate_unit: 'Gal',
      cost_per_unit_cents: 0, price_per_unit_cents: 0, source_vendor_id: r14CustomerSourceId,
      sort_order: 0, driver: 'rate' },
    { product_id: C.directInvoiceProduct, quantity: 1, unit: 'Gal', rate_per_acre: 0.1, rate_unit: 'Gal',
      cost_per_unit_cents: 3000, price_per_unit_cents: 5000, source_vendor_id: C.vendorId,
      sort_order: 1, driver: 'rate' },
  ];
  const r14Key = 'field-r14-customer-vendor-retry-off';
  assert.equal(scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`), 'true',
    'R14 batch retry must start with the release switch on');
  const r14First = JSON.parse(successful(saveJobAttempt(USERS.rep, null, r14Payload,
    sourceFields, r14Chemicals, r14Key, true), 'R14 sales-rep batch save'));
  const r14VersionBefore = successful(attempt(USERS.rep,
    `${asUser(`SELECT public.job_edit_version('${r14First.job_id}'::uuid) INTO r;`)} v:=r::text;`), 'R14 batch edit version before retry');
  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  let r14RetryRaw;
  try {
    r14RetryRaw = saveJobAttempt(USERS.rep, null, r14Payload, sourceFields, r14Chemicals, r14Key);
  } finally {
    psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  }
  const r14Retry = r14RetryRaw.startsWith('ok|') ? JSON.parse(r14RetryRaw.slice(3)) : null;
  const r14VersionAfter = successful(attempt(USERS.rep,
    `${asUser(`SELECT public.job_edit_version('${r14First.job_id}'::uuid) INTO r;`)} v:=r::text;`), 'R14 batch edit version after retry');
  const r14Stored = scalar(`SELECT j.stock_path || ':' || j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      string_agg(v.name || '=' || jc.customer_supplied::text || '=' || jc.cost_per_unit_cents::text || '=' || jc.price_per_unit_cents::text,
        '|' ORDER BY jc.sort_order)
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id
    JOIN public.vendors v ON v.id=jc.source_vendor_id
    WHERE j.id='${r14First.job_id}' GROUP BY j.id;`);
  const r14Jobs = scalar(`SELECT count(*) FROM public.jobs WHERE notes='${r14Payload.notes}';`);
  const r14Receipts = scalar(`SELECT count(*) FROM public.idempotency_keys
    WHERE operation='save_job' AND idempotency_key='${r14Key}';`);
  recordCase('R14', 'sales-rep batch save retry keeps its resolved stock path after switch-off',
    'same keyed request replays one batch job with unchanged edit version; Customer stays 0/0 and the outside-vendor line stays 3000/5000 cents; switch is restored on',
    `first=${r14First.job_id}; retry=${r14Retry?.job_id ?? r14RetryRaw}; replayed=${r14Retry?.replayed ?? false}; jobs=${r14Jobs}; receipts=${r14Receipts}; version_same=${r14VersionBefore === r14VersionAfter}; stored=${r14Stored}; switch=${scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`)}`,
    r14Retry?.job_id === r14First.job_id && r14Retry.replayed === true && r14Jobs === '1' && r14Receipts === '1'
      && r14VersionBefore === r14VersionAfter && r14Stored === 'batch:3000:5000:Customer=true=0=0|[UNDO] Field Proof Supplier=false=3000=5000'
      && scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`) === 'true');

  const r14bPayload = { ...sourceJobPayload, notes: '[UNDO] R14 sales-rep retry across switch-on' };
  const r14bChemicals = [{ product_id: C.directInvoiceProduct, quantity: 1, unit: 'Gal', rate_per_acre: 0.1, rate_unit: 'Gal',
    cost_per_unit_cents: 3000, price_per_unit_cents: 5000, sort_order: 0, driver: 'rate' }];
  const r14bKey = 'field-r14-at-completion-retry-on';
  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  let r14bFirst;
  let r14bRetryRaw;
  try {
    r14bFirst = JSON.parse(successful(saveJobAttempt(USERS.rep, null, r14bPayload,
      sourceFields, r14bChemicals, r14bKey, true), 'R14b sales-rep at-completion save'));
    psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
    r14bRetryRaw = saveJobAttempt(USERS.rep, null, r14bPayload, sourceFields, r14bChemicals, r14bKey);
  } finally {
    psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  }
  const r14bRetry = r14bRetryRaw.startsWith('ok|') ? JSON.parse(r14bRetryRaw.slice(3)) : null;
  const r14bCount = scalar(`SELECT count(*) FROM public.jobs WHERE notes='${r14bPayload.notes}';`);
  const r14bStored = scalar(`SELECT j.stock_path || ':' || j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      jc.customer_supplied::text || ':' || jc.cost_per_unit_cents::text || ':' || jc.price_per_unit_cents::text
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${r14bFirst.job_id}';`);
  recordCase('R14b', 'sales-rep at-completion retry keeps its resolved stock path after switch-on',
    'same keyed request replays one at-completion job with its original priced line; switch remains on',
    `first=${r14bFirst.job_id}; retry=${r14bRetry?.job_id ?? r14bRetryRaw}; replayed=${r14bRetry?.replayed ?? false}; jobs=${r14bCount}; stored=${r14bStored}; switch=${scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`)}`,
    r14bRetry?.job_id === r14bFirst.job_id && r14bRetry.replayed === true && r14bCount === '1'
      && r14bStored === 'at_completion:3000:5000:false:3000:5000'
      && scalar(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`) === 'true');

  const f1ExistingVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${saveJobId}'::uuid) INTO r;`)} v:=r::text;`), 'F1 existing batch edit version'));
  const f1ExistingLine = { ...sourceChemicals[1], customer_supplied: true };
  delete f1ExistingLine.source_vendor_id;
  const f1ExistingRefused = refused(saveJobAttempt(USERS.admin, saveJobId,
    { ...sourceJobPayload, expected_version: f1ExistingVersion }, sourceFields, [f1ExistingLine], 'field-f1-existing-2'),
    'existing batch line with a missing source_vendor_id key', 'This screen is out of date. Reload the page. Nothing was saved.');
  const f1ExistingLineCount = scalar(`SELECT count(*) FROM public.job_chemicals WHERE job_id='${saveJobId}';`);

  const f1CrxLine = {
    product_id: C.liquid2, quantity: 2, unit: 'gal', rate_per_acre: 0.2, rate_unit: 'gal',
    cost_per_unit_cents: 2500, price_per_unit_cents: 5000, customer_supplied: false, source_vendor_id: null,
    sort_order: 0, driver: 'rate',
  };
  const f1CrxSaved = JSON.parse(successful(saveJobAttempt(USERS.admin, null,
    { ...sourceJobPayload, notes: '[UNDO] F1 new CRX first save' }, sourceFields, [f1CrxLine], 'field-f1-crx-first-1', true),
    'new batch first save with CRX line and explicit null vendor key'));
  const f1CrxSource = scalar(`SELECT j.stock_path || ':' || jc.customer_supplied::text || ':' || COALESCE(jc.source_vendor_id::text, 'NULL')
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${f1CrxSaved.job_id}';`);

  const f1InvalidNewLine = {
    product_id: C.liquid2, quantity: 2, unit: 'gal', rate_per_acre: 0.2, rate_unit: 'gal',
    cost_per_unit_cents: 2500, price_per_unit_cents: 5000, customer_supplied: true, sort_order: 0, driver: 'rate',
  };
  const f1NewRefused = refused(saveJobAttempt(USERS.admin, null,
    { ...sourceJobPayload, notes: '[UNDO] F1 invalid new first save' }, sourceFields, [f1InvalidNewLine], 'field-f1-new-invalid-1'),
    'new batch first save with a missing source_vendor_id key', 'This screen is out of date. Reload the page. Nothing was saved.');
  const f1InvalidNewCount = scalar(`SELECT count(*) FROM public.jobs WHERE notes='[UNDO] F1 invalid new first save';`);
  const f1ErrorText = 'This screen is out of date. Reload the page. Nothing was saved.';
  recordCase('F1', 'batch saves require the source_vendor_id key',
    'existing and first-save batch payloads missing source_vendor_id are refused with the reload message; a first-save CRX line with an explicit null key saves as batch/false/NULL',
    `existing=${f1ExistingRefused}; existing_lines=${f1ExistingLineCount}; new_crx=${f1CrxSaved.job_id}:${f1CrxSource}; new_invalid=${f1NewRefused}; invalid_jobs=${f1InvalidNewCount}`,
    f1ExistingRefused.includes(f1ErrorText)
      && f1ExistingLineCount === '2' && f1CrxSource === 'batch:false:NULL'
      && f1NewRefused.includes(f1ErrorText)
      && f1InvalidNewCount === '0');

  const h1VendorLine = {
    product_id: C.liquid2, quantity: 2, unit: 'gal', rate_per_acre: 0.2, rate_unit: 'gal',
    cost_per_unit_cents: 2500, price_per_unit_cents: 5000, source_vendor_id: C.vendorOtherId,
    sort_order: 0, driver: 'rate',
  };
  const h1Payload = { ...sourceJobPayload, notes: '[UNDO] H1 deterministic vendor retry' };
  const h1First = JSON.parse(successful(saveJobAttempt(USERS.admin, null, h1Payload,
    sourceFields, [h1VendorLine], 'field-h1-vendor-retry-1', true), 'batch vendor save without customer_supplied'));
  const h1Retry = JSON.parse(successful(saveJobAttempt(USERS.admin, null, h1Payload,
    sourceFields, [h1VendorLine], 'field-h1-vendor-retry-1'), 'batch vendor save exact retry'));
  const h1Stored = scalar(`SELECT j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      jc.customer_supplied::text || ':' || jc.cost_per_unit_cents::text || ':' || jc.price_per_unit_cents::text
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${h1First.job_id}';`);
  recordCase('H1', 'batch save retry rewrites vendor line deterministically',
    'first save and exact retry return the same job; outside-vendor customer_supplied is false and cost/price remain the supplied CRX-sale values',
    `first=${h1First.job_id}; retry=${h1Retry.job_id}; replayed=${h1Retry.replayed}; stored=${h1Stored}`,
    h1First.job_id === h1Retry.job_id && h1Retry.replayed === true && h1Stored === '5000:10000:false:2500:5000');

  const sourceEditVersion = JSON.parse(successful(attempt(USERS.rep,
    `${asUser(`SELECT public.job_edit_version('${saveJobId}'::uuid) INTO r;`)} v:=r::text;`), 'rep edit version'));
  const reorderedSourceChemicals = [
    { ...sourceChemicals[0], sort_order: 0 }, { ...sourceChemicals[1], sort_order: 1 },
  ];
  successful(saveJobAttempt(USERS.rep, saveJobId,
    { ...sourceJobPayload, expected_version: sourceEditVersion }, sourceFields, reorderedSourceChemicals,
    'field-save-reorder-2', true), 'rep source-aware reorder');
  const reorderedMoney = scalar(`SELECT j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      string_agg(COALESCE(jc.source_vendor_id::text,'CRX') || '=' || jc.cost_per_unit_cents::text, ',' ORDER BY jc.source_vendor_id NULLS FIRST)
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${saveJobId}' GROUP BY j.id;`);
  const oldScreenPopulated = refused(saveJobAttempt(USERS.rep, saveJobId,
    { customer_id: C.customer, job_date: '2026-11-26', status: 'scheduled' },
    sourceFields, reorderedSourceChemicals, 'field-old-screen-populated-2'),
    'old-screen populated batch save', 'BATCH_SOURCE_AWARE_SAVE_REQUIRED');
  const oldScreenEmpty = refused(saveJobAttempt(USERS.rep, saveJobId,
    { customer_id: C.customer, job_date: '2026-11-26', status: 'scheduled' },
    sourceFields, [], 'field-old-screen-empty-2'), 'old-screen empty batch save', 'BATCH_SOURCE_AWARE_SAVE_REQUIRED');
  const missingVersion = refused(saveJobAttempt(USERS.rep, saveJobId,
    { ...sourceJobPayload }, sourceFields, reorderedSourceChemicals, 'field-source-no-version-2'),
    'source-aware edit without expected version', 'EXPECTED_VERSION_REQUIRED');
  recordCase('R4-R5', 'source-aware marker and rep reorder costs', 'request marker rejects both populated and empty legacy payloads; marker without version is refused; same-product reorder retains 2,500 cost for both ordinary CRX-sale lines and 25,000/50,000 header totals',
    `money=${reorderedMoney}; populated=${oldScreenPopulated}; empty=${oldScreenEmpty}; no_version=${missingVersion}`,
    reorderedMoney.startsWith('25000:50000:') && reorderedMoney.includes('CRX=2500')
      && reorderedMoney.includes(`${C.vendorId}=2500`) && oldScreenPopulated.includes('BATCH_SOURCE_AWARE_SAVE_REQUIRED')
      && oldScreenEmpty.includes('BATCH_SOURCE_AWARE_SAVE_REQUIRED') && missingVersion.includes('EXPECTED_VERSION_REQUIRED'));

  const staleVersion = JSON.parse(successful(attempt(USERS.rep,
    `${asUser(`SELECT public.job_edit_version('${saveJobId}'::uuid) INTO r;`)} v:=r::text;`), 'pre-source-change version'));
  psql(`UPDATE public.job_chemicals SET source_vendor_id='${C.vendorOtherId}', vendor='[UNDO] Field Proof Supplier 2'
    WHERE job_id='${saveJobId}' AND source_vendor_id='${C.vendorId}';`);
  const staleSourceSave = refused(saveJobAttempt(USERS.rep, saveJobId,
    { ...sourceJobPayload, expected_version: staleVersion }, sourceFields, reorderedSourceChemicals,
    'field-stale-source-2'), 'stale vendor source save', 'JOB_CHANGED_SINCE_LOADED');
  const latestSourceVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${saveJobId}'::uuid) INTO r;`)} v:=r::text;`), 'latest source version'));
  const emptySourceSave = JSON.parse(successful(saveJobAttempt(USERS.admin, saveJobId,
    { ...sourceJobPayload, expected_version: latestSourceVersion }, sourceFields, [], 'field-clear-last-source-2', true),
    'source-aware empty recipe save'));
  const afterEmptySource = scalar(`SELECT count(*) FROM public.job_chemicals WHERE job_id='${saveJobId}';`);
  recordCase('R4-version', 'source version comparison and intentional empty recipe', 'vendor-only concurrent edit makes an old version stale; source-aware empty recipe with fresh version intentionally removes the last lines',
    `stale=${staleSourceSave}; empty_job=${emptySourceSave.job_id}; remaining_lines=${afterEmptySource}`,
    staleSourceSave.includes('JOB_CHANGED_SINCE_LOADED') && emptySourceSave.job_id === saveJobId && afterEmptySource === '0');

  const archivedNoteVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${h1First.job_id}'::uuid) INTO r;`)} v:=r::text;`), 'archived vendor source version'));
  psql(`UPDATE public.vendors SET deleted_at=now() WHERE id='${C.vendorOtherId}';`);
  const archivedNoteSave = JSON.parse(successful(saveJobAttempt(USERS.admin, h1First.job_id,
    { ...h1Payload, notes: '[UNDO] archived vendor notes-only', expected_version: archivedNoteVersion },
    sourceFields, [h1VendorLine], 'field-archived-note-save-3', true), 'notes-only save retaining archived vendor'));
  const archivedAfterSave = scalar(`SELECT customer_supplied::text || ':' || (source_vendor_id='${C.vendorOtherId}')::text
    FROM public.job_chemicals WHERE job_id='${h1First.job_id}';`);
  const archivedAssignVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${h1First.job_id}'::uuid) INTO r;`)} v:=r::text;`), 'archived vendor assignment version'));
  const archivedAssignmentLine = { ...h1VendorLine, source_vendor_id: C.vendorArchived };
  const archivedAssignment = refused(saveJobAttempt(USERS.admin, h1First.job_id,
    { ...h1Payload, expected_version: archivedAssignVersion }, sourceFields, [archivedAssignmentLine], 'field-archived-assignment-3'),
    'assigning a different archived vendor', 'FIELD_VENDOR_INACTIVE');
  recordCase('M3', 'existing archived source vendor can survive a notes save',
    'save_job re-inserts the previously assigned archived vendor on a notes-only save, while a new archived-vendor assignment is refused',
    `job=${archivedNoteSave.job_id}; retained=${archivedAfterSave}; new_assignment=${archivedAssignment}`,
    archivedNoteSave.job_id === h1First.job_id && archivedAfterSave === 'false:true'
      && archivedAssignment.includes('FIELD_VENDOR_INACTIVE'));

  // R1: hold the release switch while save_job computes source/totals and inserts its job.
  // The disposable AFTER INSERT trigger creates a deterministic window for the competing flip.
  psql(`CREATE FUNCTION public._field_loads_proof_pause_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
      BEGIN IF NEW.notes='[UNDO] Setting flip race' THEN PERFORM pg_sleep(2); END IF; RETURN NEW; END
      $proof$;
    CREATE TRIGGER zzz_field_loads_proof_pause_insert AFTER INSERT ON public.jobs
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_insert();`);
  const flipRacePayload = { ...sourceJobPayload, notes: '[UNDO] Setting flip race' };
  const flipRaceCall = callSaveJob(null, flipRacePayload, sourceFields, sourceChemicals, USERS.admin, 'field-save-flip-race-1');
  const flipRaceSql = `BEGIN;
    SELECT set_config('request.jwt.claims','{"sub":"${USERS.admin}","role":"authenticated"}',true);
    SELECT set_config('request.jwt.claim.sub','${USERS.admin}',true);
    SET LOCAL ROLE authenticated; SELECT ${flipRaceCall}; RESET ROLE; COMMIT;`;
  const createDuringFlip = startSql(flipRaceSql);
  await new Promise((resolve) => setTimeout(resolve, 450));
  const flipStart = Date.now();
  const switchOffDuringCreate = startSql(`BEGIN; UPDATE public.app_settings SET setting_value='false'
    WHERE setting_key='field_batch_stock_enabled'; COMMIT;`);
  const [createdAcrossFlip, switchedOff] = await Promise.all([createDuringFlip, switchOffDuringCreate]);
  const switchWaitMs = Date.now() - flipStart;
  psql(`DROP TRIGGER zzz_field_loads_proof_pause_insert ON public.jobs;
    DROP FUNCTION public._field_loads_proof_pause_insert();`);
  const flipRaceJob = scalar(`SELECT id::text FROM public.jobs WHERE notes='[UNDO] Setting flip race' ORDER BY created_at DESC LIMIT 1;`);
  const flipRaceValues = scalar(`SELECT j.stock_path || ':' || j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      string_agg(COALESCE(jc.source_vendor_id::text,'CRX') || '=' || jc.customer_supplied::text || '=' || jc.cost_per_unit_cents::text, ',' ORDER BY jc.sort_order)
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${flipRaceJob}' GROUP BY j.id;`);
  recordCase('R1', 'save_job creation serialized with switch flip', 'the competing off flip waits for insert to commit; the new job remains batch with source-aware flags and matching totals',
    `create_exit=${createdAcrossFlip.code}; switch_exit=${switchedOff.code}; waited_ms=${switchWaitMs}; values=${flipRaceValues}`,
    createdAcrossFlip.code === 0 && switchedOff.code === 0 && switchWaitMs >= 1000
      && flipRaceValues.startsWith('batch:25000:50000:') && flipRaceValues.includes(`${C.vendorId}=false=2500`)
      && flipRaceValues.includes('CRX=false=2500'));

  // The switch is transaction-local proof state only. A retry after a flip replays the
  // batch creation; a new old-screen create with the switch off stays at_completion.
  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  const flippedReplay = JSON.parse(successful(saveJobAttempt(USERS.admin, null, sourceJobPayload,
    sourceFields, sourceChemicals, 'field-save-source-1'), 'save_job replay after switch-off'));
  const offPayload = { customer_id: C.customer, job_date: '2026-11-26', status: 'scheduled', notes: '[UNDO] old-path save proof' };
  const offFields = [{ field_id: C.saveField, acres_to_treat: 10, sort_order: 0 }];
  const offChemicals = [{ product_id: C.liquid, quantity: 5, unit: 'gal', rate_per_acre: 0.5, rate_unit: 'gal',
    cost_per_unit_cents: 2500, price_per_unit_cents: 5000, customer_supplied: false, sort_order: 0, driver: 'rate' }];
  const offSaved = JSON.parse(successful(saveJobAttempt(USERS.admin, null, offPayload, offFields, offChemicals, null, true), 'at_completion old-screen save'));
  const oldWriterHash = scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid='public._save_job_cost_step2_impl(uuid,jsonb,jsonb,jsonb,uuid,text)'::regprocedure;`);
  const flippedPath = scalar(`SELECT stock_path FROM public.jobs WHERE id='${flippedReplay.job_id}';`);
  const offPath = scalar(`SELECT stock_path FROM public.jobs WHERE id='${offSaved.job_id}';`);
  const offSavedLine = scalar(`SELECT j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      jc.customer_supplied::text || ':' || COALESCE(jc.source_vendor_id::text,'null') || ':' || jc.cost_per_unit_cents::text || ':' || jc.price_per_unit_cents::text
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${offSaved.job_id}';`);
  psql(`INSERT INTO public.job_chemicals (id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,
      customer_supplied,source_vendor_id,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
    VALUES ('${u('108')}','${offSaved.job_id}','${C.liquid}',1,'gal',1,'gal',true,NULL,0,0,0,'${MAIN}');`);
  const oldLegacyLine = scalar(`SELECT customer_supplied::text || ':' || COALESCE(source_vendor_id::text,'null')
    FROM public.job_chemicals WHERE id='${u('108')}';`);
  recordCase('D1-flip', 'switch flip and legacy save route', 'keyed retry stays on its saved batch result after switch-off; a new unmarked old-screen save is at_completion and delegates to pinned writer',
    `replay_job=${flippedReplay.job_id}; batch_path=${flippedPath}; off_job=${offSaved.job_id}; off_path=${offPath}; old_line=${offSavedLine}; old_legacy_line=${oldLegacyLine}; old_writer_md5=${oldWriterHash}`,
    flippedReplay.job_id === saveJobId && flippedPath === 'batch' && offPath === 'at_completion'
      && offSavedLine === '12500:25000:false:null:2500:5000'
      && oldLegacyLine === 'true:null' && oldWriterHash === '8acf34542105a90212ddb0a5e7c5d272');

  psql(`DELETE FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  const absentSave = JSON.parse(successful(saveJobAttempt(USERS.admin, null,
    { customer_id: C.customer, job_date: '2026-11-26', status: 'scheduled', notes: '[UNDO] absent switch save proof' },
    [], [], null, true), 'save_job with absent switch'));
  const absentQuote = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.create_job_from_quote_section('${C.quoteAbsent}'::uuid,'${C.quoteSectionAbsent}'::uuid,'${USERS.admin}'::uuid,'field-quote-absent-create-1') INTO r;`)} v:=r::text;`,
    { commit: true }), 'quote-section scheduler with absent switch'));
  const absentPaths = scalar(`SELECT string_agg(stock_path, ',' ORDER BY id) FROM public.jobs WHERE id IN ('${absentSave.job_id}','${absentQuote.job_id}');`);
  const f2AbsentPath = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.get_new_job_stock_path() INTO v;`)}`), 'absent-switch new-job stock path');
  recordCase('D1-absent', 'both insert families with absent switch row', 'save_job and the real quote-section scheduler both default to at_completion when the setting row is absent',
    `save_job=${absentSave.job_id}; quote=${absentQuote.job_id}; paths=${absentPaths}; reader=${f2AbsentPath}; setting_rows=${scalar(`SELECT count(*) FROM public.app_settings WHERE setting_key='field_batch_stock_enabled'`)}`,
    absentPaths === 'at_completion,at_completion' && f2AbsentPath === 'at_completion'
      && scalar(`SELECT count(*) FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`) === '0');
  psql(`INSERT INTO public.app_settings(setting_key, setting_value) VALUES ('field_batch_stock_enabled','false');`);
  psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);

  const bornClosed = refused(attempt(USERS.admin, `INSERT INTO public.jobs
      (id,job_number,customer_id,job_date,status,created_by) VALUES ('${u('2fe')}'::uuid,'FL21-BORN-CLOSED','${C.customer}'::uuid,current_date,'completed','${USERS.admin}'::uuid); v:='inserted';`),
    'batch job born completed', 'BATCH_JOB_MUST_BE_BORN_OPEN');
  const immutablePath = refused(attempt(USERS.admin,
    `UPDATE public.jobs SET stock_path='at_completion' WHERE id='${C.j1}'; v:='updated';`),
    'immutable batch stock path', 'JOB_STOCK_PATH_IMMUTABLE');
  recordCase('D1-guard', 'batch birth and immutable stock path', 'batch jobs cannot be born terminal and stock_path cannot change after insert',
    `born_closed=${bornClosed}; immutable=${immutablePath}`,
    bornClosed.includes('BATCH_JOB_MUST_BE_BORN_OPEN') && immutablePath.includes('JOB_STOCK_PATH_IMMUTABLE'));

  psql(`UPDATE public.job_chemicals SET customer_supplied=true WHERE id='${C.line1}';
    UPDATE public.job_chemicals SET customer_supplied=true WHERE id='${C.lineVendor}';`);
  const staleTickOverwrite = scalar(`SELECT string_agg(customer_supplied::text || ':' || COALESCE(source_vendor_id::text,'CRX'), ',' ORDER BY id)
    FROM public.job_chemicals WHERE id IN ('${C.line1}','${C.lineVendor}');`);
  recordCase('R3', 'batch trigger derives source from vendor on direct chemical writes', 'a stale true tick is overwritten to false for both CRX and an outside vendor source',
    `derived=${staleTickOverwrite}`,
    staleTickOverwrite === `false:CRX,false:${C.vendorId}`);

  // 1. Confirm, exact replay, mismatched key/load id requests, and null key.
  const firstCall = callConfirm({ load: C.load1, jobs: [C.j1], inputs: [cInput(C.liquid, 58, { job_id: C.j1, job_chemical_id: C.line1 })], key: 'field-proof-1' , finished: 3480, leftover:null, disposition:null });
  const first = successful(attempt(USERS.applicator, `${asUser(`SELECT ${firstCall} INTO r;`)} v := r::text;`, { commit: true }), 'first confirm');
  const replay = successful(attempt(USERS.applicator, `${asUser(`SELECT ${firstCall} INTO r;`)} v := r::text;`), 'confirm replay');
  assert.equal(replay, first, 'same actor/key/request must return the saved JSON result');
  assert.equal(scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`), '42');
  assert.equal(scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${C.load1}' AND transaction_type='field_load';`), '1');
  const changedKey = refused(attempt(USERS.applicator, `${refuse(`PERFORM ${callConfirm({ load: C.load1, jobs: [C.j1], inputs: [cInput(C.liquid, 57, { job_id: C.j1, job_chemical_id: C.line1 })], key: 'field-proof-1', finished: 3480 })}`)} v:=t;`), 'same key changed request', 'IDEMPOTENCY');
  const changedLoad = refused(attempt(USERS.applicator, `${refuse(`PERFORM ${callConfirm({ load: C.load1, jobs: [C.j1], inputs: [cInput(C.liquid, 57, { job_id: C.j1, job_chemical_id: C.line1 })], key: 'field-proof-1b', finished: 3480 })}`)} v:=t;`), 'same load id changed request', 'FIELD_LOAD_ID_REQUEST_MISMATCH');
  const nullKey = refused(attempt(USERS.applicator, `${refuse(`PERFORM public.confirm_field_load('${u('299')}', '${C.vehicle}', '[UNDO] Applicator', 100, 0, 0, 'ran_dry', ARRAY['${C.j1}'::uuid], '[]'::jsonb, NULL)`)} v:=t;`), 'null key', 'IDEMPOTENCY_KEY_REQUIRED');
  const nullAddKey = refused(attempt(USERS.applicator, `${refuse(`PERFORM ${callAdd(C.load1, JSON.parse(first).current_revision_id, [], null)}`)} v:=t;`), 'add null key', 'IDEMPOTENCY_KEY_REQUIRED');
  const nullCorrectKey = refused(attempt(USERS.applicator, `${refuse(`PERFORM ${callCorrect(C.load1, JSON.parse(first).current_revision_id, [], null, 'null key proof')}`)} v:=t;`), 'correct null key', 'IDEMPOTENCY_KEY_REQUIRED');
  const nullLeftoverKey = refused(attempt(USERS.applicator, `${refuse(`PERFORM ${callLeftover(C.load1, JSON.parse(first).current_revision_id, 0, 'ran_dry', null)}`)} v:=t;`), 'leftover null key', 'IDEMPOTENCY_KEY_REQUIRED');
  recordCase(1, 'S11 one confirm/replay/mismatch/null key', 'one -58 ledger row; exact replay; changed request and null key refused',
    `on_hand=42; ledger=1; changed_key=${changedKey.slice(0,80)}; changed_id=${changedLoad.slice(0,80)}; nulls=${[nullKey,nullAddKey,nullCorrectKey,nullLeftoverKey].map(x=>x.slice(0,40)).join('/')}`,
    Number(scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`)) === 42
      && scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${C.load1}' AND transaction_type='field_load';`) === '1'
      && changedKey.includes('IDEMPOTENCY') && changedLoad.includes('FIELD_LOAD_ID_REQUEST_MISMATCH')
      && [nullKey,nullAddKey,nullCorrectKey,nullLeftoverKey].every((x) => x.includes('IDEMPOTENCY_KEY_REQUIRED')));

  const invalidConfirmArgs = `'${u('297')}'::uuid,'${C.vehicle}'::uuid,'[UNDO] Applicator',1,0,0,'ran_dry',ARRAY['${C.j1}'::uuid]`;
  const emptyConfirmInputs = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.confirm_field_load(${invalidConfirmArgs},'[]'::jsonb,'field-input-empty-confirm-1')`)} v:=t;`),
    'empty confirm inputs', 'FIELD_LOAD_INPUTS_INVALID: at least one input is required');
  const objectConfirmInputs = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.confirm_field_load(${invalidConfirmArgs},'{}'::jsonb,'field-input-object-confirm-1')`)} v:=t;`),
    'non-array confirm inputs', 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array');
  const firstRevision = JSON.parse(first).current_revision_id;
  const emptyAddInputs = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM ${callAdd(C.load1, firstRevision, [], 'field-input-empty-add-1')}`)} v:=t;`),
    'empty add inputs', 'FIELD_LOAD_INPUTS_INVALID: at least one input is required');
  const objectAddInputs = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.add_to_field_load('${C.load1}'::uuid,'${firstRevision}'::uuid,'{}'::jsonb,'field-input-object-add-1')`)} v:=t;`),
    'non-array add inputs', 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array');
  const emptyCorrectInputs = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM ${callCorrect(C.load1, firstRevision, [], 'field-input-empty-correct-1', 'empty correction')}`)} v:=t;`),
    'empty correction inputs', 'FIELD_LOAD_INPUTS_INVALID: at least one input is required');
  const objectCorrectInputs = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.correct_field_load('${C.load1}'::uuid,'${firstRevision}'::uuid,'invalid inputs','{}'::jsonb,'field-input-object-correct-1')`)} v:=t;`),
    'non-array correction inputs', 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array');
  const oneValidInput = q(JSON.stringify([cInput(C.liquid, 1, { job_id:C.j1, job_chemical_id:C.line1 })]));
  const zeroCarried = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.confirm_field_load('${u('296')}'::uuid,'${C.vehicle}'::uuid,'[UNDO] Applicator',1,0,0,'carried',ARRAY['${C.j1}'::uuid],${oneValidInput}::jsonb,'field-zero-carry-1')`)} v:=t;`),
    'zero-gallon carried load', 'LEFTOVER_GALLONS_REQUIRED');
  const zeroTote = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.confirm_field_load('${u('295')}'::uuid,'${C.vehicle}'::uuid,'[UNDO] Applicator',1,0,0,'to_tote',ARRAY['${C.j1}'::uuid],${oneValidInput}::jsonb,'field-zero-tote-1')`)} v:=t;`),
    'zero-gallon tote load', 'LEFTOVER_GALLONS_REQUIRED');
  recordCase('input-validation', 'nonempty input arrays and positive carried gallons',
    'confirm/add/correct refuse empty arrays; all three name non-array inputs; confirm refuses zero-gallon carried and tote leftovers',
    `empty=${[emptyConfirmInputs,emptyAddInputs,emptyCorrectInputs].length}; object=${[objectConfirmInputs,objectAddInputs,objectCorrectInputs].length}; zero=${zeroCarried}/${zeroTote}`,
    [emptyConfirmInputs,emptyAddInputs,emptyCorrectInputs].every((x)=>x.includes('FIELD_LOAD_INPUTS_INVALID: at least one input is required'))
      && [objectConfirmInputs,objectAddInputs,objectCorrectInputs].every((x)=>x.includes('FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array'))
      && zeroCarried.includes('LEFTOVER_GALLONS_REQUIRED') && zeroTote.includes('LEFTOVER_GALLONS_REQUIRED'));

  // 2. Two independent sessions submit the same load id and same request with different keys.
  const raceLoadCallA = callConfirm({ load: C.loadRace, jobs: [C.j2], inputs: [cInput(C.liquid, 7, { job_id: C.j2, job_chemical_id: C.line2 })], key: 'field-race-2a' });
  const raceLoadCallB = callConfirm({ load: C.loadRace, jobs: [C.j2], inputs: [cInput(C.liquid, 7, { job_id: C.j2, job_chemical_id: C.line2 })], key: 'field-race-2b' });
  const [race2a, race2b] = await race(
    prepareConcurrentSql(USERS.applicator, `v := ${raceLoadCallA};`, 'R2A'),
    prepareConcurrentSql(USERS.applicator, `v := ${raceLoadCallB};`, 'R2B'));
  const race2Count = scalar(`SELECT count(*) FROM public.field_loads WHERE id='${C.loadRace}';`);
  const race2Delta = scalar(`SELECT COALESCE(sum(quantity),0) FROM public.inventory_transactions WHERE field_load_id='${C.loadRace}' AND transaction_type='field_load';`);
  const race2Notices = [resultNotice(race2a), resultNotice(race2b)];
  const race2ReplayA = successful(attempt(USERS.applicator, `${asUser(`SELECT ${raceLoadCallA} INTO r;`)} v:=r::text;`), 'same-load-id race key A replay');
  const race2ReplayB = successful(attempt(USERS.applicator, `${asUser(`SELECT ${raceLoadCallB} INTO r;`)} v:=r::text;`), 'same-load-id race key B replay');
  recordCase(2, 'same load id confirmed in two sessions', 'one load and one positive 7-unit from_location draw',
    `sessions=${race2a.code}/${race2b.code}; results=${race2Notices.join(' / ')}; exact_replays=${race2ReplayA===race2Notices[0].slice(3)}/${race2ReplayB===race2Notices[1].slice(3)}; loads=${race2Count}; delta=${race2Delta}`,
    race2a.code === 0 && race2b.code === 0 && race2Notices.every((x) => x.startsWith('ok|'))
      && race2Count === '1' && race2Delta === '7'
      && race2ReplayA === race2Notices[0].slice(3) && race2ReplayB === race2Notices[1].slice(3));

  // 3. Short stock is allowed and review stays after a normal receiving RPC.
  psql(`UPDATE public.inventory SET quantity_available=40 WHERE product_id='${C.liquid}' AND location='${MAIN}';
    INSERT INTO public.purchase_orders(id,po_number,vendor,status,created_by) VALUES ('${C.po}','FL21-PROOF-PO','[UNDO] Supplier','submitted','${USERS.admin}');
    INSERT INTO public.purchase_order_items(id,purchase_order_id,product_id,quantity_ordered,quantity_received,unit_cost,unit_size)
      VALUES ('${C.poItem}','${C.po}','${C.liquid}',20,0,1,'gal');`);
  successful(attempt(USERS.applicator, `${asUser(`SELECT ${callConfirm({ load: C.loadShort, jobs: [C.short], inputs: [cInput(C.liquid, 58, { job_id: C.short, job_chemical_id: C.lineShort })], key: 'field-short-3', finished: 3480 })} INTO r;`)} v:=r::text;`, { commit: true }), 'short confirm');
  const shortFlag = scalar(`SELECT requires_review::text FROM public.inventory_transactions WHERE field_load_id='${C.loadShort}' AND transaction_type='field_load';`);
  const shortLoadFlag = scalar(`SELECT requires_review::text FROM public.field_loads WHERE id='${C.loadShort}';`);
  const receive = successful(attempt(USERS.admin, `${asUser(`SELECT public.receive_po_items(jsonb_build_array(jsonb_build_object('po_item_id','${C.poItem}'::uuid,'quantity',20,'condition','good')), '${USERS.admin}'::uuid, 'field-proof-receive-3', false) INTO r;`)} v:=r::text;`, { commit: true }), 'receiving');
  const postReceive = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  recordCase(3, 'S12 short stock and receiving', '40 - 58 = -18, receipt +20 = 2, short flag retained',
    `txn_flag=${shortFlag}; load_flag=${shortLoadFlag}; on_hand=${postReceive}; receipt=${receive.slice(0,80)}`,
    shortFlag === 'true' && shortLoadFlag === 'true' && postReceive === '2');

  // 4. Source is derived from each recipe line, including same-product CRX/vendor lines.
  const vendorInputs = [
    cInput(C.liquid, 4, { job_id: C.vendorJob, job_chemical_id: C.lineVendor }),
    cInput(C.liquid, 1, { job_id: C.j1, job_chemical_id: C.line1 }),
    cInput(C.liquid, 10, { job_id: C.vendor2Job, job_chemical_id: C.lineVendor2, source_vendor_id: C.vendorId }),
  ];
  successful(attempt(USERS.applicator, `${asUser(`SELECT ${callConfirm({ load: C.loadVendor, jobs: [C.vendorJob, C.j1, C.vendor2Job], inputs: vendorInputs, key: 'field-source-4', finished: 500 })} INTO r;`)} v:=r::text;`, { commit: true }), 'source confirm');
  const sourceState = scalar(`SELECT string_agg(COALESCE(source_vendor_name,'CRX') || ':' || source_customer_supplied::text, ',' ORDER BY input_amount) FROM public.field_load_inputs WHERE revision_id=(SELECT current_revision_id FROM public.field_loads WHERE id='${C.loadVendor}');`);
  const vendorDelta = scalar(`SELECT COALESCE(sum(quantity),0) FROM public.inventory_transactions WHERE field_load_id='${C.loadVendor}' AND transaction_type='field_load';`);
  const crossFlag = scalar(`SELECT COALESCE(review_flags @> ARRAY['VENDOR_USED_FOR_ANOTHER_CUSTOMER'],false)::text FROM public.field_loads WHERE id='${C.loadVendor}';`);
  recordCase(4, 'S10 source snapshot and shared same-product lines', 'CRX and outside-vendor normal-sale inputs draw 5 total from CRX stock; only the Customer line takes no CRX stock and flags cross-customer use; source labels remain distinct',
    `sources=${sourceState}; stock_delta=${vendorDelta}; cross_customer=${crossFlag}`,
    sourceState.includes('CRX:false') && sourceState.includes('[UNDO] Field Proof Supplier:false')
      && sourceState.includes('Customer:true') && vendorDelta === '5' && crossFlag === 'true');

  const vendorSubstitute = JSON.parse(successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({ load:C.loadVendorSubstitute, jobs:[C.vendor2Job], inputs:[cInput(C.liquid2,4,{job_id:C.vendor2Job,job_chemical_id:C.lineVendor2,substitute_for:C.lineVendor2})], key:'field-vendor-to-crx-substitute-4', finished:40 })} INTO r;`)} v:=r::text;`,
    { commit: true }), 'vendor-to-CRX substitute'));
  const vendorSubState = scalar(`SELECT COALESCE(source_vendor_id::text,'CRX') || ':' || source_customer_supplied::text
    FROM public.field_load_inputs WHERE revision_id='${vendorSubstitute.current_revision_id}';`);
  const vendorSubDelta = scalar(`SELECT COALESCE(sum(quantity),0) FROM public.inventory_transactions WHERE field_load_id='${C.loadVendorSubstitute}' AND transaction_type='field_load';`);
  recordCase('R7-opposite', 'vendor recipe line substituted by CRX product', 'the actual substitute is CRX-supplied even when the replaced vendor line was vendor-supplied, and its 4 gallons leave CRX stock',
    `source=${vendorSubState}; stock_delta=${vendorSubDelta}; revision=${vendorSubstitute.current_revision_id}`,
    vendorSubState === 'CRX:false' && vendorSubDelta === '4');

  psql(`UPDATE public.vendors SET name='[UNDO] Renamed Supplier' WHERE id='${C.vendorId}';`);
  const vendorTablet = successful(attempt(USERS_EXTRA.applicator2,
    `${asUser(`SELECT public.get_field_load('${C.loadVendor}'::uuid) INTO r; IF r::text ~* '"(price|cost|memo|commission|split)' THEN RAISE EXCEPTION 'UNSAFE_LOAD_PROJECTION'; END IF; v:=r::text;`)}`,
    ), 'open load from another rig');
  const vendorPhone = successful(attempt(USERS.applicator,
    `${asUser(`SELECT public.get_job_field_loads('${C.vendorJob}'::uuid) INTO r; v:=r::text;`)}`), 'vendor job revision history');
  const customerPhone = successful(attempt(USERS.applicator,
    `${asUser(`SELECT public.get_job_field_loads('${C.vendor2Job}'::uuid) INTO r; v:=r::text;`)}`), 'Customer-source job revision history');
  recordCase('D4-R9', 'tablet and phone read projections keep source and revision history', 'an active mixer can reopen an open load from another rig; source treatment and confirmation-time vendor name are visible; no sensitive columns appear',
    `tablet_has_vendor=${vendorTablet.includes('[UNDO] Field Proof Supplier')}; phone_has_vendor=${vendorPhone.includes('[UNDO] Field Proof Supplier')}; phone_customer_label=${customerPhone.includes('(customer)')}; safe=${!/price|cost|memo|commission|split/i.test(vendorTablet)}`,
    vendorTablet.includes('[UNDO] Field Proof Supplier') && vendorPhone.includes('[UNDO] Field Proof Supplier')
      && vendorTablet.includes('source_vendor_id') && vendorPhone.includes('source_label')
      && customerPhone.includes('(customer)') && customerPhone.includes('source_vendor_id')
      && !/price|cost|memo|commission|split/i.test(vendorTablet));

  const noteVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${C.vendorJob}'::uuid) INTO r;`)} v:=r::text;`), 'note-save edit version'));
  const noteFields = [{ field_id: C.saveField, acres_to_treat: 5, sort_order: 0 }];
  const noteChemicals = [{ product_id: C.liquid, quantity: 5, unit: 'gal', rate_per_acre: 1, rate_unit: 'gal',
    cost_per_unit_cents: 2500, price_per_unit_cents: 5000, source_vendor_id: null, sort_order: 0, driver: 'rate' }];
  const notePayload = { customer_id: C.customer, job_date: '2026-11-26', status: 'in_progress',
    notes: '[UNDO] Note-only post-load save', chemicals_source_aware: true, expected_version: noteVersion };
  successful(saveJobAttempt(USERS.admin, C.vendorJob, notePayload, noteFields, noteChemicals,
    'field-load-note-only-save-4', true), 'note-only job save after load');
  const newRecipeLine = scalar(`SELECT id::text FROM public.job_chemicals WHERE job_id='${C.vendorJob}' ORDER BY sort_order LIMIT 1;`);
  const originSurvivedNote = scalar(`SELECT count(*) FROM public.field_load_inputs i WHERE i.revision_id=(SELECT current_revision_id FROM public.field_loads WHERE id='${C.loadVendor}')
    AND i.originating_job_id='${C.vendorJob}' AND i.originating_job_chemical_id='${C.lineVendor}';`);
  const oldLineRemoved = scalar(`SELECT count(*) FROM public.job_chemicals WHERE id='${C.lineVendor}';`);
  const emptyVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${C.vendorJob}'::uuid) INTO r;`)} v:=r::text;`), 'empty-recipe edit version'));
  successful(saveJobAttempt(USERS.admin, C.vendorJob,
    { ...notePayload, notes: '[UNDO] Explicitly removed recipe line', expected_version: emptyVersion }, noteFields, [],
    'field-load-remove-recipe-4', true), 'source-aware removal after load');
  const originSurvivedRemoval = scalar(`SELECT count(*) FROM public.field_load_inputs i WHERE i.revision_id=(SELECT current_revision_id FROM public.field_loads WHERE id='${C.loadVendor}')
    AND i.originating_job_id='${C.vendorJob}' AND i.originating_job_chemical_id='${C.lineVendor}';`);
  const recipeAfterRemoval = scalar(`SELECT count(*) FROM public.job_chemicals WHERE job_id='${C.vendorJob}';`);
  recordCase('R6', 'note save and recipe removal preserve load origin snapshot', 'save_job rewrites the line ID after confirmation; the load keeps the original job/line IDs through a note-only save and later line removal',
    `new_line=${newRecipeLine}; prior_line_count=${oldLineRemoved}; origin_after_note=${originSurvivedNote}; origin_after_removal=${originSurvivedRemoval}; recipe_after_removal=${recipeAfterRemoval}`,
    newRecipeLine !== C.lineVendor && oldLineRemoved === '0' && originSurvivedNote === '1'
      && originSurvivedRemoval === '1' && recipeAfterRemoval === '0');

  // 5. Substitute, full-content add, stale correction race and zero correction.
  const subInput = cInput(C.liquid2, 58, { job_id: C.sub, substitute_for: C.lineSub, job_chemical_id: C.lineSub });
  const subResult = JSON.parse(successful(attempt(USERS.applicator, `${asUser(`SELECT ${callConfirm({ load: C.loadSub, jobs: [C.sub], inputs: [cInput(C.liquid, 58, { job_id: C.sub, job_chemical_id: C.lineSub })], key: 'field-sub-base-5', finished: 3480 })} INTO r;`)} v:=r::text;`, { commit: true }), 'sub base'));
  const correctionCall = callCorrect(C.loadSub, subResult.current_revision_id, [subInput], 'field-sub-correct-5', 'replace X with Y');
  const correctionRaw = successful(attempt(USERS.applicator, `${asUser(`SELECT ${correctionCall} INTO r;`)} v:=r::text;`, { commit: true }), 'sub correction');
  const correctionReplay = successful(attempt(USERS.applicator, `${asUser(`SELECT ${correctionCall} INTO r;`)} v:=r::text;`), 'sub correction exact retry');
  const correction = JSON.parse(correctionRaw);
  const addInput = cInput(C.liquid2, 3, { job_id: C.sub, substitute_for: C.lineSub, job_chemical_id: C.lineSub });
  const addCall = callAdd(C.loadSub, correction.current_revision_id, [addInput], 'field-sub-add-5');
  const addRaw = successful(attempt(USERS.applicator, `${asUser(`SELECT ${addCall} INTO r;`)} v:=r::text;`, { commit: true }), 'sub add');
  const addReplay = successful(attempt(USERS.applicator, `${asUser(`SELECT ${addCall} INTO r;`)} v:=r::text;`), 'sub add exact retry');
  const added = JSON.parse(addRaw);
  const addedAmount = scalar(`SELECT input_amount FROM public.field_load_inputs WHERE revision_id='${added.current_revision_id}' AND product_id='${C.liquid2}';`);
  const recipeUnchanged = scalar(`SELECT product_id::text FROM public.job_chemicals WHERE id='${C.lineSub}';`);
  const revisionForRace = added.current_revision_id;
  const correctionA = callCorrect(C.loadSub, revisionForRace, [cInput(C.liquid2, 55, { job_id: C.sub, substitute_for: C.lineSub, job_chemical_id: C.lineSub })], 'field-correct-race-a');
  const correctionB = callCorrect(C.loadSub, revisionForRace, [cInput(C.liquid2, 54, { job_id: C.sub, substitute_for: C.lineSub, job_chemical_id: C.lineSub })], 'field-correct-race-b');
  const [corrRaceA, corrRaceB] = await race(
    prepareConcurrentSql(USERS.applicator, `v := ${correctionA};`, 'CORA'),
    prepareConcurrentSql(USERS.applicator, `v := ${correctionB};`, 'CORB'));
  const correctionNotices = [resultNotice(corrRaceA), resultNotice(corrRaceB)];
  const correctionWinnerLoser = correctionNotices.filter((x) => x.startsWith('ok|')).length === 1
    && correctionNotices.some((x) => x.includes('This load has changed since you opened it'));
  const currentRev = scalar(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${C.loadSub}';`);
  const zero = JSON.parse(successful(attempt(USERS.admin, `${asUser(`SELECT ${callCorrect(C.loadSub, currentRev, [cInput(C.liquid2, 0, { job_id:C.sub, job_chemical_id:C.lineSub, substitute_for:C.lineSub })], 'field-correct-zero-5', 'field corrected to zero')} INTO r;`)} v:=r::text;`, { commit: true }), 'admin zero correction'));
  const zeroDelta = scalar(`SELECT COALESCE(sum(CASE WHEN from_location IS NOT NULL THEN -quantity WHEN to_location IS NOT NULL THEN quantity ELSE 0 END),0)
    FROM public.inventory_transactions WHERE field_load_id='${C.loadSub}' AND transaction_type='field_load';`);
  recordCase(5, 'S13/S14 substitute/add/correction', 'substitute is CRX, add revision is full 61, stale same-revision correction loses, admin can correct to zero',
    `add_total=${addedAmount}; recipe_product=${recipeUnchanged}; correction_retry=${correctionRaw===correctionReplay}; add_retry=${addRaw===addReplay}; correction_race=${correctionNotices.join(' / ')}; zero_revision=${zero.current_revision_id}; net_delta=${zeroDelta}`,
    addedAmount === '61' && recipeUnchanged === C.liquid && correctionRaw === correctionReplay && addRaw === addReplay
      && correctionWinnerLoser && zero.current_revision_id && zeroDelta === '0');

  // 6. The rig row serializes carry-in claims; the second racing load sees zero and a flag.
  const carrySource = JSON.parse(successful(attempt(USERS.applicator, `${asUser(`SELECT ${callConfirm({ load: C.carrySource, jobs: [C.carry1], inputs: [cInput(C.liquid, 58, { job_id: C.carry1, job_chemical_id: C.lineCarry1 })], key: 'field-carry-source-6', vehicle: C.vehicle, finished: 3480, leftover: 200, disposition: 'carried' })} INTO r;`)} v:=r::text;`, { commit: true }), 'carry source'));
  const carryCallA = callConfirm({ load: C.carryA, jobs: [C.carry2], inputs: [cInput(C.liquid, 2, { job_id: C.carry2, job_chemical_id: C.lineCarry2 })], key: 'field-carry-a-6', vehicle: C.vehicle, finished: 100 });
  const carryCallB = callConfirm({ load: C.carryB, jobs: [C.carry3], inputs: [cInput(C.liquid, 2, { job_id: C.carry3, job_chemical_id: C.lineCarry3 })], key: 'field-carry-b-6', vehicle: C.vehicle, finished: 100 });
  const [carryA, carryB] = await race(prepareConcurrentSql(USERS.applicator, `v := ${carryCallA};`, 'CARRY-A'), prepareConcurrentSql(USERS.applicator, `v := ${carryCallB};`, 'CARRY-B'));
  const carrySummary = scalar(`SELECT string_agg(id::text || ':' || carried_in_gallons::text || ':' || (review_flags @> ARRAY['CARRIED_IN_ALREADY_TAKEN'])::text, ',' ORDER BY id)
    FROM public.field_loads WHERE id IN ('${C.carryA}','${C.carryB}');`);
  const carryAmountSum = scalar(`SELECT sum(carried_in_gallons) FROM public.field_loads WHERE id IN ('${C.carryA}','${C.carryB}');`);
  recordCase(6, 'S15 two sessions claim one carried leftover', 'exactly one receives 200 gallons; the other receives zero and a consumed-carry flag; no carry stock movement',
    `sessions=${carryA.code}/${carryB.code}; sum=${carryAmountSum}; rows=${carrySummary}; source_revision=${carrySource.current_revision_id}`,
    carryA.code === 0 && carryB.code === 0 && carryAmountSum === '200' && carrySummary.includes(':0:true'));

  const changeConsumedCarryGallons = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM ${callLeftover(C.carrySource, carrySource.current_revision_id, 100, 'carried', 'field-consumed-carry-gallons-6')}`)} v:=t;`),
    'change gallons after carry was taken', 'FIELD_LOAD_CARRY_ALREADY_TAKEN');
  const changeConsumedCarryDisposition = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM ${callLeftover(C.carrySource, carrySource.current_revision_id, 200, 'to_tote', 'field-consumed-carry-disposition-6')}`)} v:=t;`),
    'change disposition after carry was taken', 'FIELD_LOAD_CARRY_ALREADY_TAKEN');
  const carryConsumedOutOfScope = refused(attempt(USERS_EXTRA.applicator2,
    `${closeLoadJobs(C.carrySource)} ${refuse(`PERFORM ${callLeftover(C.carrySource, carrySource.current_revision_id, 100, 'carried', 'field-carry-consumed-out-of-scope-6')}`)} v:=t;`),
    'out-of-scope applicator edits a consumed carry', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE');
  const carryOldLoad = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM ${callLeftover(C.load1, firstRevision, 200, 'carried', 'field-carry-nonlast-6')}`)} v:=t;`),
    'mark a non-latest rig load as carried', 'FIELD_LOAD_CARRY_REQUIRES_LAST');
  const carryOldLoadOutOfScope = refused(attempt(USERS_EXTRA.applicator2,
    `${closeLoadJobs(C.load1)} ${refuse(`PERFORM ${callLeftover(C.load1, firstRevision, 200, 'carried', 'field-carry-nonlast-out-of-scope-6')}`)} v:=t;`),
    'out-of-scope applicator marks a non-latest rig load as carried', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE');
  recordCase('M5', 'consumed carry is immutable and only the rig latest load can carry',
    'after a later load takes a carry, changing its gallons/disposition is refused; an in-scope caller gets a carry-state or non-latest refusal, while an out-of-scope caller gets the scope refusal before either detail',
    `consumed_gallons=${changeConsumedCarryGallons}; consumed_disposition=${changeConsumedCarryDisposition}; consumed_out_of_scope=${carryConsumedOutOfScope}; nonlast=${carryOldLoad}; nonlast_out_of_scope=${carryOldLoadOutOfScope}`,
    changeConsumedCarryGallons.includes('FIELD_LOAD_CARRY_ALREADY_TAKEN')
      && changeConsumedCarryDisposition.includes('FIELD_LOAD_CARRY_ALREADY_TAKEN')
      && carryConsumedOutOfScope.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE')
      && carryOldLoad.includes('FIELD_LOAD_CARRY_REQUIRES_LAST')
      && carryOldLoadOutOfScope.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE'));

  // 7. Open batch jobs require field review; legacy completion remains unchanged.
  const batchCompletion = refused(attempt(USERS.admin, `${refuse(`PERFORM public.complete_job('${C.batchDone}', '{}'::jsonb, '${USERS.admin}'::uuid, 'field-batch-complete-7')`)} v:=t;`), 'batch completion', 'BATCH_JOB_COMPLETION_FORBIDDEN');
  const batchDirectCompletion = successful(attempt(USERS.admin, `BEGIN
      UPDATE public.jobs SET status='completed' WHERE id='${C.batchDone}';
      v := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS t = MESSAGE_TEXT, t2 = RETURNED_SQLSTATE;
      v := t2 || '|' || t;
    END;`), 'batch direct status completion guard');
  const batchStatusAfterRefusal = scalar(`SELECT status FROM public.jobs WHERE id='${C.batchDone}';`);
  const guardedTransitions = [
    { jobId: C.batchScheduledComplete, from: 'scheduled', target: 'completed' },
    { jobId: C.batchScheduledInvoice, from: 'scheduled', target: 'invoiced' },
    { jobId: C.batchProgressInvoice, from: 'in_progress', target: 'invoiced' },
  ];
  const guardedTransitionRefusals = guardedTransitions.map(({ jobId, from, target }) =>
    refused(attempt(USERS.admin,
      `${refuseAsOwner(`PERFORM set_config('app.admin_override','true',true); UPDATE public.jobs SET status='${target}' WHERE id='${jobId}'`)} v:=t;`),
      `batch ${from} to ${target} without field review`, 'BATCH_JOB_COMPLETION_FORBIDDEN'));
  const batchWrongMarker = refused(attempt(USERS.admin,
    `${refuseAsOwner(`PERFORM set_config('app.admin_override','true',true); PERFORM set_config('crx.field_review_close','${C.batchDone}',true); UPDATE public.jobs SET status='completed' WHERE id='${C.batchScheduledComplete}'`)} v:=t;`),
    'batch close with another job’s marker', 'BATCH_JOB_COMPLETION_FORBIDDEN');
  const guardedStatusesAfterRefusal = guardedTransitions.map(({ jobId }) =>
    scalar(`SELECT status FROM public.jobs WHERE id='${jobId}';`)).join(':');
  for (const { jobId, target } of guardedTransitions) {
    psql(`BEGIN;
      SELECT set_config('app.admin_override','true',true);
      SELECT set_config('crx.field_review_close','${jobId}',true);
      UPDATE public.jobs SET status='${target}' WHERE id='${jobId}';
      COMMIT;`);
  }
  const guardedStatusesAfterMarker = guardedTransitions.map(({ jobId }) =>
    scalar(`SELECT status FROM public.jobs WHERE id='${jobId}';`)).join(':');
  psql(`SELECT public._sync_job_holds('${C.batchDone}'::uuid,'${USERS.admin}'::uuid);
    SELECT public._sync_job_holds('${C.rainEndJob}'::uuid,'${USERS.admin}'::uuid);`);
  const batchHoldBefore = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${C.batchDone}' AND hold_type='job' AND is_active;`);
  const rainHoldBefore = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${C.rainEndJob}' AND hold_type='job' AND is_active;`);
  psql(`BEGIN;
    SELECT set_config('crx.field_review_close','${C.batchDone}',true);
    UPDATE public.jobs SET status='completed' WHERE id='${C.batchDone}';
    COMMIT;`);
  const batchStatusAfterMarker = scalar(`SELECT status FROM public.jobs WHERE id='${C.batchDone}';`);
  const batchMissingRows = scalar(`SELECT count(*) FROM public.inventory WHERE product_id='${C.missing}' AND location='${MAIN}';`);
  const batchLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE job_id='${C.batchDone}' AND transaction_type='job_applied';`);
  const batchHoldAfter = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${C.batchDone}' AND hold_type='job' AND is_active;`);
  psql(`SELECT public._sync_job_holds('${C.batchDone}'::uuid,'${USERS.admin}'::uuid);`);
  const batchHoldAfterRetry = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${C.batchDone}' AND hold_type='job' AND is_active;`);
  psql(`UPDATE public.jobs SET status='cancelled' WHERE id='${C.rainEndJob}';`);
  const rainHoldAfter = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${C.rainEndJob}' AND hold_type='job' AND is_active;`);
  psql(`UPDATE public.jobs SET status='completed' WHERE id='${C.directOld}';`);
  const directOldStatus = scalar(`SELECT stock_path || ':' || status FROM public.jobs WHERE id='${C.directOld}';`);
  const oldStockBefore = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const oldCompleteCall = `public.complete_job('${C.old}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-old-complete-7')`;
  const oldCompletion = successful(attempt(USERS.admin, `${asUser(`SELECT ${oldCompleteCall} INTO r;`)} v:=r::text;`, { commit: true }), 'old-path completion');
  const oldCompletionReplay = successful(attempt(USERS.admin, `${asUser(`SELECT ${oldCompleteCall} INTO r;`)} v:=r::text;`), 'old-path completion replay');
  const oldStock = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const oldLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE job_id='${C.old}' AND transaction_type='job_applied';`);
  const oldLoad = refused(attempt(USERS.applicator, `${refuse(`PERFORM ${callConfirm({ load: u('298'), jobs: [C.old], inputs: [cInput(C.liquid, 1, {job_id:C.old,job_chemical_id:C.lineOld})], key:'field-old-load-refuse-7' })}`)} v:=t;`), 'old stock path load', 'FIELD_LOAD_JOB_NOT_OPEN_BATCH');
  recordCase(7, 'S18 batch and at-completion lifecycle', 'open batch transitions to completed or invoiced refuse without the matching review marker; matching markers allow both targets from scheduled and in_progress; reviewed completion releases its hold without taking stock; at_completion completion still behaves as before',
    `batch_rpc_refused=${batchCompletion.slice(0,90)}; batch_direct=${batchDirectCompletion}; status=${batchStatusAfterRefusal}->${batchStatusAfterMarker}; guarded=${guardedStatusesAfterRefusal}->${guardedStatusesAfterMarker}; wrong_marker=${batchWrongMarker}; missing_rows=${batchMissingRows}; batch_ledger=${batchLedger}; batch_hold=${batchHoldBefore}->${batchHoldAfter}/${batchHoldAfterRetry}; rain_hold=${rainHoldBefore}->${rainHoldAfter}; direct_old=${directOldStatus}; old_stock=${oldStockBefore}->${oldStock}; old_ledger=${oldLedger}; old_replay=${oldCompletionReplay===oldCompletion}; old_load_refused=${oldLoad.slice(0,70)}; old_result=${oldCompletion.slice(0,70)}`,
    batchDirectCompletion === 'P0001|BATCH_JOB_COMPLETION_FORBIDDEN: This batch job must close through field review before it can be completed or invoiced. Nothing was saved.'
      && batchStatusAfterRefusal === 'in_progress' && batchStatusAfterMarker === 'completed'
      && guardedTransitionRefusals.every((x) => x.includes('BATCH_JOB_COMPLETION_FORBIDDEN'))
      && batchWrongMarker.includes('BATCH_JOB_COMPLETION_FORBIDDEN')
      && guardedStatusesAfterRefusal === 'scheduled:scheduled:in_progress'
      && guardedStatusesAfterMarker === 'completed:invoiced:invoiced'
      && directOldStatus === 'at_completion:completed' && batchMissingRows === '0' && batchLedger === '0' && oldLedger === '1'
      && Number(oldStock) === Number(oldStockBefore) - 2 && oldLoad.includes('FIELD_LOAD_JOB_NOT_OPEN_BATCH')
      && batchHoldBefore !== '0' && batchHoldAfter === '0' && batchHoldAfterRetry === '0'
      && rainHoldBefore !== '0' && rainHoldAfter === '0' && oldCompletionReplay === oldCompletion);

  // 8. Blend ticket stock behavior and exact reverse are proved for both stock paths.
  psql(`INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit)
      VALUES ('${C.blendTicket1}','FL21-BT-B1','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendBatch}','[UNDO] Applicator',1,3,'gal'),
             ('${C.blendTicket2}','FL21-BT-B2','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendBatch}','[UNDO] Applicator',1,3,'gal'),
             ('${C.blendTicket3}','FL21-BT-O1','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendOld}','[UNDO] Applicator',1,3,'gal'),
             ('${C.blendTicket4}','FL21-BT-O2','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendOld}','[UNDO] Applicator',1,3,'gal'),
             ('${C.blendTicket5}','FL21-BT-O3','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendOld}','[UNDO] Applicator',1,3,'gal'),
             ('${C.blendTicket6}','FL21-BT-R9-B1','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendBatch}','[UNDO] Applicator',1,3,'gal');
    INSERT INTO public.blend_ticket_products (blend_ticket_id,product_id,product_name,quantity,unit,sequence_order)
      VALUES ('${C.blendTicket1}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0),('${C.blendTicket2}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0),
              ('${C.blendTicket3}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0),('${C.blendTicket4}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0),
              ('${C.blendTicket5}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0),
              ('${C.blendTicket6}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0);`);
  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs (id,job_number,customer_id,status,job_date,applicator_id,vehicle_id,total_acres,total_cost_cents,total_price_cents,created_by)
      VALUES ('${C.directInvoiceOldJob}','FL21-R10-OLD-INVOICE','${C.customer}','completed',current_date,
        '${USERS.applicator}','${C.vehicle}',1,3000,5000,'${USERS.admin}');
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat) VALUES ('${C.directInvoiceOldJob}','${C.saveField}',1);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${C.directInvoiceOldLine}','${C.directInvoiceOldJob}','${C.directInvoiceProduct}',1,'Gal',1,'Gal',false,3000,5000,0,'${MAIN}');
    INSERT INTO public.field_billing_defaults(field_id,customer_id,split_pct,is_primary,price_override_cents)
      VALUES ('${C.saveField}','${C.customer}',100,true,NULL) ON CONFLICT DO NOTHING;
    INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,payment_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit)
      VALUES ('${C.directInvoiceOldTicket}','FL21-R10-OLD-TICKET','${USERS.admin}','${C.customer}','completed','approved','unbilled',current_date,
        '${C.directInvoiceOldJob}','[UNDO] Applicator',1,1,'gal'),
             ('${C.directInvoiceBatchTicket}','FL21-R10-BATCH-TICKET','${USERS.admin}','${C.customer}','completed','approved','unbilled',current_date,
        '${C.blendBatch}','[UNDO] Applicator',1,1,'gal');
    INSERT INTO public.blend_ticket_fields(blend_ticket_id,field_id,customer_id,actual_acres)
      VALUES ('${C.directInvoiceOldTicket}','${C.saveField}','${C.customer}',1),
             ('${C.directInvoiceBatchTicket}','${C.saveField}','${C.customer}',1);
    INSERT INTO public.blend_ticket_products(blend_ticket_id,product_id,product_name,quantity,unit,rate_per_acre,rate_per_acre_unit,sequence_order)
      VALUES ('${C.directInvoiceOldTicket}','${C.directInvoiceProduct}','[UNDO] Direct Invoice Proof',1,'Gal',1,'Gal/ac',0),
             ('${C.directInvoiceBatchTicket}','${C.directInvoiceProduct}','[UNDO] Direct Invoice Proof',1,'Gal',1,'Gal/ac',0);`);
  psql(`INSERT INTO public.job_fields(job_id,field_id,acres_to_treat)
    VALUES ('${C.batchBillingVoid}','${C.saveField}',1);`);
  psql(`BEGIN;
    SELECT set_config('crx.field_review_close','${C.batchBillingVoid}',true);
    UPDATE public.jobs SET status='completed', completed_at=now() WHERE id='${C.batchBillingVoid}';
    COMMIT;`);
  const batchBilling = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.transfer_job_to_invoice('${C.batchBillingVoid}'::uuid,'${USERS.admin}'::uuid,'field-batch-bill-round15') INTO r;`)} v:=r::text;`,
    { commit: true }), 'field-reviewed batch job billing');
  const batchBillingInvoiceId = scalar(`SELECT invoice_id::text FROM public.jobs WHERE id='${C.batchBillingVoid}';`);
  const batchBillingState = scalar(`SELECT status || ':' || (invoice_id IS NOT NULL)::text FROM public.jobs WHERE id='${C.batchBillingVoid}';`);
  const batchVoidMarker = successful(attempt(USERS.admin,
    `${asUser(`PERFORM public.void_invoice('${batchBillingInvoiceId}'::uuid,'Round 15 field batch void proof','field-batch-void-round15');`)} v:=CASE WHEN current_setting('crx.field_review_close',true) IS NULL THEN 'marker_unset' ELSE current_setting('crx.field_review_close',true) END;`,
    { commit: true }), 'void invoiced batch job');
  const batchVoidJobState = scalar(`SELECT status || ':' || COALESCE(invoice_id::text,'none') FROM public.jobs WHERE id='${C.batchBillingVoid}';`);
  const batchVoidedInvoiceStatus = scalar(`SELECT status FROM public.invoices WHERE id='${batchBillingInvoiceId}';`);
  recordCase('7b', 'S18 reviewed batch billing and invoice void',
    'a field-reviewed batch job invoices through transfer_job_to_invoice; void_invoice succeeds without the review marker, cancels the unposted invoice, and restores the job to completed',
    `invoice=${batchBillingInvoiceId}; bill=${batchBillingState}; void_marker=${batchVoidMarker}; job_after_void=${batchVoidJobState}; invoice_after_void=${batchVoidedInvoiceStatus}; transfer=${batchBilling.slice(0,100)}`,
    batchBilling.includes(batchBillingInvoiceId) && batchBillingState === 'invoiced:true'
      && batchVoidMarker === 'marker_unset' && batchVoidJobState === 'completed:none'
      && batchVoidedInvoiceStatus === 'cancelled');
  const oldDirectInvoice = successful(attempt(USERS.admin,
    asUser(`SELECT public.create_invoice_from_blend_ticket('${C.directInvoiceOldTicket}'::uuid,'${USERS.admin}'::uuid,'field-r10-old-direct-invoice') INTO r;`) + ' v:=r::text;',
    { commit:true }), 'at-completion blend-ticket Direct Invoice');
  const oldDirectInvoiceState = scalar(`SELECT payment_status || ':' || (SELECT count(*) FROM public.invoices WHERE blend_ticket_id='${C.directInvoiceOldTicket}' AND deleted_at IS NULL)::text FROM public.blend_tickets WHERE id='${C.directInvoiceOldTicket}';`);
  const batchDirectInvoice = refused(attempt(USERS.admin,
    asUser(`SELECT public.create_invoice_from_blend_ticket('${C.directInvoiceBatchTicket}'::uuid,'${USERS.admin}'::uuid,'field-r10-batch-direct-invoice') INTO r;`) + ' v:=r::text;',
    { commit:true }), 'batch blend-ticket Direct Invoice',
    'This job is billed through field review, not from the blend ticket. Nothing was saved.');
  const batchDirectInvoiceState = scalar(`SELECT payment_status || ':' || (SELECT count(*) FROM public.invoices WHERE blend_ticket_id='${C.directInvoiceBatchTicket}' AND deleted_at IS NULL)::text FROM public.blend_tickets WHERE id='${C.directInvoiceBatchTicket}';`);
  recordCase('R10-direct-invoice', 'Direct Invoice stays on at-completion and refuses batch tickets',
    'a valid at-completion ticket bills normally; a batch ticket gets the plain field-review message with no invoice and remains unbilled',
    'at_completion=' + oldDirectInvoiceState + '; batch=' + batchDirectInvoice + '; batch_state=' + batchDirectInvoiceState,
    oldDirectInvoice.includes('invoice_ids') && oldDirectInvoiceState.startsWith('billed:1')
      && batchDirectInvoice.includes('This job is billed through field review, not from the blend ticket. Nothing was saved.')
      && batchDirectInvoiceState === 'unbilled:0');

  const billedAtCompletionRelink = refused(attempt(USERS.admin,
    `UPDATE public.blend_tickets SET job_id='${C.blendBatch}' WHERE id='${C.directInvoiceOldTicket}';`),
    'billed at-completion ticket relink to batch', 'BLEND_TICKET_BILLED_JOB_LOCKED');
  const billedTicketJobAfterRelink = scalar(`SELECT job_id::text FROM public.blend_tickets WHERE id='${C.directInvoiceOldTicket}';`);
  const unbilledToAtCompletion = successful(attempt(USERS.admin,
    // #2679 locks a ticket onto a job another ticket's invoice covers, so the round trip uses an uninvoiced at-completion job.
    `UPDATE public.blend_tickets SET job_id='${C.overrideJob}' WHERE id='${C.directInvoiceBatchTicket}'; v:='moved to at_completion';`,
    { commit:true }), 'unbilled ticket relink to at-completion');
  const unbilledBackToBatch = successful(attempt(USERS.admin,
    `UPDATE public.blend_tickets SET job_id='${C.blendBatch}' WHERE id='${C.directInvoiceBatchTicket}'; v:='moved to batch';`,
    { commit:true }), 'unbilled ticket relink back to batch');
  const unbilledAtCompletionAgain = successful(attempt(USERS.admin,
    `UPDATE public.blend_tickets SET job_id='${C.directInvoiceOldJob}' WHERE id='${C.directInvoiceBatchTicket}'; v:='moved to at_completion';`,
    { commit:true }), 'unbilled ticket at-completion relink before invoice');
  successful(attempt(USERS.admin, `INSERT INTO public.invoices(id,blend_ticket_id,customer_id,invoice_type,status,created_by)
      VALUES ('${C.directInvoiceUnbilledInvoice}','${C.directInvoiceBatchTicket}','${C.customer}','field_application','draft','${USERS.admin}');
      v:='active invoice linked';`, { commit:true }), 'active invoice on an unbilled at-completion ticket');
  const unbilledActiveInvoiceRelink = refused(attempt(USERS.admin,
    `UPDATE public.blend_tickets SET job_id='${C.blendBatch}' WHERE id='${C.directInvoiceBatchTicket}';`),
    'unbilled ticket with active invoice relink to batch', 'BLEND_TICKET_BILLED_JOB_LOCKED');
  const unbilledTicketStateAfterRelink = scalar(`SELECT payment_status || ':' || job_id::text || ':' ||
      (SELECT count(*) FROM public.invoices WHERE blend_ticket_id='${C.directInvoiceBatchTicket}' AND deleted_at IS NULL)
    FROM public.blend_tickets WHERE id='${C.directInvoiceBatchTicket}';`);
  recordCase('R13-ticket-relink', 'batch invoice guard checks ticket relinks',
    'a billed at-completion ticket cannot move to a batch job; an unbilled ticket without an invoice can move between at-completion and batch; an active invoice on an unbilled ticket also blocks relinking to batch; at-completion Direct Invoice remains available',
    `billed_relink=${billedAtCompletionRelink}; billed_job=${billedTicketJobAfterRelink}; unbilled_moves=${unbilledToAtCompletion}/${unbilledBackToBatch}/${unbilledAtCompletionAgain}; live_invoice_relink=${unbilledActiveInvoiceRelink}; unbilled_state=${unbilledTicketStateAfterRelink}; direct_invoice=${oldDirectInvoiceState}`,
    billedAtCompletionRelink.includes('BLEND_TICKET_BILLED_JOB_LOCKED')
      && billedTicketJobAfterRelink === C.directInvoiceOldJob
      && unbilledToAtCompletion.includes('moved to at_completion')
      && unbilledBackToBatch.includes('moved to batch')
      && unbilledAtCompletionAgain.includes('moved to at_completion')
      && unbilledActiveInvoiceRelink.includes('BLEND_TICKET_BILLED_JOB_LOCKED')
      && unbilledTicketStateAfterRelink === `unbilled:${C.directInvoiceOldJob}:1`
      && oldDirectInvoice.includes('invoice_ids') && oldDirectInvoiceState.startsWith('billed:1'));

  psql(`INSERT INTO public.jobs(id,job_number,customer_id,status,job_date,applicator_id,vehicle_id,total_acres,created_by)
      VALUES ('${C.linkedInvoiceJob}','FL21-R10-LINKED-INVOICE','${C.customer}','in_progress',current_date,
        '${USERS.applicator}','${C.vehicle}',1,'${USERS.admin}');
    INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,customer_id,status,review_status,payment_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit)
      VALUES ('${C.linkedInvoiceTicket}','FL21-R10-LINKED-TICKET','${USERS.admin}','${C.customer}','completed','approved','unbilled',current_date,
        '${C.linkedInvoiceJob}','[UNDO] Applicator',1,1,'gal');`);
  const linkedConfirmCall = callConfirm({ load:C.linkedInvoiceLoad,jobs:[C.linkedInvoiceJob],inputs:[cInput(C.missing,1,{unit:'cup'})],
    key:'field-r10-linked-invoice-load',finished:10,actorName:'[UNDO] Applicator' });
  const linkedLoad = JSON.parse(successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedConfirmCall + ' INTO r;') + ' v:=r::text;',
    { commit:true }), 'batch load before manual invoice link'));
  const linkedInputs = [cInput(C.missing,1,{unit:'cup'})];
  const linkedConfirmReplayBeforeInvoice = successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedConfirmCall + ' INTO r; v:=r::text;')), 'confirm replay before invoice');
  const linkedConfirmReplayMatches = JSON.stringify(JSON.parse(linkedConfirmReplayBeforeInvoice)) === JSON.stringify(linkedLoad);
  const linkedAddCall = callAdd(C.linkedInvoiceLoad,linkedLoad.current_revision_id,linkedInputs,'field-r13-linked-invoice-add');
  const linkedAdd = JSON.parse(successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedAddCall + ' INTO r;') + ' v:=r::text;', { commit:true }), 'add before invoice'));
  const linkedAddReplayBeforeInvoice = successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedAddCall + ' INTO r; v:=r::text;')), 'add replay before invoice');
  const linkedCorrectCall = callCorrect(C.linkedInvoiceLoad,linkedAdd.current_revision_id,linkedInputs,
    'field-r13-linked-invoice-correct','invoice replay proof');
  const linkedCorrect = JSON.parse(successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedCorrectCall + ' INTO r;') + ' v:=r::text;', { commit:true }), 'correct before invoice'));
  const linkedCorrectReplayBeforeInvoice = successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedCorrectCall + ' INTO r; v:=r::text;')), 'correct replay before invoice');
  const linkedRevision = linkedCorrect.current_revision_id;
  const linkedLeftoverCall = callLeftover(C.linkedInvoiceLoad,linkedRevision,0,'ran_dry','field-r13-linked-invoice-leftover');
  const linkedLeftover = successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedLeftoverCall + ' INTO r; v:=r::text;'), { commit:true }), 'leftover before invoice');
  const linkedLeftoverReplayBeforeInvoice = successful(attempt(USERS.admin,
    asUser('SELECT ' + linkedLeftoverCall + ' INTO r; v:=r::text;')), 'leftover replay before invoice');
  assert.deepEqual(JSON.parse(linkedConfirmReplayBeforeInvoice), linkedLoad);
  assert.equal(JSON.parse(linkedAddReplayBeforeInvoice).current_revision_id, linkedAdd.current_revision_id);
  assert.equal(JSON.parse(linkedCorrectReplayBeforeInvoice).current_revision_id, linkedCorrect.current_revision_id);
  assert.equal(linkedLeftoverReplayBeforeInvoice, linkedLeftover);
  successful(attempt(USERS.admin, `INSERT INTO public.invoices(id,blend_ticket_id,customer_id,invoice_type,status,created_by)
      VALUES ('${C.linkedInvoice}','${C.linkedInvoiceTicket}','${C.customer}','field_application','draft','${USERS.admin}');`,
    { commit:true }), 'manual draft invoice link');
  const linkedConfirmRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + callConfirm({ load:C.linkedInvoiceConfirmLoad,jobs:[C.linkedInvoiceJob],inputs:linkedInputs,
      key:'field-r10-linked-invoice-confirm',finished:10 }) + ' INTO r;') + ' v:=r::text;'),
    'confirm after a linked draft invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const linkedAddRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + callAdd(C.linkedInvoiceLoad,linkedRevision,linkedInputs,'field-r10-linked-invoice-add') + ' INTO r;') + ' v:=r::text;'),
    'add after a linked draft invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const linkedCorrectRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + callCorrect(C.linkedInvoiceLoad,linkedRevision,linkedInputs,'field-r10-linked-invoice-correct','invoice link') + ' INTO r;') + ' v:=r::text;'),
    'correct after a linked draft invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const linkedLeftoverRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + callLeftover(C.linkedInvoiceLoad,linkedRevision,0,'ran_dry','field-r10-linked-invoice-leftover') + ' INTO r;') + ' v:=r::text;'),
    'leftover after a linked draft invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const linkedLoadState = () => scalar(`SELECT l.current_revision_id::text || ':' || COALESCE(l.leftover_recorded_revision_id::text,'NULL') || ':' ||
      (SELECT count(*) FROM public.field_load_revisions r WHERE r.load_id=l.id)::text || ':' ||
      (SELECT count(*) FROM public.inventory_transactions t WHERE t.field_load_id=l.id)::text || ':' ||
      (SELECT count(*) FROM public.field_load_jobs lj WHERE lj.job_id='${C.linkedInvoiceJob}')::text
    FROM public.field_loads l WHERE l.id='${C.linkedInvoiceLoad}';`);
  const linkedStateAfter = linkedLoadState();
  recordCase('R10-linked-invoice-loads', 'a manually linked invoice closes every load write',
    'fresh confirm, add, correct and leftover all return FIELD_LOAD_ALREADY_INVOICED for a ticket linked through a draft invoice; exact pre-invoice replays still worked; the existing load stays unchanged',
    'refusals=' + [linkedConfirmRefusal,linkedAddRefusal,linkedCorrectRefusal,linkedLeftoverRefusal].map((x)=>x.includes('FIELD_LOAD_ALREADY_INVOICED')).join(',')
      + '; before_replay=' + [linkedConfirmReplayMatches,linkedAddReplayBeforeInvoice.includes(linkedAdd.current_revision_id),
        linkedCorrectReplayBeforeInvoice.includes(linkedCorrect.current_revision_id),linkedLeftoverReplayBeforeInvoice===linkedLeftover].join(',')
      + '; load_state=' + linkedStateAfter,
    [linkedConfirmRefusal,linkedAddRefusal,linkedCorrectRefusal,linkedLeftoverRefusal].every((x)=>x.includes('FIELD_LOAD_ALREADY_INVOICED'))
      && linkedConfirmReplayMatches
      && linkedAddReplayBeforeInvoice.includes(linkedAdd.current_revision_id)
      && linkedCorrectReplayBeforeInvoice.includes(linkedCorrect.current_revision_id)
      && linkedLeftoverReplayBeforeInvoice === linkedLeftover
      && linkedStateAfter === linkedRevision + ':' + linkedRevision + ':3:0:1');

  const replayInvoiceConfirmRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedConfirmCall + ' INTO r;') + ' v:=r::text;'), 'confirm replay after active invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const replayInvoiceAddRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedAddCall + ' INTO r;') + ' v:=r::text;'), 'add replay after active invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const replayInvoiceCorrectRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedCorrectCall + ' INTO r;') + ' v:=r::text;'), 'correct replay after active invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const replayInvoiceLeftoverRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedLeftoverCall + ' INTO r;') + ' v:=r::text;'), 'leftover replay after active invoice', 'FIELD_LOAD_ALREADY_INVOICED');
  const replayInvoiceRefusals = [replayInvoiceConfirmRefusal,replayInvoiceAddRefusal,replayInvoiceCorrectRefusal,replayInvoiceLeftoverRefusal];
  const noLoadJsonReturned = (result) => !result.includes('"load_id"') && !result.includes('"current_revision_id"');
  const noReplayJson = replayInvoiceRefusals.every(noLoadJsonReturned);
  const replayStateAfterActiveInvoice = linkedLoadState();
  successful(attempt(USERS.admin, `UPDATE public.invoices SET status='cancelled' WHERE id='${C.linkedInvoice}'; v:='cancelled';`,
    { commit:true }), 'cancel linked draft invoice');
  const replayAfterCancelledInvoice = [
    successful(attempt(USERS.admin, asUser('SELECT ' + linkedConfirmCall + ' INTO r; v:=r::text;')), 'confirm retry after cancelled invoice'),
    successful(attempt(USERS.admin, asUser('SELECT ' + linkedAddCall + ' INTO r; v:=r::text;')), 'add retry after cancelled invoice'),
    successful(attempt(USERS.admin, asUser('SELECT ' + linkedCorrectCall + ' INTO r; v:=r::text;')), 'correct retry after cancelled invoice'),
    successful(attempt(USERS.admin, asUser('SELECT ' + linkedLeftoverCall + ' INTO r; v:=r::text;')), 'leftover retry after cancelled invoice'),
  ];
  const replayAfterCancelMatches = replayAfterCancelledInvoice[0] === linkedConfirmReplayBeforeInvoice
    && replayAfterCancelledInvoice[1] === linkedAddReplayBeforeInvoice
    && replayAfterCancelledInvoice[2] === linkedCorrectReplayBeforeInvoice
    && replayAfterCancelledInvoice[3] === linkedLeftoverReplayBeforeInvoice;
  const replayStateAfterCancel = linkedLoadState();
  successful(attempt(USERS.admin,
    `UPDATE public.jobs SET invoice_id='${C.linkedInvoice}' WHERE id='${C.linkedInvoiceJob}'; v:='job invoice pointer set';`,
    { commit:true }), 'set linked job invoice pointer');
  const confirmJobInvoiceRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedConfirmCall + ' INTO r;') + ' v:=r::text;'), 'confirm retry after job invoice pointer', 'FIELD_LOAD_JOB_NOT_OPEN_BATCH');
  const addJobInvoiceRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedAddCall + ' INTO r;') + ' v:=r::text;'), 'add retry after job invoice pointer', 'FIELD_LOAD_JOB_NOT_OPEN_BATCH');
  const correctJobInvoiceRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedCorrectCall + ' INTO r;') + ' v:=r::text;'), 'correct retry after job invoice pointer', 'FIELD_LOAD_JOB_NOT_OPEN_BATCH');
  const leftoverJobInvoiceRefusal = refused(attempt(USERS.admin,
    asUser('SELECT ' + linkedLeftoverCall + ' INTO r;') + ' v:=r::text;'), 'leftover retry after job invoice pointer', 'FIELD_LOAD_ALREADY_INVOICED');
  const jobInvoiceRefusals = [confirmJobInvoiceRefusal,addJobInvoiceRefusal,correctJobInvoiceRefusal,leftoverJobInvoiceRefusal];
  const replayStateAfterJobInvoice = linkedLoadState();
  recordCase('R13-linked-invoice-replay', 'keyed load retries recheck the invoice and access cutoff',
    'all four exact retries refuse with no JSON after a linked active ticket invoice; after cancellation they return the original results without changing revisions/stock; a job invoice pointer again refuses all four with their existing cutoffs',
    `active=${replayInvoiceRefusals.map((x)=>x.split('|')[0]).join(',')}; no_json=${noReplayJson}; cancelled_replay=${replayAfterCancelMatches}; job_invoice=${jobInvoiceRefusals.map((x)=>x.split('|')[0]).join(',')}; state=${replayStateAfterActiveInvoice}/${replayStateAfterCancel}/${replayStateAfterJobInvoice}`,
    replayInvoiceRefusals.every((x)=>x.includes('FIELD_LOAD_ALREADY_INVOICED')) && noReplayJson
      && replayStateAfterActiveInvoice === linkedStateAfter && replayAfterCancelMatches
      && replayStateAfterCancel === linkedStateAfter
      && confirmJobInvoiceRefusal.includes('FIELD_LOAD_JOB_NOT_OPEN_BATCH')
      && addJobInvoiceRefusal.includes('FIELD_LOAD_JOB_NOT_OPEN_BATCH')
      && correctJobInvoiceRefusal.includes('FIELD_LOAD_JOB_NOT_OPEN_BATCH')
      && leftoverJobInvoiceRefusal.includes('FIELD_LOAD_ALREADY_INVOICED')
      && jobInvoiceRefusals.every(noLoadJsonReturned)
      && replayStateAfterJobInvoice === linkedStateAfter);

  const beforeBlend = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const batchRecordBefore = successful(attempt(USERS.admin, `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket1}'::uuid,'${USERS.admin}'::uuid,'field-blend-batch-before-8a')) INTO r;`)} v:=r::text;`, { commit: true }), 'batch blend record before load');
  const batchRecordBeforeReplay = successful(attempt(USERS.admin, `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket1}'::uuid,'${USERS.admin}'::uuid,'field-blend-batch-before-8a')) INTO r;`)} v:=r::text;`), 'batch blend create replay before load');
  const batchStockFlag = scalar(`SELECT stock_deducted::text FROM public.application_records WHERE source_id='${C.blendTicket1}';`);
  const deniedBatchTicketRecord = refused(attempt(USERS_EXTRA.deniedRep,
    `${refuse(`PERFORM public.create_application_record_from_blend_ticket('${C.blendTicket2}'::uuid,'${USERS_EXTRA.deniedRep}'::uuid,'field-r8-denied-batch-ticket')`)} v:=t;`),
  'jobs-denied rep batch-path blend ticket', 'INSUFFICIENT_ROLE');
  const deniedBatchTicketRecordCount = scalar(`SELECT count(*) FROM public.application_records WHERE source_type='blend_ticket' AND source_id='${C.blendTicket2}';`);
  recordCase('R8-blend-batch-denied', 'jobs-denied sales rep is refused on batch blend tickets',
    'the batch branch checks jobs-page access and writes no application record',
    `refusal=${deniedBatchTicketRecord.slice(0,100)}; records=${deniedBatchTicketRecordCount}`,
    deniedBatchTicketRecord.includes('INSUFFICIENT_ROLE') && deniedBatchTicketRecordCount === '0');

  // Round 9: current jobs-page access must be checked before a batch replay receipt is returned.
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.profiles SET denied_pages=ARRAY[]::text[] WHERE id='${USERS_EXTRA.deniedRep}'; COMMIT;`);
  const batchReplayBeforeAccessLoss = successful(attempt(USERS_EXTRA.deniedRep,
    `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket6}'::uuid,'${USERS_EXTRA.deniedRep}'::uuid,'field-r9-batch-replay-access')) INTO r;`)} v:=r::text;`,
    { commit:true }), 'batch blend record before jobs access is denied');
  const batchReplayRecordId = JSON.parse(batchReplayBeforeAccessLoss)[0];
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${USERS_EXTRA.deniedRep}'; COMMIT;`);
  const batchReplayAfterAccessLoss = refused(attempt(USERS_EXTRA.deniedRep,
    `${refuse(`PERFORM public.create_application_record_from_blend_ticket('${C.blendTicket6}'::uuid,'${USERS_EXTRA.deniedRep}'::uuid,'field-r9-batch-replay-access')`)} v:=t;`),
    'batch blend replay after jobs access is denied', 'INSUFFICIENT_ROLE');
  const batchReplayRecordState = scalar(`SELECT count(*)::text || ':' || bool_and(stock_deducted)::text
    FROM public.application_records WHERE source_type='blend_ticket' AND source_id='${C.blendTicket6}';`);
  // Sol r7 HIGH: a rep with jobs access cannot file another salesperson's approved batch ticket.
  const otherRepTicket = u('7fa');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.profiles SET denied_pages=ARRAY[]::text[] WHERE id='${USERS_EXTRA.deniedRep}';
    INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit,salesman_id)
      VALUES ('${otherRepTicket}','FL21-BT-R7-OTHER','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendBatch}','[UNDO] Applicator',1,3,'gal','${USERS.admin}');
    INSERT INTO public.blend_ticket_products (blend_ticket_id,product_id,product_name,quantity,unit,sequence_order)
      VALUES ('${otherRepTicket}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0);
    COMMIT;`);
  const otherRepRefusal = refused(attempt(USERS_EXTRA.deniedRep,
    `${refuse(`PERFORM public.create_application_record_from_blend_ticket('${otherRepTicket}'::uuid,'${USERS_EXTRA.deniedRep}'::uuid,'field-r7-other-rep-ticket')`)} v:=t;`),
    'rep files another salesperson batch ticket', 'SALESMAN_SCOPE_DENIED');
  const otherRepRecords = scalar(`SELECT count(*) FROM public.application_records WHERE source_type='blend_ticket' AND source_id='${otherRepTicket}';`);
  const otherRepAdmin = successful(attempt(USERS.admin,
    `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${otherRepTicket}'::uuid,'${USERS.admin}'::uuid,'field-r7-other-rep-admin')) INTO r;`)} v:=r::text;`,
    { commit:true }), 'admin files a named batch ticket');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${USERS_EXTRA.deniedRep}'; COMMIT;`);
  recordCase('R7-rep-own-ticket', 'a rep files only their own or an unassigned batch blend ticket',
    'a rep with jobs access is refused SALESMAN_SCOPE_DENIED on a ticket naming another salesperson and no record is written; an admin can still file it',
    `refusal=${otherRepRefusal.slice(0,100)}; rep_records=${otherRepRecords}; admin=${otherRepAdmin.slice(0,60)}`,
    otherRepRefusal.includes('SALESMAN_SCOPE_DENIED') && otherRepRecords === '0' && otherRepAdmin.startsWith('['));
  // Sol r8 HIGH: a soft-deleted approved batch ticket is never filed, even from an old link.
  const deletedTicket = u('7f5');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit,deleted_at)
      VALUES ('${deletedTicket}','FL21-BT-R8-DELETED','${USERS.admin}','${C.customer}','completed','approved',current_date,'${C.blendBatch}','[UNDO] Applicator',1,3,'gal',now());
    INSERT INTO public.blend_ticket_products (blend_ticket_id,product_id,product_name,quantity,unit,sequence_order)
      VALUES ('${deletedTicket}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0);
    COMMIT;`);
  const deletedTicketRefusal = refused(attempt(USERS.admin,
    `${refuse(`PERFORM public.create_application_record_from_blend_ticket('${deletedTicket}'::uuid,'${USERS.admin}'::uuid,'field-r8-deleted-ticket')`)} v:=t;`),
    'admin files a deleted batch ticket', 'BLEND_TICKET_DELETED');
  const deletedTicketRecords = scalar(`SELECT count(*) FROM public.application_records WHERE source_type='blend_ticket' AND source_id='${deletedTicket}';`);
  recordCase('R8-deleted-ticket', 'a deleted batch blend ticket cannot be filed',
    'the batch branch refuses BLEND_TICKET_DELETED and writes no application record',
    `refusal=${deletedTicketRefusal.slice(0,100)}; records=${deletedTicketRecords}`,
    deletedTicketRefusal.includes('BLEND_TICKET_DELETED') && deletedTicketRecords === '0');

  // Sol r8 HIGH: a batch job with sprayed acres and no load cannot be cancelled or deleted.
  const sprayedJob = u('7f6');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.jobs (id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,created_by,stock_path)
      VALUES ('${sprayedJob}','FL21-R8-SPRAYED','${C.customer}',current_date,'in_progress','${USERS.applicator}','${C.vehicle}',100,'${USERS.admin}','batch');
    INSERT INTO public.job_applied_records (job_id,application_date,applied_acres) VALUES ('${sprayedJob}',current_date,20);
    COMMIT;`);
  const sprayedCancel = refused(attempt(USERS.admin,
    `${refuseAsOwner(`UPDATE public.jobs SET status='cancelled' WHERE id='${sprayedJob}'`)} v:=t;`),
    'cancel a batch job with sprayed acres', 'JOB_HAS_SPRAYED_ACRES');
  const sprayedDelete = refused(attempt(USERS.admin,
    `${refuseAsOwner(`UPDATE public.jobs SET deleted_at=now() WHERE id='${sprayedJob}'`)} v:=t;`),
    'delete a batch job with sprayed acres', 'JOB_HAS_SPRAYED_ACRES');
  const sprayedJobState = scalar(`SELECT status || ':' || (deleted_at IS NULL)::text FROM public.jobs WHERE id='${sprayedJob}';`);
  recordCase('R8-sprayed-cancel', 'a batch job with sprayed acres cannot be cancelled or deleted before its load',
    'cancel and soft-delete both refuse JOB_HAS_SPRAYED_ACRES and the job stays open; a zero-acre unloaded batch job still cancels (R12)',
    `cancel=${sprayedCancel.slice(0,90)}; delete=${sprayedDelete.slice(0,90)}; state=${sprayedJobState}`,
    sprayedCancel.includes('JOB_HAS_SPRAYED_ACRES') && sprayedDelete.includes('JOB_HAS_SPRAYED_ACRES') && sprayedJobState === 'in_progress:true');

  // Codex App P2 (4b405e3d0): filing takes the job row before the ticket, the order Undo Filing uses
  // (job FOR SHARE, then ticket). A session holding that order makes filing wait, not deadlock.
  const lockOrderTicket = u('7f7');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit)
      VALUES ('${lockOrderTicket}','FL21-BT-LOCK-ORDER','${USERS.admin}','${C.customer}','completed','approved',current_date,'${sprayedJob}','[UNDO] Applicator',1,3,'gal');
    INSERT INTO public.blend_ticket_products (blend_ticket_id,product_id,product_name,quantity,unit,sequence_order)
      VALUES ('${lockOrderTicket}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0);
    COMMIT;`);
  const undoOrderPromise = startSql(prepareConcurrentSql(USERS.admin,
    `PERFORM 1 FROM public.jobs WHERE id='${sprayedJob}' FOR SHARE; PERFORM pg_sleep(0.8);
     PERFORM 1 FROM public.blend_tickets WHERE id='${lockOrderTicket}' FOR UPDATE; v:='{}'::jsonb;`, 'UNDO-ORDER-FIRST', null));
  await new Promise((resolve) => setTimeout(resolve, 450));
  const fileAfterUndoOrderPromise = startSql(prepareConcurrentSql(USERS.admin,
    `v := to_jsonb(public.create_application_record_from_blend_ticket('${lockOrderTicket}'::uuid,'${USERS.admin}'::uuid,'field-lock-order-file'));`, 'FILE-AFTER-UNDO-ORDER'));
  const [undoOrderFirst, fileAfterUndoOrder] = await Promise.all([undoOrderPromise, fileAfterUndoOrderPromise]);
  const lockOrderRecords = scalar(`SELECT count(*) FROM public.application_records WHERE source_type='blend_ticket' AND source_id='${lockOrderTicket}';`);
  recordCase('CX-file-undo-lock-order', 'filing waits behind Undo Filing lock order instead of deadlocking',
    'a session holding the job FOR SHARE then the ticket FOR UPDATE (Undo Filing order) commits; filing the same ticket waits on the job row, then files one record; no deadlock',
    `undo_order=${resultNotice(undoOrderFirst)}; file=${resultNotice(fileAfterUndoOrder).slice(0,90)}; records=${lockOrderRecords}`,
    undoOrderFirst.code === 0 && fileAfterUndoOrder.code === 0
      && resultNotice(undoOrderFirst).startsWith('ok|') && resultNotice(fileAfterUndoOrder).startsWith('ok|')
      && !/deadlock/i.test(`${resultNotice(undoOrderFirst)} ${resultNotice(fileAfterUndoOrder)}`) && lockOrderRecords === '1');

  // Sol r9 HIGH: a filed blend ticket blocks cancel/delete of its batch job until the filing is undone.
  const filedJob = u('7f8'); const filedTicket = u('7eb');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.jobs (id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,created_by,stock_path)
      VALUES ('${filedJob}','FL21-R9-FILED','${C.customer}',current_date,'scheduled','${USERS.applicator}','${C.vehicle}',100,'${USERS.admin}','batch');
    INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit)
      VALUES ('${filedTicket}','FL21-BT-R9-FILED','${USERS.admin}','${C.customer}','completed','approved',current_date,'${filedJob}','[UNDO] Applicator',1,3,'gal');
    INSERT INTO public.blend_ticket_products (blend_ticket_id,product_id,product_name,quantity,unit,sequence_order)
      VALUES ('${filedTicket}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0);
    COMMIT;`);
  const filedRecord = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${filedTicket}'::uuid,'${USERS.admin}'::uuid,'field-r9-filed-ticket')) INTO r;`)} v:=r::text;`,
    { commit:true }), 'file a batch ticket before cancel'))[0];
  const filedCancel = refused(attempt(USERS.admin,
    `${refuseAsOwner(`UPDATE public.jobs SET status='cancelled' WHERE id='${filedJob}'`)} v:=t;`),
    'cancel a batch job with a filed ticket', 'JOB_HAS_FILED_BLEND_TICKET');
  const filedDelete = refused(attempt(USERS.admin,
    `${refuseAsOwner(`UPDATE public.jobs SET deleted_at=now() WHERE id='${filedJob}'`)} v:=t;`),
    'delete a batch job with a filed ticket', 'JOB_HAS_FILED_BLEND_TICKET');
  successful(attempt(USERS.admin,
    `${asUser(`SELECT public.reverse_application_record('${filedRecord}'::uuid,'field-r9-filed-undo') INTO r;`)} v:=r::text;`,
    { commit:true }), 'undo the filing');
  const cancelAfterUndo = attempt(USERS.admin,
    `${refuseAsOwner(`UPDATE public.jobs SET status='cancelled' WHERE id='${filedJob}'`)} v:=t;`, { commit:true });
  const filedJobState = scalar(`SELECT status FROM public.jobs WHERE id='${filedJob}';`);
  recordCase('R9-filed-ticket-cancel', 'a batch job with a filed blend ticket cannot be cancelled or deleted until the filing is undone',
    'cancel and soft-delete refuse JOB_HAS_FILED_BLEND_TICKET while the record exists; after Undo Filing the cancel commits',
    `cancel=${filedCancel.slice(0,90)}; delete=${filedDelete.slice(0,90)}; after_undo=${cancelAfterUndo}; state=${filedJobState}`,
    filedCancel.includes('JOB_HAS_FILED_BLEND_TICKET') && filedDelete.includes('JOB_HAS_FILED_BLEND_TICKET')
      && cancelAfterUndo === 'ok|NOT REFUSED' && filedJobState === 'cancelled');

  // Codex App P2 (a7487492e): a ticket linked to a cancelled or deleted batch job cannot be filed.
  const endedTicket = u('7ec'); const deletedJob = u('7ed'); const deletedJobTicket = u('7e9');
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.jobs (id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,created_by,stock_path,deleted_at)
      VALUES ('${deletedJob}','FL21-CX-DELETED','${C.customer}',current_date,'scheduled','${USERS.applicator}','${C.vehicle}',100,'${USERS.admin}','batch',now());
    INSERT INTO public.blend_tickets (id,ticket_number,uploaded_by,customer_id,status,review_status,ticket_date,job_id,applicator_name,total_acres,total_volume,total_volume_unit) VALUES
      ('${endedTicket}','FL21-BT-CX-CANCELLED','${USERS.admin}','${C.customer}','completed','approved',current_date,'${filedJob}','[UNDO] Applicator',1,3,'gal'),
      ('${deletedJobTicket}','FL21-BT-CX-DELETED-JOB','${USERS.admin}','${C.customer}','completed','approved',current_date,'${deletedJob}','[UNDO] Applicator',1,3,'gal');
    INSERT INTO public.blend_ticket_products (blend_ticket_id,product_id,product_name,quantity,unit,sequence_order) VALUES
      ('${endedTicket}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0),
      ('${deletedJobTicket}','${C.liquid}','[UNDO] Liquid Proof',3,'gal',0);
    COMMIT;`);
  const cancelledJobFiling = refused(attempt(USERS.admin,
    `${refuse(`PERFORM public.create_application_record_from_blend_ticket('${endedTicket}'::uuid,'${USERS.admin}'::uuid,'field-cx-cancelled-job-file')`)} v:=t;`),
    'file a ticket on a cancelled batch job', 'BATCH_JOB_ENDED');
  const deletedJobFiling = refused(attempt(USERS.admin,
    `${refuse(`PERFORM public.create_application_record_from_blend_ticket('${deletedJobTicket}'::uuid,'${USERS.admin}'::uuid,'field-cx-deleted-job-file')`)} v:=t;`),
    'file a ticket on a deleted batch job', 'BATCH_JOB_ENDED');
  const endedJobRecords = scalar(`SELECT count(*) FROM public.application_records WHERE source_type='blend_ticket' AND source_id IN ('${endedTicket}','${deletedJobTicket}');`);
  recordCase('CX-ended-job-filing', 'a blend ticket on a cancelled or deleted batch job cannot be filed',
    'filing refuses BATCH_JOB_ENDED for both a cancelled and a soft-deleted batch job and writes no application record',
    `cancelled=${cancelledJobFiling.slice(0,90)}; deleted=${deletedJobFiling.slice(0,90)}; records=${endedJobRecords}`,
    cancelledJobFiling.includes('BATCH_JOB_ENDED') && deletedJobFiling.includes('BATCH_JOB_ENDED') && endedJobRecords === '0');
  const batchLoad = JSON.parse(successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({ load:C.loadBlendBatch, jobs:[C.blendBatch], inputs:[cInput(C.liquid,3,{job_id:C.blendBatch,job_chemical_id:C.lineBlendBatch})], key:'field-blend-load-8', finished:100 })} INTO r;`)} v:=r::text;`,
    { commit: true }), 'batch load between blend records'));
  const afterBatchLoad = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const relinkStockBefore = afterBatchLoad;
  const relinkFirst = startSql(prepareConcurrentSql(USERS.admin,
    `UPDATE public.blend_tickets SET job_id='${C.blendBatch}' WHERE id='${C.blendTicket4}'; PERFORM pg_sleep(1.5); v:='{}'::jsonb;`,
    'BLEND-RELINK-FIRST'));
  await new Promise((resolve) => setTimeout(resolve, 450));
  const relinkCreate = startSql(prepareConcurrentSql(USERS.admin,
    `v := to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket4}'::uuid,'${USERS.admin}'::uuid,'field-blend-relink-race-8'));`,
    'BLEND-RELINK-CREATE'));
  const [relinkUpdateResult, relinkCreateResult] = await Promise.all([relinkFirst, relinkCreate]);
  const relinkRecord = scalar(`SELECT stock_deducted::text || ':' || id::text FROM public.application_records WHERE source_id='${C.blendTicket4}';`);
  const relinkRecordId = relinkRecord.split(':')[1];
  const relinkLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE transaction_type='job_applied'
    AND strpos(COALESCE(notes,''),'(application record ${relinkRecordId})')>0;`);
  const relinkStockAfter = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const batchRecordAfter = successful(attempt(USERS.admin, `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket2}'::uuid,'${USERS.admin}'::uuid,'field-blend-batch-after-8b')) INTO r;`)} v:=r::text;`, { commit: true }), 'batch blend record after load');
  const batchAfterFlag = scalar(`SELECT stock_deducted::text FROM public.application_records WHERE source_id='${C.blendTicket2}';`);
  // Mason 2026-11-30 (Sol r4, "warn now"): the record still saves, and its activity says when no load has drawn the job's stock.
  const noLoadWarnings = (ticket) => scalar(`SELECT count(*) FROM public.activity_feed WHERE event_type='application_record_created'
    AND related_entity_id='${ticket}' AND strpos(description,'warning: no field load entered yet for this job')>0;`);
  const warnBefore = noLoadWarnings(C.blendTicket1);
  const warnAfter = noLoadWarnings(C.blendTicket2);
  const batchReverse = successful(attempt(USERS.admin, `${asUser(`SELECT public.reverse_application_record((SELECT id FROM public.application_records WHERE source_id='${C.blendTicket1}'),'field-blend-reverse-before-8a') INTO r;`)} v:=r::text;`, { commit: true }), 'batch blend reverse before load');
  const batchReplay = successful(attempt(USERS.admin, `${asUser(`SELECT public.reverse_application_record('${JSON.parse(batchReverse).application_record_id}'::uuid,'field-blend-reverse-before-8a') INTO r;`)} v:=r::text;`), 'batch blend reverse replay before load');
  const reverseOtherActor = refused(attempt(USERS_EXTRA.admin2,
    `${refuse(`PERFORM public.reverse_application_record('${JSON.parse(batchReverse).application_record_id}'::uuid,'field-blend-reverse-before-8a')`)} v:=t;`),
    'reverse replay by a different admin', 'IDEMPOTENCY_ACTOR_MISMATCH');
  const reverseNullKey = refused(attempt(USERS.admin,
    `${refuse(`PERFORM public.reverse_application_record((SELECT id FROM public.application_records WHERE source_id='${C.blendTicket2}'),NULL)`)} v:=t;`),
    'reverse application record without key', 'IDEMPOTENCY_KEY_REQUIRED');
  const reverseNewKey = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.reverse_application_record('${JSON.parse(batchReverse).application_record_id}'::uuid,'field-blend-reverse-new-key-8a') INTO r;`)} v:=r::text;`, { commit: true }),
    'batch blend second reverse with new key'));
  const batchReverseAfter = successful(attempt(USERS.admin, `${asUser(`SELECT public.reverse_application_record((SELECT id FROM public.application_records WHERE source_id='${C.blendTicket2}'),'field-blend-reverse-after-8b') INTO r;`)} v:=r::text;`, { commit: true }), 'batch blend reverse after load');
  const batchReverseAfterReplay = successful(attempt(USERS.admin, `${asUser(`SELECT public.reverse_application_record('${JSON.parse(batchReverseAfter).application_record_id}'::uuid,'field-blend-reverse-after-8b') INTO r;`)} v:=r::text;`), 'batch blend reverse replay after load');
  const afterBatchBlend = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const beforeOldBlend = afterBatchBlend;
  const oldRecord = successful(attempt(USERS.admin, `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket3}'::uuid,'${USERS.admin}'::uuid,'field-blend-old-8b')) INTO r;`)} v:=r::text;`, { commit: true }), 'old blend record');
  const oldRecordReplay = successful(attempt(USERS.admin, `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket3}'::uuid,'${USERS.admin}'::uuid,'field-blend-old-8b')) INTO r;`)} v:=r::text;`), 'old blend create replay');
  const oldAfterDeduct = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const oldRecordId = scalar(`SELECT id::text FROM public.application_records WHERE source_id='${C.blendTicket3}';`);
  const oldReverse = successful(attempt(USERS.admin, `${asUser(`SELECT public.reverse_application_record('${oldRecordId}'::uuid,'field-blend-old-reverse-8b') INTO r;`)} v:=r::text;`, { commit: true }), 'old blend reverse');
  const oldReplay = successful(attempt(USERS.admin, `${asUser(`SELECT public.reverse_application_record('${oldRecordId}'::uuid,'field-blend-old-reverse-8b') INTO r;`)} v:=r::text;`), 'old blend reverse replay');
  const afterOldReverse = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  recordCase('M4', 'blend-ticket relink race locks and rereads its stock path',
    'when an at_completion ticket is relinked to a batch job while creation waits, the created record is batch-path and makes no stock movement',
    `relink=${resultNotice(relinkUpdateResult)}; create=${resultNotice(relinkCreateResult)}; record=${relinkRecord}; ledger=${relinkLedger}; stock=${relinkStockBefore}->${relinkStockAfter}`,
    relinkUpdateResult.code === 0 && relinkCreateResult.code === 0 && resultNotice(relinkUpdateResult).startsWith('ok|')
      && resultNotice(relinkCreateResult).startsWith('ok|') && relinkRecord.startsWith('false:')
      && relinkLedger === '0' && relinkStockAfter === relinkStockBefore);
  recordCase(8, 'S19 batch and at-completion blend reversal', 'batch records created before and after a load deduct zero (the one before a load saves with a no-load warning, the one after without); keyed creation/reversal retries replay; the load alone deducts 3; old-path record deducts and its reversal restores 3',
    `batch_flags=${batchStockFlag}/${batchAfterFlag}; no_load_warning=${warnBefore}/${warnAfter}; before_create_replay=${batchRecordBeforeReplay===batchRecordBefore}; batch_stock=${beforeBlend}->${afterBatchLoad}->${afterBatchBlend}; load_revision=${batchLoad.current_revision_id}; second_reverse=${reverseNewKey.status}; batch_reverse_replays=${batchReplay===batchReverse}/${batchReverseAfterReplay===batchReverseAfter}; other_actor=${reverseOtherActor}; null_key=${reverseNullKey}; old=${beforeOldBlend}/${oldAfterDeduct}/${afterOldReverse}; old_create_replay=${oldRecordReplay===oldRecord}; old_reverse_replay=${oldReplay===oldReverse}`,
    batchStockFlag === 'false' && batchAfterFlag === 'false' && batchRecordBeforeReplay === batchRecordBefore
      && warnBefore === '1' && warnAfter === '0'
      && Number(afterBatchLoad) === Number(beforeBlend) - 3 && afterBatchBlend === afterBatchLoad
      && Number(oldAfterDeduct) === Number(beforeOldBlend) - 3 && Number(afterOldReverse) === Number(beforeOldBlend)
      && batchReplay === batchReverse && reverseNewKey.status === 'already_reversed'
      && reverseOtherActor.includes('IDEMPOTENCY_ACTOR_MISMATCH') && reverseNullKey.includes('IDEMPOTENCY_KEY_REQUIRED')
      && batchReverseAfterReplay === batchReverseAfter && oldRecordReplay === oldRecord && oldReplay === oldReverse);

  const deniedOldStockBefore = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const deniedOldRecordRaw = successful(attempt(USERS_EXTRA.deniedRep,
    `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket5}'::uuid,'${USERS_EXTRA.deniedRep}'::uuid,'field-r8-denied-old-ticket')) INTO r;`)} v:=r::text;`, { commit: true }),
  'jobs-denied rep at-completion blend ticket');
  const deniedOldRecordReplayRaw = successful(attempt(USERS_EXTRA.deniedRep,
    `${asUser(`SELECT to_jsonb(public.create_application_record_from_blend_ticket('${C.blendTicket5}'::uuid,'${USERS_EXTRA.deniedRep}'::uuid,'field-r8-denied-old-ticket')) INTO r;`)} v:=r::text;`),
  'jobs-denied rep at-completion blend ticket replay');
  const deniedOldRecordId = JSON.parse(deniedOldRecordRaw)[0];
  const deniedOldRecordFlag = scalar(`SELECT stock_deducted::text FROM public.application_records WHERE id='${deniedOldRecordId}';`);
  const deniedOldStockAfterCreate = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const deniedOldStockAfterReplay = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const deniedOldReverse = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.reverse_application_record('${deniedOldRecordId}'::uuid,'field-r8-denied-old-ticket-reverse') INTO r;`)} v:=r::text;`, { commit: true }),
  'reverse jobs-denied rep at-completion record'));
  const deniedOldStockAfterReverse = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  recordCase('R8-blend-at-completion-denied-page', 'jobs-denied sales rep retains at-completion blend-ticket access',
    'the legacy role rule allows record creation on at_completion despite jobs denial; stock is deducted then exactly restored by admin reversal',
    `record=${deniedOldRecordId}; stock_deducted=${deniedOldRecordFlag}; stock=${deniedOldStockBefore}->${deniedOldStockAfterCreate}->${deniedOldStockAfterReverse}; reverse=${deniedOldReverse.status}`,
    deniedOldRecordFlag === 'true' && Number(deniedOldStockAfterCreate) === Number(deniedOldStockBefore) - 3
      && deniedOldStockAfterReverse === deniedOldStockBefore && deniedOldReverse.status === 'reversed');
  recordCase('R9-blend-replay-access', 'batch replay rechecks jobs access while at-completion replay stays unchanged',
    'a sales rep creates a batch record, loses jobs access, and is refused on the same-key replay before receipt lookup; a jobs-denied sales rep still gets the same at-completion replay result with no second stock deduction',
    `batch_record=${batchReplayRecordId}; batch_retry=${batchReplayAfterAccessLoss}; batch_rows=${batchReplayRecordState}; at_completion_same_result=${deniedOldRecordReplayRaw===deniedOldRecordRaw}; at_completion_stock=${deniedOldStockBefore}->${deniedOldStockAfterCreate}->${deniedOldStockAfterReplay}->${deniedOldStockAfterReverse}`,
    batchReplayBeforeAccessLoss.includes(batchReplayRecordId) && batchReplayAfterAccessLoss.includes('INSUFFICIENT_ROLE')
      && batchReplayRecordState === '1:false' && deniedOldRecordReplayRaw === deniedOldRecordRaw
      && deniedOldRecordFlag === 'true' && deniedOldStockAfterReplay === deniedOldStockAfterCreate
      && Number(deniedOldStockAfterCreate) === Number(deniedOldStockBefore) - 3
      && deniedOldStockAfterReverse === deniedOldStockBefore && deniedOldReverse.status === 'reversed');

  // 9. Same-job completion refusal, cross-job completion, and receiving contention.
  // The completion and load requests deliberately submit product keys in opposite orders.
  psql(`DELETE FROM public.inventory WHERE product_id IN ('${C.liquid}','${C.liquid2}') AND location='${WAREHOUSE_NAME}';
    DELETE FROM public.inventory WHERE product_id IN ('${C.liquid}','${C.liquid2}') AND location='${MAIN}';
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${C.liquid}','${MAIN}',50,0,0);`);
  psql(`CREATE FUNCTION public._field_loads_proof_pause_r5_confirm() RETURNS trigger
      LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
      BEGIN
        IF current_setting('application_name') LIKE 'field-r5-pause-load-%' THEN PERFORM pg_sleep(4); END IF;
        RETURN NEW;
      END
      $proof$;
    CREATE TRIGGER zzz_field_loads_proof_pause_r5_confirm BEFORE INSERT ON public.field_loads
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_r5_confirm();
    CREATE FUNCTION public._field_loads_proof_pause_r5_add() RETURNS trigger
      LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
      BEGIN
        IF current_setting('application_name') LIKE 'field-r5-pause-add-%' THEN PERFORM pg_sleep(4); END IF;
        RETURN NEW;
      END
      $proof$;
    CREATE TRIGGER zzz_field_loads_proof_pause_r5_add BEFORE INSERT ON public.field_load_revisions
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_r5_add();`);
  const crossRaceWithLoadPaused = async (loadSql, completionSql, delayMs = 800) => {
    const loadPromise = startSql(loadSql);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const completionPromise = startSql(completionSql);
    return Promise.all([loadPromise, completionPromise]);
  };
  const sameJobLoadCall = callConfirm({ load: C.loadSameRace, jobs: [C.sameRaceJob], inputs: [
    cInput(C.liquid2, 3, {job_id:C.sameRaceJob,job_chemical_id:C.lineSameRace2}),
    cInput(C.liquid, 2, {job_id:C.sameRaceJob,job_chemical_id:C.lineSameRace1}),
  ], key: 'field-stock-same-job-race-9', vehicle: C.vehicle2, finished: 100 });
  const sameJobCompletionCall = `public.complete_job('${C.sameRaceJob}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-complete-same-job-race-9')`;
  const [sameJobLoadSession, sameJobCompletionSession] = await race(
    prepareConcurrentSql(USERS.applicator, `v := ${sameJobLoadCall};`, 'SAME-JOB-LOAD'),
    prepareConcurrentSql(USERS.admin, `v := ${sameJobCompletionCall};`, 'SAME-JOB-COMPLETE'));
  const sameJobStock = scalar(`SELECT string_agg(product_id::text || ':' || quantity_available::text, ',' ORDER BY product_id)
    FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const sameJobLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE (field_load_id='${C.loadSameRace}' OR job_id='${C.sameRaceJob}')
      AND transaction_type IN ('field_load','job_applied');`);
  const sameJobStatus = scalar(`SELECT status FROM public.jobs WHERE id='${C.sameRaceJob}';`);

  psql(`UPDATE public.jobs SET status='in_progress' WHERE id='${quoteSibling.job_id}';`);
  const bookingDrawsBeforeRace = scalar(`SELECT string_agg(job_id::text || ':' || product_id::text || ':' || quantity_drawn::text, ',' ORDER BY job_id,product_id)
    FROM public.job_product_draws WHERE job_id IN ('${quoteRaceBatch.job_id}','${quoteSibling.job_id}');`);
  const bookingHoldsBeforeRace = scalar(`SELECT string_agg(source_id::text || ':' || count::text, ',' ORDER BY source_id)
    FROM (SELECT source_id, count(*) FROM public.inventory_holds WHERE source_id IN ('${quoteRaceBatch.job_id}','${quoteSibling.job_id}')
      AND hold_type='job' AND is_active GROUP BY source_id) h;`);
  psql(`UPDATE public.inventory SET quantity_available=20 WHERE product_id='${C.liquid}' AND location='${MAIN}';
    DELETE FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${MAIN}';`);
  const crossBeforeKeys = scalar(`SELECT count(*) FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const bookingLoadLines = JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'job_id',job_id,
      'job_chemical_id',id,'amount',1,'unit',unit) ORDER BY sort_order)
    FROM public.job_chemicals WHERE job_id='${quoteRaceBatch.job_id}';`));
  const loadRaceCall = callConfirm({ load: C.loadBookingSibling, jobs: [quoteRaceBatch.job_id], inputs: bookingLoadLines.slice().reverse(),
    key: 'field-stock-race-9', vehicle: C.vehicle, finished: 100 });
  const completionCall = `public.complete_job('${quoteSibling.job_id}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-complete-race-9')`;
  const [loadRaceSession, completionRaceSession] = await crossRaceWithLoadPaused(
    prepareConcurrentSql(USERS.applicator, `SET LOCAL application_name='field-r5-pause-load-initial'; v := ${loadRaceCall};`, 'STOCK-LOAD'),
    prepareConcurrentSql(USERS.admin, `SET LOCAL application_name='field-r5-complete-initial'; v := ${completionCall};`, 'STOCK-COMPLETE'));
  const crossRaceNoMissing = scalar(`SELECT count(*) FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const crossRaceLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE transaction_type IN ('field_load','job_applied') AND ((field_load_id='${C.loadBookingSibling}') OR job_id='${quoteSibling.job_id}');`);
  const crossRaceStock = scalar(`SELECT string_agg(product_id::text || ':' || quantity_available::text, ',' ORDER BY product_id)
    FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const bookingCompletionReplay = successful(attempt(USERS.admin,
    `${asUser(`SELECT ${completionCall} INTO r;`)} v:=r::text;`), 'booking sibling completion replay');
  const bookingDrawsAfterRace = scalar(`SELECT string_agg(job_id::text || ':' || product_id::text || ':' || quantity_drawn::text, ',' ORDER BY job_id,product_id)
    FROM public.job_product_draws WHERE job_id IN ('${quoteRaceBatch.job_id}','${quoteSibling.job_id}');`);
  const bookingHoldsAfterRace = scalar(`SELECT string_agg(source_id::text || ':' || count::text, ',' ORDER BY source_id)
    FROM (SELECT source_id, count(*) FROM public.inventory_holds WHERE source_id IN ('${quoteRaceBatch.job_id}','${quoteSibling.job_id}')
      AND hold_type='job' AND is_active GROUP BY source_id) h;`);
  psql(`BEGIN;
      SET LOCAL session_replication_role=replica;
      UPDATE public.jobs SET status='in_progress', completed_at=NULL WHERE id='${quoteSibling.job_id}';
      COMMIT;
      SELECT public._sync_job_holds('${quoteSibling.job_id}'::uuid,'${USERS.admin}'::uuid);
      UPDATE public.inventory SET quantity_available=20 WHERE product_id='${C.liquid}' AND location='${MAIN}';
      DELETE FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${MAIN}';`);
  const r5AddExpectedRevision = scalar(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${C.loadBookingSibling}';`);
  const r5AddCall = callAdd(C.loadBookingSibling, r5AddExpectedRevision,
    [cInput(C.dryProduct, 1, { unit:'oz', job_id:quoteRaceBatch.job_id })], 'field-r5-forced-add-9');
  const r5AddCompletionCall = `public.complete_job('${quoteSibling.job_id}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-r5-add-complete-9')`;
  const [r5AddLoadSession, r5AddCompletionSession] = await crossRaceWithLoadPaused(
    prepareConcurrentSql(USERS.applicator, `SET LOCAL application_name='field-r5-pause-add-9'; v := ${r5AddCall};`, 'R5-ADD-LOAD'),
    prepareConcurrentSql(USERS.admin, `SET LOCAL application_name='field-r5-add-complete-9'; v := ${r5AddCompletionCall};`, 'R5-ADD-COMPLETE'));
  const r5AddLoadLedgerRows = scalar(`SELECT count(*) FROM public.inventory_transactions
    WHERE field_load_id='${C.loadBookingSibling}' AND transaction_type='field_load';`);
  let r5CrossRaceRepeatDeadlocks = 0;
  let r5CrossRaceRepeatFailures = 0;
  for (let i = 1; i <= 50; i += 1) {
    psql(`BEGIN;
        SET LOCAL session_replication_role=replica;
        UPDATE public.jobs SET status='in_progress', completed_at=NULL WHERE id='${quoteSibling.job_id}';
        COMMIT;
        SELECT public._sync_job_holds('${quoteSibling.job_id}'::uuid,'${USERS.admin}'::uuid);
        UPDATE public.inventory SET quantity_available=20 WHERE product_id='${C.liquid}' AND location='${MAIN}';
        DELETE FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${MAIN}';`);
    const r5LoadId = u((0x600 + i).toString(16));
    const r5LoadCall = callConfirm({ load:r5LoadId, jobs:[quoteRaceBatch.job_id], inputs:bookingLoadLines.slice().reverse(),
      key:`field-r5-repeat-load-${i}`, vehicle:C.vehicle, finished:100 });
    const r5CompletionCall = `public.complete_job('${quoteSibling.job_id}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-r5-repeat-complete-${i}')`;
    const [r5LoadSession, r5CompletionSession] = await crossRaceWithLoadPaused(
      prepareConcurrentSql(USERS.applicator, `SET LOCAL application_name='field-r5-pause-load-${i}'; v := ${r5LoadCall};`, `R5-LOAD-${i}`),
      prepareConcurrentSql(USERS.admin, `SET LOCAL application_name='field-r5-complete-${i}'; v := ${r5CompletionCall};`, `R5-COMPLETE-${i}`));
    const r5LoadResult = resultNotice(r5LoadSession);
    const r5CompletionResult = resultNotice(r5CompletionSession);
    if (/deadlock detected/i.test(`${r5LoadResult} ${r5CompletionResult}`)) r5CrossRaceRepeatDeadlocks += 1;
    if (r5LoadSession.code !== 0 || r5CompletionSession.code !== 0
        || !r5LoadResult.startsWith('ok|') || !r5CompletionResult.startsWith('ok|')) r5CrossRaceRepeatFailures += 1;
    say(`R5_CROSS_RACE_REPEAT ${i}/50 load=${r5LoadSession.code}/${r5LoadResult}; completion=${r5CompletionSession.code}/${r5CompletionResult}`);
  }
  psql(`DROP TRIGGER zzz_field_loads_proof_pause_r5_confirm ON public.field_loads;
    DROP FUNCTION public._field_loads_proof_pause_r5_confirm();
    DROP TRIGGER zzz_field_loads_proof_pause_r5_add ON public.field_load_revisions;
    DROP FUNCTION public._field_loads_proof_pause_r5_add();`);
  recordCase(9, 'S18 same-job and booking-sibling load/completion races', 'same batch job load succeeds while completion refuses; an at_completion sibling completes concurrently with its batch sibling load, using an existing and missing key in opposite order; stock rows, booking draws, hold release and completion replay are consistent',
    `same_sessions=${sameJobLoadSession.code}/${sameJobCompletionSession.code}; same_results=${resultNotice(sameJobLoadSession)} / ${resultNotice(sameJobCompletionSession)}; same_job=${sameJobStatus}; same_stock=${sameJobStock}; same_ledger=${sameJobLedger}; cross_before_keys=${crossBeforeKeys}; cross_sessions=${loadRaceSession.code}/${completionRaceSession.code}; cross_results=${resultNotice(loadRaceSession)} / ${resultNotice(completionRaceSession)}; cross_stock=${crossRaceStock}; stock_rows=${crossRaceNoMissing}; ledger_rows=${crossRaceLedger}; booking_draws=${bookingDrawsBeforeRace}->${bookingDrawsAfterRace}; booking_holds=${bookingHoldsBeforeRace}->${bookingHoldsAfterRace}; completion_replay=${bookingCompletionReplay===resultNotice(completionRaceSession).slice(3)}; forced_add=${r5AddLoadSession.code}/${r5AddCompletionSession.code}:${resultNotice(r5AddLoadSession)} / ${resultNotice(r5AddCompletionSession)}; add_load_ledger_rows=${r5AddLoadLedgerRows}; forced_repeats=50; repeat_deadlocks=${r5CrossRaceRepeatDeadlocks}; repeat_failures=${r5CrossRaceRepeatFailures}`,
    sameJobLoadSession.code === 0 && sameJobCompletionSession.code === 0
      && resultNotice(sameJobLoadSession).startsWith('ok|') && resultNotice(sameJobCompletionSession).includes('BATCH_JOB_COMPLETION_FORBIDDEN')
      && sameJobStatus === 'in_progress' && sameJobLedger === '2' && sameJobStock.includes(`${C.liquid}:48`) && sameJobStock.includes(`${C.liquid2}:-3`)
      && loadRaceSession.code === 0 && completionRaceSession.code === 0
      && resultNotice(loadRaceSession).startsWith('ok|') && resultNotice(completionRaceSession).startsWith('ok|')
      && crossBeforeKeys === '1' && crossRaceNoMissing === '2' && crossRaceLedger === '4'
      && crossRaceStock.includes(`${C.liquid}:14`) && crossRaceStock.includes(`${C.liquid2}:-6`)
      && bookingDrawsBeforeRace === bookingDrawsAfterRace
      && bookingHoldsBeforeRace !== bookingHoldsAfterRace && bookingHoldsAfterRace.split(',').length === 1
      && bookingCompletionReplay === resultNotice(completionRaceSession).slice(3)
      && r5AddLoadSession.code === 0 && r5AddCompletionSession.code === 0
      && resultNotice(r5AddLoadSession).startsWith('ok|') && resultNotice(r5AddCompletionSession).startsWith('ok|')
      && r5AddLoadLedgerRows === '3' && r5CrossRaceRepeatDeadlocks === 0 && r5CrossRaceRepeatFailures === 0);

  seedDeliveryRaceFixtures();
  psql(`CREATE FUNCTION public._field_loads_proof_pause_h2_stock_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
      BEGIN
        IF NEW.product_id='${C.liquid}'::uuid AND current_setting('application_name') LIKE 'field-h2-pause-%' THEN
          PERFORM pg_sleep(4);
        END IF;
        RETURN NEW;
      END
      $proof$;
    CREATE TRIGGER zzz_field_loads_proof_pause_h2_stock_insert BEFORE INSERT ON public.inventory
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_h2_stock_insert();`);
  async function orderedStockRace(firstSql, secondSql, delayMs = 800) {
    const firstPromise = startSql(firstSql);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const secondPromise = startSql(secondSql);
    return Promise.all([firstPromise, secondPromise]);
  }
  const stockPair = `SELECT string_agg(product_id::text || ':' || quantity_available::text, ',' ORDER BY product_id)
    FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`;
  const jobDeliveryCases = [];
  for (const [label, jobId, deliveryId, firstKind] of [
    ['job-first', C.completionRace, C.deliveryRace1, 'job'],
    ['delivery-first', C.deliveryRaceJob, C.deliveryRace2, 'delivery'],
  ]) {
    psql(`DELETE FROM public.inventory WHERE product_id IN ('${C.liquid}','${C.liquid2}') AND location='${MAIN}';
      INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
        VALUES ('${C.liquid2}','${MAIN}',50,0,0);`);
    const jobCall = `public.complete_job('${jobId}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-h2-job-${label}')`;
    const deliveryCall = `public.complete_delivery(p_delivery_id=>'${deliveryId}'::uuid,p_signed_by=>'No proof — recorded by office',
      p_performed_by=>'${USERS.admin}'::uuid,p_idempotency_key=>'field-h2-delivery-${label}',p_evidence=>'no_proof',p_evidence_ref=>'[UNDO] H2 proof fixture')`;
    const jobSql = prepareConcurrentSql(USERS.admin,
      `SET LOCAL application_name='${firstKind === 'job' ? 'field-h2-pause-job' : 'field-h2-job'}'; v := ${jobCall};`, `H2-JOB-${label}`);
    const deliverySql = prepareConcurrentSql(USERS.admin,
      `SET LOCAL application_name='${firstKind === 'delivery' ? 'field-h2-pause-delivery' : 'field-h2-delivery'}'; v := ${deliveryCall};`, `H2-DELIVERY-${label}`);
    const [jobResult, deliveryResult] = firstKind === 'job'
      ? await orderedStockRace(jobSql, deliverySql)
      : (await orderedStockRace(deliverySql, jobSql)).reverse();
    const observedStock = scalar(stockPair);
    const rowCount = scalar(`SELECT count(*) FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
    const ledgerCount = scalar(`SELECT count(*) FROM public.inventory_transactions
      WHERE (job_id='${jobId}' AND transaction_type='job_applied') OR (delivery_id='${deliveryId}' AND transaction_type='delivered');`);
    jobDeliveryCases.push({ label, jobResult, deliveryResult, observedStock, rowCount, ledgerCount });
  }
  psql(`DELETE FROM public.inventory WHERE product_id IN ('${C.liquid}','${C.liquid2}') AND location='${MAIN}';
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${C.liquid2}','${MAIN}',50,0,0);`);
  const fieldLoadCall = callConfirm({ load:C.loadMixerDup, jobs:[C.deliveryLoadJob], inputs:[
    cInput(C.liquid,2,{job_id:C.deliveryLoadJob,job_chemical_id:C.deliveryLoadLine1}),
    cInput(C.liquid2,3,{job_id:C.deliveryLoadJob,job_chemical_id:C.deliveryLoadLine2}),
  ],key:'field-h2-load-delivery',vehicle:C.vehicle2,finished:100 });
  const deliveryLoadCall = `public.complete_delivery(p_delivery_id=>'${C.deliveryLoad}'::uuid,p_signed_by=>'No proof — recorded by office',
    p_performed_by=>'${USERS.admin}'::uuid,p_idempotency_key=>'field-h2-delivery-load',p_evidence=>'no_proof',p_evidence_ref=>'[UNDO] H2 load fixture')`;
  const [deliveryLoadResult, fieldLoadResult] = await orderedStockRace(
    prepareConcurrentSql(USERS.admin, `SET LOCAL application_name='field-h2-pause-delivery-load'; v := ${deliveryLoadCall};`, 'H2-DELIVERY-LOAD'),
    prepareConcurrentSql(USERS.applicator, `SET LOCAL application_name='field-h2-field-load'; v := ${fieldLoadCall};`, 'H2-FIELD-LOAD'));
  const fieldLoadStock = scalar(stockPair);
  const fieldLoadLedgerCount = scalar(`SELECT count(*) FROM public.inventory_transactions
    WHERE (field_load_id='${C.loadMixerDup}' AND transaction_type='field_load') OR (delivery_id='${C.deliveryLoad}' AND transaction_type='delivered');`);
  const fieldLoadRowCount = scalar(`SELECT count(*) FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const h2LoadDeliveryCases = [{
    label: 'delivery-first', loadResult: fieldLoadResult, deliveryResult: deliveryLoadResult,
    observedStock: fieldLoadStock, rowCount: fieldLoadRowCount, ledgerCount: fieldLoadLedgerCount,
  }];
  psql(`DELETE FROM public.inventory WHERE product_id IN ('${C.liquid}','${C.liquid2}') AND location='${MAIN}';
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${C.liquid2}','${MAIN}',50,0,0);`);
  const reverseFieldLoadCall = callConfirm({ load:C.loadMixerDupReverse, jobs:[C.deliveryLoadReverseJob], inputs:[
    cInput(C.liquid,2,{job_id:C.deliveryLoadReverseJob,job_chemical_id:C.deliveryLoadReverseChem1}),
    cInput(C.liquid2,3,{job_id:C.deliveryLoadReverseJob,job_chemical_id:C.deliveryLoadReverseChem2}),
  ],key:'field-h2-load-delivery-reverse',vehicle:C.vehicle2,finished:100 });
  const reverseDeliveryCall = `public.complete_delivery(p_delivery_id=>'${C.deliveryLoadReverse}'::uuid,p_signed_by=>'No proof — recorded by office',
    p_performed_by=>'${USERS.admin}'::uuid,p_idempotency_key=>'field-h2-delivery-load-reverse',p_evidence=>'no_proof',p_evidence_ref=>'[UNDO] H2 reverse load fixture')`;
  const [reverseFieldLoadResult, reverseDeliveryResult] = await orderedStockRace(
    prepareConcurrentSql(USERS.applicator, `SET LOCAL application_name='field-h2-pause-load-reverse'; v := ${reverseFieldLoadCall};`, 'H2-LOAD-DELIVERY-REVERSE'),
    prepareConcurrentSql(USERS.admin, `SET LOCAL application_name='field-h2-delivery-reverse'; v := ${reverseDeliveryCall};`, 'H2-DELIVERY-LOAD-REVERSE'));
  const reverseFieldLoadStock = scalar(stockPair);
  const reverseFieldLoadRowCount = scalar(`SELECT count(*) FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const reverseFieldLoadLedgerCount = scalar(`SELECT count(*) FROM public.inventory_transactions
    WHERE (field_load_id='${C.loadMixerDupReverse}' AND transaction_type='field_load')
       OR (delivery_id='${C.deliveryLoadReverse}' AND transaction_type='delivered');`);
  h2LoadDeliveryCases.push({
    label: 'load-first', loadResult: reverseFieldLoadResult, deliveryResult: reverseDeliveryResult,
    observedStock: reverseFieldLoadStock, rowCount: reverseFieldLoadRowCount, ledgerCount: reverseFieldLoadLedgerCount,
  });
  psql(`DROP TRIGGER zzz_field_loads_proof_pause_h2_stock_insert ON public.inventory;
    DROP FUNCTION public._field_loads_proof_pause_h2_stock_insert();`);
  const h2JobDeliveryPass = jobDeliveryCases.every((x) => x.jobResult.code === 0 && x.deliveryResult.code === 0
    && resultNotice(x.jobResult).startsWith('ok|') && resultNotice(x.deliveryResult).startsWith('ok|')
    && x.observedStock.includes(`${C.liquid}:-6`) && x.observedStock.includes(`${C.liquid2}:43`)
    && x.rowCount === '2' && x.ledgerCount === '4');
  recordCase('H2-delivery-lock-order', 'job and delivery completion serialize missing A before present B in both start orders',
    'both sessions commit in job-first and delivery-first order with product A created at -6, product B at 43, and four ledger rows per pair',
    `pairs=${jobDeliveryCases.map((x)=>`${x.label}:${x.jobResult.code}/${x.deliveryResult.code}:${resultNotice(x.jobResult)} / ${resultNotice(x.deliveryResult)}:stock=${x.observedStock}:rows=${x.rowCount}:ledger=${x.ledgerCount}`).join(' || ')}`,
    h2JobDeliveryPass);
  const h2LoadDeliveryPass = h2LoadDeliveryCases.every((x) => x.loadResult.code === 0 && x.deliveryResult.code === 0
    && resultNotice(x.loadResult).startsWith('ok|') && resultNotice(x.deliveryResult).startsWith('ok|')
    && x.observedStock.includes(`${C.liquid}:-6`) && x.observedStock.includes(`${C.liquid2}:43`)
    && x.rowCount === '2' && x.ledgerCount === '4');
  recordCase('H2-load-delivery-lock-order', 'field-load confirmation and delivery completion serialize shared stock keys in both start orders',
    'both sessions commit in delivery-first and load-first order with product A at -6, product B at 43 and four ledger rows per pair',
    `pairs=${h2LoadDeliveryCases.map((x)=>`${x.label}:${x.loadResult.code}/${x.deliveryResult.code}:${resultNotice(x.loadResult)} / ${resultNotice(x.deliveryResult)}:stock=${x.observedStock}:rows=${x.rowCount}:ledger=${x.ledgerCount}`).join(' || ')}`,
    h2LoadDeliveryPass);

  psql(`UPDATE public.inventory SET quantity_available=50 WHERE product_id='${C.liquid}' AND location='${MAIN}';
    DELETE FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${MAIN}';`);
  const receiveRaceInputs = [
    cInput(C.liquid2, 3, {job_id:C.receivingRaceJob,job_chemical_id:C.lineReceiveRace2}),
    cInput(C.liquid, 2, {job_id:C.receivingRaceJob,job_chemical_id:C.lineReceiveRace1}),
  ];
  const receiveRaceLoadCall = callConfirm({ load:C.loadReceiveRace, jobs:[C.receivingRaceJob], inputs:receiveRaceInputs,
    key:'field-stock-receive-race-9', vehicle:C.vehicle2, finished:100 });
  const receiveItems = q(JSON.stringify([
    {po_item_id:C.poRaceItem1,quantity:10,condition:'good'},
    {po_item_id:C.poRaceItem2,quantity:10,condition:'good'},
  ]));
  const receiveRaceCall = `public.receive_po_items(${receiveItems}::jsonb,'${USERS.admin}'::uuid,'field-receive-race-9',false)`;
  const [receiveLoadSession, receiveSession] = await race(
    prepareConcurrentSql(USERS.applicator, `v := ${receiveRaceLoadCall};`, 'RECEIVE-LOAD'),
    prepareConcurrentSql(USERS.admin, `v := ${receiveRaceCall};`, 'PO-RECEIVE'));
  const receiveRaceStock = scalar(`SELECT string_agg(product_id::text || ':' || quantity_available::text, ',' ORDER BY product_id)
    FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const receiveRaceRows = scalar(`SELECT count(*) FROM public.inventory WHERE location='${MAIN}' AND product_id IN ('${C.liquid}','${C.liquid2}');`);
  const receivedQuantities = scalar(`SELECT string_agg(product_id::text || ':' || quantity_received::text, ',' ORDER BY product_id)
    FROM public.purchase_order_items WHERE id IN ('${C.poRaceItem1}','${C.poRaceItem2}');`);
  const receiveLoadLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${C.loadReceiveRace}' AND transaction_type='field_load';`);
  recordCase('R-lock-receiving', 'load confirmation and receiving share stock keys without deadlock', 'a load and receipt lock an existing and missing stock key in opposite product order; both commit, receiving adds 10 each and load deducts 2/3',
    `sessions=${receiveLoadSession.code}/${receiveSession.code}; results=${resultNotice(receiveLoadSession)} / ${resultNotice(receiveSession)}; stock=${receiveRaceStock}; stock_rows=${receiveRaceRows}; po_received=${receivedQuantities}; load_ledger=${receiveLoadLedger}`,
    receiveLoadSession.code === 0 && receiveSession.code === 0 && resultNotice(receiveLoadSession).startsWith('ok|')
      && resultNotice(receiveSession).startsWith('ok|') && receiveRaceRows === '2' && receiveLoadLedger === '2'
      && receiveRaceStock.includes(`${C.liquid}:58`) && receiveRaceStock.includes(`${C.liquid2}:7`)
      && receivedQuantities.includes(`${C.liquid}:10`) && receivedQuantities.includes(`${C.liquid2}:10`));

  psql(`CREATE FUNCTION public._field_loads_proof_pause_r8_receive() RETURNS trigger
    LANGUAGE plpgsql SET search_path=public,pg_temp AS $function$
    BEGIN
      IF NEW.id='${C.poRaceItem2}' AND current_setting('application_name',true) LIKE 'field-r8-receive-%' THEN
        PERFORM pg_sleep(5); -- 2s let docker-exec startup on a busy host miss the overlap (2026-11-29)
      END IF;
      RETURN NEW;
    END $function$;
    CREATE TRIGGER zzz_field_loads_proof_pause_r8_receive BEFORE UPDATE ON public.purchase_order_items
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_r8_receive();`);
  let r8ReceiveLoadDeadlocks = 0;
  let r8ReceiveLoadFailures = 0;
  let r8ReceiveLoadObservedOverlaps = 0;
  for (let i = 1; i <= 50; i += 1) {
    const receiveApp = `field-r8-receive-${i}`;
    const receivePayload = q(JSON.stringify([
      {po_item_id:C.poRaceItem2,quantity:1,condition:'good'},
      {po_item_id:C.poRaceItem1,quantity:1,condition:'good'},
    ]));
    const receiveCall = `public.receive_po_items(${receivePayload}::jsonb,'${USERS.admin}'::uuid,'field-r8-receive-${i}',false)`;
    const receiveSessionPromise = startSql(prepareConcurrentSql(USERS.admin,
      `v := ${receiveCall};`, `R8-RECEIVE-${i}`, 'authenticated', receiveApp, 0));
    const receiveIsPaused = await waitForDatabaseSleep(receiveApp, 8000);
    const currentReceiveRevision = scalar(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${C.loadReceiveRace}';`);
    const correctionInputs = i % 2 === 0
      ? [cInput(C.liquid,2,{job_id:C.receivingRaceJob,job_chemical_id:C.lineReceiveRace1}),
         cInput(C.liquid2,3,{job_id:C.receivingRaceJob,job_chemical_id:C.lineReceiveRace2})]
      : [cInput(C.liquid2,2,{job_id:C.receivingRaceJob,job_chemical_id:C.lineReceiveRace2}),
         cInput(C.liquid,3,{job_id:C.receivingRaceJob,job_chemical_id:C.lineReceiveRace1})];
    const correctionCall = callCorrect(C.loadReceiveRace, currentReceiveRevision,
      correctionInputs, `field-r8-correct-${i}`, `Round 8 receive race ${i}`);
    const correctionSessionPromise = startSql(prepareConcurrentSql(USERS.admin,
      `v := ${correctionCall};`, `R8-CORRECT-${i}`, 'authenticated', `field-r8-correct-${i}`, 0));
    const correctionWaitedForReceive = receiveIsPaused
      && await waitForDatabaseAdvisoryLock(`field-r8-correct-${i}`);
    if (correctionWaitedForReceive) r8ReceiveLoadObservedOverlaps += 1;
    const [receiveResult, correctionResult] = await Promise.all([receiveSessionPromise, correctionSessionPromise]);
    const receiveText = resultNotice(receiveResult);
    const correctionText = resultNotice(correctionResult);
    if (/deadlock detected/i.test(`${receiveText} ${correctionText}`)) r8ReceiveLoadDeadlocks += 1;
    if (receiveResult.code !== 0 || correctionResult.code !== 0
        || !receiveText.startsWith('ok|') || !correctionText.startsWith('ok|')) r8ReceiveLoadFailures += 1;
    say(`R8_RECEIVE_LOAD_REPEAT ${i}/50 receive=${receiveResult.code}/${receiveText.startsWith('ok|') ? 'ok' : receiveText}; correction=${correctionResult.code}/${correctionText.startsWith('ok|') ? 'ok' : correctionText}; overlap=${r8ReceiveLoadObservedOverlaps}`);
  }
  psql(`DROP TRIGGER zzz_field_loads_proof_pause_r8_receive ON public.purchase_order_items;
    DROP FUNCTION public._field_loads_proof_pause_r8_receive();`);
  const r8ReceiveCounts = scalar(`SELECT string_agg(product_id::text || ':' || quantity_received::text, ',' ORDER BY product_id)
    FROM public.purchase_order_items WHERE id IN ('${C.poRaceItem1}','${C.poRaceItem2}');`);
  recordCase('R8-receive-load-race-50', '50 receiving and load-correction cross races serialize on the PO stock lock',
    'all 50 overlaps wait on the shared PO advisory lock; both operations commit with zero deadlocks or failures',
    `overlaps=${r8ReceiveLoadObservedOverlaps}/50; deadlocks=${r8ReceiveLoadDeadlocks}; failures=${r8ReceiveLoadFailures}; po_received=${r8ReceiveCounts}`,
    r8ReceiveLoadObservedOverlaps === 50 && r8ReceiveLoadDeadlocks === 0 && r8ReceiveLoadFailures === 0
      && r8ReceiveCounts.includes(`${C.liquid}:60`) && r8ReceiveCounts.includes(`${C.liquid2}:60`));

  // Taha review (a46ae0e) MED: a booking completion pauses after its hold-sync trigger has locked stock
  // rows (trigger names sort trg_release… < trg_s… < trg_zz…), then PO receiving starts. complete_job must
  // already hold the PO/stock lock, so receiving waits on that advisory lock instead of deadlocking.
  const tahaProduct = scalar(`SELECT jc.product_id::text FROM public.job_chemicals jc
    WHERE jc.job_id='${quoteSibling.job_id}' AND jc.quantity > 0 AND jc.customer_supplied IS NOT TRUE ORDER BY jc.product_id LIMIT 1;`);
  const tahaPoItem = u('7f9');
  psql(`INSERT INTO public.purchase_order_items(id,purchase_order_id,product_id,quantity_ordered,quantity_received,unit_cost,unit_size)
      VALUES ('${tahaPoItem}','${C.poRace}','${tahaProduct}',1000,0,1,'gal');
    CREATE FUNCTION public._field_loads_proof_pause_taha_complete() RETURNS trigger
      LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
      BEGIN
        IF current_setting('application_name',true) LIKE 'field-taha-complete-%' THEN PERFORM pg_sleep(4); END IF;
        RETURN NULL;
      END
      $proof$;
    CREATE TRIGGER trg_s_field_loads_proof_pause_taha AFTER UPDATE OF status ON public.jobs
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_taha_complete();`);
  let tahaDeadlocks = 0; let tahaFailures = 0; let tahaOverlaps = 0;
  for (let i = 1; i <= 10; i += 1) {
    psql(`BEGIN;
        SET LOCAL session_replication_role=replica;
        UPDATE public.jobs SET status='in_progress', completed_at=NULL WHERE id='${quoteSibling.job_id}';
        COMMIT;
        SELECT public._sync_job_holds('${quoteSibling.job_id}'::uuid,'${USERS.admin}'::uuid);
        INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
          VALUES ('${tahaProduct}','${MAIN}',50,0,0) ON CONFLICT (product_id,location) DO UPDATE SET quantity_available=50;`);
    const completeApp = `field-taha-complete-${i}`;
    const completionPromise = startSql(prepareConcurrentSql(USERS.admin,
      `v := public.complete_job('${quoteSibling.job_id}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-taha-complete-${i}');`,
      `TAHA-COMPLETE-${i}`, 'authenticated', completeApp, 0));
    const completionPaused = await waitForDatabaseSleep(completeApp, 8000);
    const receivePayload = q(JSON.stringify([{po_item_id:tahaPoItem,quantity:1,condition:'good'}]));
    const receivePromise = startSql(prepareConcurrentSql(USERS.admin,
      `v := public.receive_po_items(${receivePayload}::jsonb,'${USERS.admin}'::uuid,'field-taha-receive-${i}',false);`,
      `TAHA-RECEIVE-${i}`, 'authenticated', `field-taha-receive-${i}`, 0));
    if (completionPaused && await waitForDatabaseAdvisoryLock(`field-taha-receive-${i}`)) tahaOverlaps += 1;
    const [completion, receipt] = await Promise.all([completionPromise, receivePromise]);
    const completionText = resultNotice(completion); const receiptText = resultNotice(receipt);
    if (/deadlock detected/i.test(`${completionText} ${receiptText}`)) tahaDeadlocks += 1;
    if (completion.code !== 0 || receipt.code !== 0 || !completionText.startsWith('ok|') || !receiptText.startsWith('ok|')) tahaFailures += 1;
    say(`TAHA_RECEIVE_COMPLETE ${i}/10 completion=${completionText.slice(0,80)}; receipt=${receiptText.slice(0,80)}; overlaps=${tahaOverlaps}`);
  }
  psql(`DROP TRIGGER trg_s_field_loads_proof_pause_taha ON public.jobs;
    DROP FUNCTION public._field_loads_proof_pause_taha_complete();`);
  const tahaReceived = scalar(`SELECT quantity_received::text FROM public.purchase_order_items WHERE id='${tahaPoItem}';`);
  recordCase('T1-receive-vs-booking-completion', 'PO receiving against a paused booking completion waits instead of deadlocking',
    'in 10 forced overlaps the completion holds stock rows and the PO lock while paused; receiving waits on the advisory lock; both commit with zero deadlocks',
    `product=${tahaProduct}; overlaps=${tahaOverlaps}/10; deadlocks=${tahaDeadlocks}; failures=${tahaFailures}; po_received=${tahaReceived}`,
    tahaOverlaps === 10 && tahaDeadlocks === 0 && tahaFailures === 0 && tahaReceived === '10');

  // 10. Each load input uses its chosen warehouse, and a correction credits that same location.
  const whFirst = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${WAREHOUSE_NAME}';`);
  const mainBeforeWh = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const whLoad = JSON.parse(successful(attempt(USERS.applicator, `${asUser(`SELECT ${callConfirm({ load: C.loadWarehouse, jobs: [C.warehouseJob], inputs: [cInput(C.liquid, 5, {job_id:C.warehouseJob,job_chemical_id:C.lineWarehouse,warehouse_id:C.warehouseId})], key:'field-warehouse-10', vehicle:C.vehicle, finished:100 })} INTO r;`)} v:=r::text;`, { commit: true }), 'warehouse confirm'));
  const whStockAfter = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${WAREHOUSE_NAME}';`);
  const mainAfterWh = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  // R15 (Luna r10, refuted): a load that draws stock writes a movement, and the deployed stock-unit guard
  // (20270201130000) then refuses any unit change, so a correction always compares like units.
  const unitProduct = u('749'); const unitLoad = u('7ef');
  psql(`INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, is_active)
      VALUES ('${unitProduct}', '[UNDO] Unit Change Proof', 'liquid', 'Gal', 'Gal', 'Gal', true);
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${unitProduct}', '${WAREHOUSE_NAME}', 5, 0, 0);`);
  const unitInput = cInput(unitProduct, 5, { job_id: C.warehouseJob, warehouse_id: C.warehouseId, rate_per_acre: 1 });
  successful(attempt(USERS.admin, `${asUser(`SELECT ${callConfirm({ load: unitLoad, jobs: [C.warehouseJob], inputs: [unitInput], key: 'field-unit-change-confirm-r15', finished: 100 })} INTO r;`)} v:=r::text;`, { commit: true }), 'unit-change confirm');
  const unitStockLoaded = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${unitProduct}' AND location='${WAREHOUSE_NAME}';`);
  const unitChange = refused(attempt(USERS.admin, `${refuseAsOwner(`UPDATE public.products SET inventory_unit='Qt', unit_size='Qt' WHERE id='${unitProduct}'`)} v:=t;`),
    'stock-unit change after a field load', 'PRODUCT_UNIT_HAS_HISTORY');
  recordCase('R15-unit-change', 'a field load locks the product stock unit',
    'confirm 5 Gal at zero-after stock, then a unit change to Qt is refused by the deployed history guard',
    `after_load=${unitStockLoaded}; unit_change=${unitChange.slice(0, 120)}`,
    Number(unitStockLoaded) === 0 && unitChange.includes('PRODUCT_UNIT_HAS_HISTORY'));
  const whCorrect = JSON.parse(successful(attempt(USERS.admin, `${asUser(`SELECT ${callCorrect(C.loadWarehouse, whLoad.current_revision_id, [cInput(C.liquid, 0, {job_id:C.warehouseJob,job_chemical_id:C.lineWarehouse,warehouse_id:C.warehouseId})], 'field-warehouse-correct-10')} INTO r;`)} v:=r::text;`, { commit: true }), 'warehouse correction'));
  const whStockRestored = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${WAREHOUSE_NAME}';`);
  recordCase(10, 'two warehouses and correction location', 'selected warehouse loses 5 and correction credits the same warehouse; Main Warehouse unchanged',
    `before=${whFirst}; after_load=${whStockAfter}; main=${mainAfterWh}; restored=${whStockRestored}; correction=${whCorrect.current_revision_id}`,
    Number(whStockAfter) === Number(whFirst) - 5 && Number(whStockRestored) === Number(whFirst) && mainAfterWh === mainBeforeWh);

  // 11. Office S35 dry product with none; a wet load cannot claim none.
  const dryResult = successful(attempt(USERS.rep, `${asUser(`SELECT ${callConfirm({ load:C.loadDry,jobs:[C.dryJob],inputs:[{...cInput(C.dryProduct,1,{job_id:C.dryJob,job_chemical_id:C.lineDry}),unit:'oz'}],key:'field-dry-11',vehicle:C.vehicle,finished:10,water:0,leftover:0,disposition:'none',actorName:'[UNDO] Shared Mixer' })} INTO r;`)} v:=r::text;`, { commit: true }), 'sales rep dry load');
  const duplicateMixer = scalar(`SELECT mixed_by_name || ':' || COALESCE(mixed_by_profile_id::text,'NULL') FROM public.field_loads WHERE id='${C.loadDry}';`);
  const wetNone = refused(attempt(USERS.rep, `${refuse(`PERFORM ${callConfirm({ load:u('213'),jobs:[C.dryJob],inputs:[{...cInput(C.dryProduct,1,{job_id:C.dryJob,job_chemical_id:C.lineDry}),unit:'oz'}],key:'field-wet-none-11',vehicle:C.vehicle,finished:10,water:1,leftover:0,disposition:'none',actorName:'[UNDO] Applicator' })}`)} v:=t;`), 'none with water', 'LEFTOVER_NONE_REQUIRES_DRY_LOAD');
  recordCase(11, 'S35 office dry-product load and duplicate mixer name', 'sales rep records a dry load with leftover none; duplicate crew names remain unlinked; none is refused with water',
    `sales_rep=${dryResult.slice(0,80)}; mixer=${duplicateMixer}; wet_none=${wetNone.slice(0,80)}`,
    dryResult.includes(C.loadDry) && duplicateMixer === '[UNDO] Shared Mixer:NULL'
      && wetNone.includes('LEFTOVER_NONE_REQUIRES_DRY_LOAD'));

  // 12. Oversized leftover is kept and flagged; no conversion creates no inventory key or movement.
  const missingBefore = scalar(`SELECT count(*) FROM public.inventory WHERE product_id='${C.missing}' AND location='${MAIN}';`);
  const missing = JSON.parse(successful(attempt(USERS.applicator, `${asUser(`SELECT ${callConfirm({ load:C.loadMissing,jobs:[C.noConversion],inputs:[{product_id:C.missing,amount:2,unit:'cup',job_id:C.noConversion,job_chemical_id:C.lineNoConversion}],key:'field-missing-unit-12',vehicle:C.vehicle,finished:10,leftover:30,disposition:'to_tote' })} INTO r;`)} v:=r::text;`, { commit: true }), 'missing conversion'));
  const missingAfter = scalar(`SELECT count(*) FROM public.inventory WHERE product_id='${C.missing}' AND location='${MAIN}';`);
  const missingLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${C.loadMissing}' AND transaction_type='field_load';`);
  const missingFlags = scalar(`SELECT (conversion_missing AND review_flags @> ARRAY['UNIT_CONVERSION_MISSING'])::text FROM public.field_load_inputs WHERE revision_id='${missing.current_revision_id}';`);
  const excessive = scalar(`SELECT requires_review::text || ':' || (review_flags @> ARRAY['LEFTOVER_EXCEEDS_TANK'])::text FROM public.field_loads WHERE id='${C.loadMissing}';`);
  recordCase(12, 'oversized leftover and missing unit conversion', 'leftover over tank flags office; missing conversion saves input and creates no stock row or ledger',
    `leftover=${missing.leftover_gallons}; review=${excessive}; conversion=${missingFlags}; inventory=${missingBefore}/${missingAfter}; ledger=${missingLedger}`,
    missing.leftover_gallons === 30 && excessive === 'true:true' && missingFlags === 'true' && missingBefore === '0' && missingAfter === '0' && missingLedger === '0');

  const missingLeftoverState = () => scalar(`SELECT leftover_gallons::text || ':' || leftover_recorded_revision_id::text || ':' || current_revision_id::text || ':' ||
      (SELECT count(*) FROM public.field_load_revisions WHERE load_id='${C.loadMissing}')::text || ':' ||
      (SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${C.loadMissing}')::text
    FROM public.field_loads WHERE id='${C.loadMissing}';`);
  const missingStateBeforeSecondLeftover = missingLeftoverState();
  const secondConfirmedLeftover = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM ${callLeftover(C.loadMissing, missing.current_revision_id, 5, 'to_tote', 'field-r13-confirm-leftover-second')}`)} v:=t;`),
    'second leftover request on the confirm revision', 'This load has changed since you opened it');
  const missingStateAfterSecondLeftover = missingLeftoverState();
  recordCase('R13-confirm-leftover-revision', 'confirm records its initial leftover revision',
    'confirm with an initial leftover marks its own revision; a second leftover request for that revision is stale and leaves gallons, revision, and stock ledger unchanged',
    `before=${missingStateBeforeSecondLeftover}; retry=${secondConfirmedLeftover}; after=${missingStateAfterSecondLeftover}`,
    secondConfirmedLeftover.includes('This load has changed since you opened it')
      && missingStateBeforeSecondLeftover === `${missing.leftover_gallons}:${missing.current_revision_id}:${missing.current_revision_id}:1:0`
      && missingStateAfterSecondLeftover === missingStateBeforeSecondLeftover);

  // Luna r2: a NULL disposition is refused; a fluid unit on a dry product has no stock conversion.
  const nullDisposition = refused(attempt(USERS.applicator,
    `${refuse(`PERFORM public.record_field_load_leftover('${C.loadMissing}'::uuid,'${missing.current_revision_id}'::uuid,5,NULL,'field-null-disposition-12b')`)} v:=t;`),
    'null leftover disposition', 'FIELD_LOAD_LEFTOVER_INVALID');
  const dryUnits = scalar(`SELECT concat_ws(':', public._field_load_convert_to_stock(16,'fl oz','oz','dry'),
    public._field_load_convert_to_stock(16,'floz','oz','dry'), public._field_load_convert_to_stock(16,'oz','oz','dry'),
    public._field_load_convert_to_stock(16,'fl oz','oz','liquid'));`);
  const dryFluidLoad = u('2f1');
  const dryFluid = JSON.parse(successful(attempt(USERS.rep, `${asUser(`SELECT ${callConfirm({ load:dryFluidLoad,jobs:[C.dryJob],inputs:[{...cInput(C.dryProduct,16,{job_id:C.dryJob,job_chemical_id:C.lineDry}),unit:'fl oz'}],key:'field-dry-fluid-12b',vehicle:C.vehicle,finished:10,water:0,leftover:0,disposition:'none',actorName:'[UNDO] Shared Mixer' })} INTO r;`)} v:=r::text;`, { commit: true }), 'dry product entered in fl oz'));
  const dryFluidFlag = scalar(`SELECT (conversion_missing AND stock_amount IS NULL)::text FROM public.field_load_inputs WHERE revision_id='${dryFluid.current_revision_id}';`);
  const dryFluidLedger = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${dryFluidLoad}';`);
  recordCase('12b', 'null leftover disposition and fluid unit on a dry product', 'null disposition refused; fl oz on dry converts to nothing (flag, no stock row) through a real confirm; dry oz and liquid fl oz still convert',
    `null=${nullDisposition}; units=${dryUnits}; confirm_flag=${dryFluidFlag}; ledger=${dryFluidLedger}`,
    nullDisposition.includes('FIELD_LOAD_LEFTOVER_INVALID') && dryUnits === '16:16' && dryFluidFlag === 'true' && dryFluidLedger === '0');

  // Role/RLS readers, source-safe projections, and cancellation/deletion guard.
  const tableCountsSql = `jsonb_build_object(
      'field_loads',(SELECT count(*) FROM public.field_loads),
      'field_load_jobs',(SELECT count(*) FROM public.field_load_jobs),
      'field_load_revisions',(SELECT count(*) FROM public.field_load_revisions),
      'field_load_inputs',(SELECT count(*) FROM public.field_load_inputs))`;
  const officeCounts = JSON.parse(successful(attempt(USERS.admin, `${asUser(`SELECT ${tableCountsSql} INTO r;`)} v:=r::text;`), 'office row read'));
  const applicatorCounts = JSON.parse(successful(attempt(USERS.applicator, `${asUser(`SELECT ${tableCountsSql} INTO r;`)} v:=r::text;`), 'crew table RLS'));
  const noDirectTableWrites = scalar(`SELECT bool_and(NOT has_table_privilege('authenticated', format('public.%I', t), 'INSERT')
      AND NOT has_table_privilege('authenticated', format('public.%I', t), 'UPDATE')
      AND NOT has_table_privilege('authenticated', format('public.%I', t), 'DELETE'))::text
    FROM unnest(ARRAY['field_loads','field_load_jobs','field_load_revisions','field_load_inputs']) t;`);
  const safeRead = successful(attempt(USERS.applicator, `${asUser(`SELECT public.get_field_load('${C.load1}'::uuid) INTO r; IF r::text ~* '"(price|cost|memo|commission|split)' THEN RAISE EXCEPTION 'UNSAFE_LOAD_PROJECTION'; END IF; v:=r::text;`)} v:=COALESCE(v,'reader did not return a result');`), 'safe reader');
  const mixable = JSON.parse(successful(attempt(USERS.rep,
    `${asUser(`SELECT jsonb_build_object('planned_acres',planned_acres,'acres_sprayed_to_date',acres_sprayed_to_date,'acres_left',acres_left,'latest_mix',latest_mix,'rig_last_load',rig_last_load,'carried_leftover_gallons',carried_leftover_gallons) INTO r FROM public.get_mixable_jobs() WHERE job_id='${C.j1}';`)} v:=r::text;`,
    ), 'office picker'));
  const scoped = refused(attempt(USERS_EXTRA.applicator2, `${refuse(`PERFORM public.get_job_field_loads('${C.j1}'::uuid)`)} v:=t;`), 'unassigned applicator job history', 'INSUFFICIENT_ROLE');
  for (const [role, uid] of [['inactive_applicator', USERS_EXTRA.inactive], ['driver', USERS.driver], ['entity_recipient', USERS_EXTRA.entity], ['jobs_denied_rep', USERS_EXTRA.deniedRep]]) {
    const denied = refused(attempt(uid, `${refuse(`PERFORM public.get_mixable_jobs()`)} v:=t;`), `${role} picker`, 'INSUFFICIENT_ROLE');
    say(`ROLE_DENY ${role}: ${denied.slice(0, 90)}`);
  }
  const deniedRepLoadCalls = [
    ['confirm', `public.confirm_field_load('${u('294')}'::uuid,'${C.vehicle}'::uuid,'[UNDO] Applicator',1,0,0,'ran_dry',ARRAY['${C.j1}'::uuid],'[]'::jsonb,'denied-rep-confirm')`],
    ['add', `public.add_to_field_load('${C.load1}'::uuid,'${firstRevision}'::uuid,'[]'::jsonb,'denied-rep-add')`],
    ['correct', `public.correct_field_load('${C.load1}'::uuid,'${firstRevision}'::uuid,'denied','[]'::jsonb,'denied-rep-correct')`],
    ['leftover', `public.record_field_load_leftover('${C.load1}'::uuid,'${firstRevision}'::uuid,0,'ran_dry','denied-rep-leftover')`],
    ['load_read', `public.get_field_load('${C.load1}'::uuid)`],
    ['job_read', `public.get_job_field_loads('${C.j1}'::uuid)`],
  ].map(([name, call]) => refused(attempt(USERS_EXTRA.deniedRep,
    `${refuse(`PERFORM ${call}`)} v:=t;`), `jobs-denied rep ${name}`, 'INSUFFICIENT_ROLE'));
  const anon = attemptAnon('SELECT public.get_mixable_jobs()');
  assert.notEqual(anon.status, 0, 'anon unexpectedly ran the load picker');
  const directWrite = refused(attempt(USERS.admin, `${refuse(`INSERT INTO public.field_loads(id,vehicle_id,mixed_by_name,confirmed_by,finished_gallons,water_gallons,confirmation_fingerprint) VALUES ('${u('299')}'::uuid,'${C.vehicle}'::uuid,'x','${USERS.admin}'::uuid,0,0,'x')`)} v:=t;`), 'direct load insert', 'permission denied');
  const officeAllRows = Object.values(officeCounts).every((n) => Number(n) > 0);
  const applicatorAllHidden = Object.values(applicatorCounts).every((n) => Number(n) === 0);
  const mixableHasLoadInputs = Number(mixable.planned_acres) === 100 && Number(mixable.acres_sprayed_to_date) === 0
    && Number(mixable.acres_left) === 100 && Array.isArray(mixable.latest_mix) && mixable.latest_mix.length > 0
    && mixable.rig_last_load?.load_id && Object.hasOwn(mixable, 'carried_leftover_gallons');
  recordCase('roles', 'office/crew reads and real role refusals', 'office SELECT sees every load table; applicator direct SELECT is empty for every load table; no table writes; safe reader/picker fields work; inactive/driver/entity/anon and out-of-scope phone reads are denied',
    `office_tables=${JSON.stringify(officeCounts)}; applicator_tables=${JSON.stringify(applicatorCounts)}; write_privileges=${noDirectTableWrites}; safe_reader=${safeRead.includes(C.load1)}; picker=${JSON.stringify(mixable)}; scoped_refused=${scoped.slice(0,70)}; denied_rep_calls=${deniedRepLoadCalls.length}; anon_status=${anon.status}; direct_write=${directWrite.slice(0,70)}`,
    officeAllRows && applicatorAllHidden && noDirectTableWrites === 'true' && safeRead.includes(C.load1)
      && mixableHasLoadInputs && scoped.includes('INSUFFICIENT_ROLE') && deniedRepLoadCalls.length === 6
      && deniedRepLoadCalls.every((x)=>x.includes('INSUFFICIENT_ROLE')) && anon.status !== 0 && directWrite.includes('permission denied'));

  const deniedRepDirectSql = "SELECT jsonb_build_object(" +
    "'field_loads',(SELECT count(*) FROM public.field_loads)," +
    "'field_load_jobs',(SELECT count(*) FROM public.field_load_jobs)," +
    "'field_load_revisions',(SELECT count(*) FROM public.field_load_revisions)," +
    "'field_load_inputs',(SELECT count(*) FROM public.field_load_inputs)) INTO r;";
  const deniedRepDirectCounts = JSON.parse(successful(attempt(USERS_EXTRA.deniedRep,
    asUser(deniedRepDirectSql) + ' v:=r::text;'), 'jobs-denied rep direct field-load SELECT'));
  recordCase('R10-select-deny', 'direct SELECT honors the Jobs-page denial',
    'a sales rep denied the Jobs page reads zero rows from each of the four field-load tables directly',
    'tables=' + JSON.stringify(deniedRepDirectCounts),
    Object.values(deniedRepDirectCounts).every((count) => Number(count) === 0));

  // R11 ended-load window: day-eight access stays with the confirmer, while an applicator
  // still in #1650 scope can read a different ended load. An unrelated active applicator cannot.
  const lateLoad = successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({load:C.loadLate,jobs:[C.lateJob],inputs:[],key:'field-late-load-8',vehicle:C.vehicle2,finished:0,leftover:null,disposition:null})} INTO r;`)} v:=r::text;`,
    { commit: true }), 'late-window load fixture');
  psql(`BEGIN;
    SELECT set_config('crx.field_review_close','${C.j1}',true);
    UPDATE public.jobs SET status='completed' WHERE id='${C.j1}';
    SELECT set_config('crx.field_review_close','${C.lateJob}',true);
    UPDATE public.jobs SET status='completed' WHERE id='${C.lateJob}';
    SET LOCAL session_replication_role=replica;
      UPDATE public.jobs SET completed_at=now()-interval '8 days' WHERE id='${C.j1}';
      UPDATE public.jobs SET completed_at=now()-interval '6 days' WHERE id='${C.lateJob}';
    COMMIT;`);
  const oldLoadReadOutOfScope = refused(attempt(USERS_EXTRA.applicator2,
    `${refuse(`PERFORM public.get_field_load('${C.load1}'::uuid)`)} v:=t;`), 'ended day-eight load from non-scope mixer', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE');
  const oldLoadReadConfirmer = successful(attempt(USERS.applicator,
    `${asUser(`SELECT public.get_field_load('${C.load1}'::uuid) INTO r; v:=r::text;`)}`), 'day-eight confirmer read');
  const scopedEndedRead = successful(attempt(USERS_EXTRA.applicator2,
    `${asUser(`SELECT public.get_field_load('${C.loadLate}'::uuid) INTO r; v:=r::text;`)}`), 'ended load in #1650 tail');
  const unrelatedEndedRead = refused(attempt(USERS_EXTRA.applicator3,
    `${refuse(`PERFORM public.get_field_load('${C.loadLate}'::uuid)`)} v:=t;`), 'ended load from unrelated mixer', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE');
  const scopedPhoneRead = successful(attempt(USERS_EXTRA.applicator2,
    `${asUser(`SELECT public.get_job_field_loads('${C.lateJob}'::uuid) INTO r; v:=r::text;`)}`), 'phone revision read in #1650 tail');
  const unrelatedPhoneRead = refused(attempt(USERS_EXTRA.applicator3,
    `${refuse(`PERFORM public.get_job_field_loads('${C.lateJob}'::uuid)`)} v:=t;`), 'phone revision out of scope', 'INSUFFICIENT_ROLE');
  const lateRevision = JSON.parse(lateLoad).current_revision_id;
  const scopedLeftoverCall = callLeftover(C.loadLate, lateRevision, 0, 'ran_dry', 'field-late-leftover-8');
  const scopedLeftover = successful(attempt(USERS_EXTRA.applicator2,
    `${asUser(`SELECT ${scopedLeftoverCall} INTO r; v:=r::text;`)}`, { commit: true }), 'late leftover in #1650 scope');
  const scopedLeftoverReplay = successful(attempt(USERS_EXTRA.applicator2,
    `${asUser(`SELECT ${scopedLeftoverCall} INTO r; v:=r::text;`)}`), 'late leftover replay');
  const staleSameRevisionLeftover = refused(attempt(USERS_EXTRA.applicator2,
    `${refuse(`PERFORM ${callLeftover(C.loadLate, lateRevision, 0, 'ran_dry', 'field-late-leftover-stale-8')}`)} v:=t;`), 'second leftover update on same revision', 'This load has changed since you opened it');
  const unrelatedLeftover = refused(attempt(USERS_EXTRA.applicator3,
    `${refuse(`PERFORM ${callLeftover(C.loadLate, lateRevision, 0, 'ran_dry', 'field-late-leftover-out-of-scope-8')}`)} v:=t;`), 'late leftover by unrelated mixer', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE');
  psql(`BEGIN;
    SET LOCAL session_replication_role=replica;
    UPDATE public.jobs SET applicator_id='${USERS_EXTRA.applicator3}' WHERE id='${C.lateJob}';
    COMMIT;`);
  const scopedLeftoverReplayAfterAccessLoss = refused(attempt(USERS_EXTRA.applicator2,
    `${refuse(`PERFORM ${scopedLeftoverCall}`)} v:=t;`), 'late leftover replay after applicator scope loss', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE');
  const noScopedReplayJson = noLoadJsonReturned(scopedLeftoverReplayAfterAccessLoss);
  const confirmerLateCall = callLeftover(C.load1, JSON.parse(first).current_revision_id, 0, 'ran_dry', 'field-day-eight-confirmed-leftover');
  const confirmerLate = successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${confirmerLateCall} INTO r; v:=r::text;`)}`, { commit: true }), 'day-eight confirmer leftover');
  const confirmerLateReplay = successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${confirmerLateCall} INTO r; v:=r::text;`)}`), 'day-eight confirmer leftover replay');
  recordCase('R11', 'day-eight leftover and ended-load scope', 'the confirmer can read and record on day eight; a different applicator cannot access it; an applicator in #1650 scope can read/record on another ended load while an unrelated active applicator cannot; a fresh second same-revision write is stale',
    `late_job_created=${lateLoad.includes(C.loadLate)}; confirmer_read=${oldLoadReadConfirmer.includes(C.load1)}; out_of_scope_load=${oldLoadReadOutOfScope.slice(0,75)}; scoped_load=${scopedEndedRead.includes(C.loadLate)}; unrelated_load=${unrelatedEndedRead.slice(0,75)}; phone_scoped=${scopedPhoneRead.includes(C.loadLate)}; phone_unrelated=${unrelatedPhoneRead.slice(0,75)}; leftover=${scopedLeftover.includes(C.loadLate)}; replay=${scopedLeftover===scopedLeftoverReplay}; stale=${staleSameRevisionLeftover}; unrelated_leftover=${unrelatedLeftover.slice(0,75)}; access_lost_replay=${scopedLeftoverReplayAfterAccessLoss}; no_json=${noScopedReplayJson}; day8_confirmer=${confirmerLate.includes(C.load1)}; replay=${confirmerLate===confirmerLateReplay}`,
    lateLoad.includes(C.loadLate) && oldLoadReadConfirmer.includes(C.load1) && oldLoadReadOutOfScope.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE')
      && scopedEndedRead.includes(C.loadLate) && unrelatedEndedRead.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE')
      && scopedPhoneRead.includes(C.loadLate) && unrelatedPhoneRead.includes('INSUFFICIENT_ROLE')
      && scopedLeftover.includes(C.loadLate) && scopedLeftover === scopedLeftoverReplay
      && staleSameRevisionLeftover.includes('This load has changed since you opened it')
      && unrelatedLeftover.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE')
      && scopedLeftoverReplayAfterAccessLoss.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE') && noScopedReplayJson
      && confirmerLate.includes(C.load1) && confirmerLate === confirmerLateReplay);

  // R12 guard under both race orders: confirm wins and cancel/delete refuse; terminal
  // change wins and confirm refuses. All jobs are zero-acre, so the load link is the gate.
  const cancelConfirmA = callConfirm({load:C.loadCancel,jobs:[C.cancel],inputs:[],key:'field-cancel-load-race-first',finished:0});
  const cancelConfirmB = callConfirm({load:C.loadCancelRaceFirst,jobs:[C.cancelRaceFirst],inputs:[],key:'field-cancel-first-race-last',finished:0});
  const deleteConfirmA = callConfirm({load:C.loadDelete,jobs:[C.delete],inputs:[],key:'field-delete-load-race-first',finished:0});
  const deleteConfirmB = callConfirm({load:C.loadDeleteRaceFirst,jobs:[C.deleteRaceFirst],inputs:[],key:'field-delete-first-race-last',finished:0});
  async function orderedPair(firstSql, secondSql, waitMs = 450) {
    const firstPromise = startSql(firstSql);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    const secondPromise = startSql(secondSql);
    return Promise.all([firstPromise, secondPromise]);
  }
  const [cancelConfirmFirst, cancelAfterConfirm] = await orderedPair(
    prepareConcurrentSql(USERS.applicator, `v := ${cancelConfirmA}; PERFORM pg_sleep(0.8);`, 'CANCEL-CONFIRM-FIRST'),
    prepareConcurrentSql(USERS.admin, `UPDATE public.jobs SET status='cancelled' WHERE id='${C.cancel}'; v:='{}'::jsonb;`, 'CANCEL-AFTER-CONFIRM', null));
  const [deleteConfirmFirst, deleteAfterConfirm] = await orderedPair(
    prepareConcurrentSql(USERS.applicator, `v := ${deleteConfirmA}; PERFORM pg_sleep(0.8);`, 'DELETE-CONFIRM-FIRST'),
    prepareConcurrentSql(USERS.admin, `UPDATE public.jobs SET deleted_at=now() WHERE id='${C.delete}'; v:='{}'::jsonb;`, 'DELETE-AFTER-CONFIRM', null));
  const [cancelBeforeConfirm, confirmAfterCancel] = await orderedPair(
    prepareConcurrentSql(USERS.admin, `UPDATE public.jobs SET status='cancelled' WHERE id='${C.cancelRaceFirst}'; v:='{}'::jsonb; PERFORM pg_sleep(0.8);`, 'CANCEL-BEFORE-CONFIRM', null),
    prepareConcurrentSql(USERS.applicator, `v := ${cancelConfirmB};`, 'CONFIRM-AFTER-CANCEL'));
  const [deleteBeforeConfirm, confirmAfterDelete] = await orderedPair(
    prepareConcurrentSql(USERS.admin, `UPDATE public.jobs SET deleted_at=now() WHERE id='${C.deleteRaceFirst}'; v:='{}'::jsonb; PERFORM pg_sleep(0.8);`, 'DELETE-BEFORE-CONFIRM', null),
    prepareConcurrentSql(USERS.applicator, `v := ${deleteConfirmB};`, 'CONFIRM-AFTER-DELETE'));
  const confirmFirstLinks = scalar(`SELECT count(*) FROM public.field_load_jobs WHERE load_id IN ('${C.loadCancel}','${C.loadDelete}');`);
  const terminalFirstJobs = scalar(`SELECT count(*) FROM public.jobs WHERE id IN ('${C.cancelRaceFirst}','${C.deleteRaceFirst}') AND (status='cancelled' OR deleted_at IS NOT NULL);`);
  recordCase('R12', 'cancel and soft-delete race with confirm in both orders', 'confirm-first makes cancel and delete refuse; cancel-first and delete-first make confirmation refuse; both orders preserve the load link rule',
    `cancel_confirm=${resultNotice(cancelConfirmFirst)}; cancel_after=${resultNotice(cancelAfterConfirm)}; delete_confirm=${resultNotice(deleteConfirmFirst)}; delete_after=${resultNotice(deleteAfterConfirm)}; cancel_before=${resultNotice(cancelBeforeConfirm)}; confirm_after_cancel=${resultNotice(confirmAfterCancel)}; delete_before=${resultNotice(deleteBeforeConfirm)}; confirm_after_delete=${resultNotice(confirmAfterDelete)}; linked=${confirmFirstLinks}; terminal_first_jobs=${terminalFirstJobs}`,
    [cancelConfirmFirst,cancelAfterConfirm,deleteConfirmFirst,deleteAfterConfirm,cancelBeforeConfirm,confirmAfterCancel,deleteBeforeConfirm,confirmAfterDelete].every((x)=>x.code===0)
      && resultNotice(cancelConfirmFirst).startsWith('ok|') && resultNotice(cancelAfterConfirm).includes('JOB_HAS_FIELD_LOAD')
      && resultNotice(deleteConfirmFirst).startsWith('ok|') && resultNotice(deleteAfterConfirm).includes('JOB_HAS_FIELD_LOAD')
      && resultNotice(cancelBeforeConfirm).startsWith('ok|') && resultNotice(confirmAfterCancel).includes('FIELD_LOAD_JOB_NOT_OPEN_BATCH')
      && resultNotice(deleteBeforeConfirm).startsWith('ok|') && resultNotice(confirmAfterDelete).includes('FIELD_LOAD_JOB_NOT_OPEN_BATCH')
      && confirmFirstLinks === '2' && terminalFirstJobs === '2');

  const waterRpcRefusal = refused(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({ load:u('7fe'), jobs:[C.rigRaceJob], inputs:[cInput(C.missing,1,{unit:'cup',job_id:C.rigRaceJob})], key:'field-water-above-finished', finished:100, water:101 })} INTO r;`)} v:=r::text;`),
    'water above finished gallons', 'FIELD_LOAD_WATER_INVALID');
  const waterTableRefusal = refused(attempt(USERS.admin,
    `INSERT INTO public.field_loads (id,vehicle_id,mixed_by_name,confirmed_by,finished_gallons,water_gallons,confirmation_fingerprint)
       VALUES ('${u('7fd')}','${C.vehicle}','[UNDO] Water CHECK Proof','${USERS.admin}',10,11,'proof-water-check'); v:='NOT REFUSED';`),
    'field_loads water CHECK', 'field_loads_water_not_above_finished_check');
  recordCase(43, 'water cannot exceed finished load gallons',
    'confirm refuses water above finished gallons and the table CHECK independently rejects the same invalid row',
    `rpc=${waterRpcRefusal}; table=${waterTableRefusal}`,
    waterRpcRefusal.includes('FIELD_LOAD_WATER_INVALID') && waterTableRefusal.includes('field_loads_water_not_above_finished_check'));

  const negativeRateRefusal = refused(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({ load:u('7fc'), jobs:[C.rigRaceJob], inputs:[cInput(C.missing,1,{unit:'cup',job_id:C.rigRaceJob,rate_per_acre:-1})], key:'field-negative-rate', finished:100 })} INTO r;`)} v:=r::text;`),
    'negative unplanned rate', 'FIELD_LOAD_INPUT_RATE_INVALID');
  const infiniteRateRefusal = refused(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({ load:u('7fb'), jobs:[C.rigRaceJob], inputs:[cInput(C.missing,1,{unit:'cup',job_id:C.rigRaceJob,rate_per_acre:'Infinity'})], key:'field-infinite-rate', finished:100 })} INTO r;`)} v:=r::text;`),
    'non-finite unplanned rate', 'FIELD_LOAD_INPUT_RATE_INVALID');
  recordCase(44, 'unplanned rates reject negative and non-finite values',
    'a free-input rate below zero or non-finite is refused with FIELD_LOAD_INPUT_RATE_INVALID; an omitted rate remains accepted by existing cases',
    `negative=${negativeRateRefusal}; infinite=${infiniteRateRefusal}`,
    negativeRateRefusal.includes('FIELD_LOAD_INPUT_RATE_INVALID') && infiniteRateRefusal.includes('FIELD_LOAD_INPUT_RATE_INVALID'));

  psql(`CREATE FUNCTION public._field_loads_proof_pause_rig_save() RETURNS trigger
      LANGUAGE plpgsql SET search_path=public,pg_temp AS $proof$
      BEGIN
        IF OLD.id='${C.rigRaceJob}' AND OLD.vehicle_id IS DISTINCT FROM NEW.vehicle_id
           AND current_setting('crx.field_loads_proof_rig_save', true) = OLD.id::text THEN
          PERFORM pg_sleep(0.8);
        END IF;
        RETURN NEW;
      END
      $proof$;
    CREATE TRIGGER zzz_field_loads_proof_pause_rig_save BEFORE UPDATE OF vehicle_id ON public.jobs
      FOR EACH ROW EXECUTE FUNCTION public._field_loads_proof_pause_rig_save();`);
  let rigRaceDeadlocks = 0;
  let rigRaceFailures = 0;
  let rigRaceConsistent = 0;
  let rigRaceConfirmFirst = 0;
  let rigRaceSaveFirst = 0;
  for (let i = 1; i <= 50; i += 1) {
    psql(`BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.jobs SET vehicle_id='${C.vehicle2}' WHERE id='${C.rigRaceJob}'; COMMIT;`);
    const rigJobVersion = JSON.parse(successful(attempt(USERS.admin,
      `${asUser(`SELECT public.job_edit_version('${C.rigRaceJob}'::uuid) INTO r;`)} v:=r::text;`), 'rig-change job edit version'));
    const rigJobPayload = {
      customer_id: C.customer,
      job_date: scalar(`SELECT job_date::text FROM public.jobs WHERE id='${C.rigRaceJob}';`),
      status: 'scheduled',
      applicator_id: USERS.applicator,
      vehicle_id: C.vehicle,
      chemicals_source_aware: true,
      expected_version: rigJobVersion,
    };
    const rigSaveCall = callSaveJob(C.rigRaceJob, rigJobPayload, [], [], USERS.admin, `field-rig-save-${i}`);
    const rigLoadId = u((0x800 + i).toString(16));
    const rigConfirmCall = callConfirm({ load:rigLoadId, jobs:[C.rigRaceJob],
      inputs:[cInput(C.missing,1,{unit:'cup',job_id:C.rigRaceJob})], key:`field-rig-confirm-${i}`, vehicle:C.vehicle, finished:100 });
    const saveSql = prepareConcurrentSql(USERS.admin,
      `PERFORM set_config('crx.field_loads_proof_rig_save','${C.rigRaceJob}',true);
       SET LOCAL ROLE authenticated; v := ${rigSaveCall}; RESET ROLE; PERFORM pg_sleep(0.15);`, `RIG-SAVE-${i}`, null);
    const confirmSql = prepareConcurrentSql(USERS.applicator,
      `PERFORM 1 FROM public.vehicles v WHERE v.id='${C.vehicle}' FOR NO KEY UPDATE;
       PERFORM pg_sleep(0.4); SET LOCAL ROLE authenticated; v := ${rigConfirmCall}; RESET ROLE;`, `RIG-CONFIRM-${i}`, null);
    let confirmSession;
    let saveSession;
    let order;
    if (i % 2 === 1) {
      order = 'confirm-first';
      rigRaceConfirmFirst += 1;
      const confirmPromise = startSql(confirmSql);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const savePromise = startSql(saveSql);
      [confirmSession, saveSession] = await Promise.all([confirmPromise, savePromise]);
    } else {
      order = 'save_job-first';
      rigRaceSaveFirst += 1;
      const savePromise = startSql(saveSql);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const confirmPromise = startSql(confirmSql);
      [confirmSession, saveSession] = await Promise.all([confirmPromise, savePromise]);
    }
    const confirmResult = resultNotice(confirmSession);
    const saveResult = resultNotice(saveSession);
    if (/deadlock detected/i.test(`${confirmResult} ${saveResult}`)) rigRaceDeadlocks += 1;
    const successfulPair = confirmSession.code === 0 && saveSession.code === 0
      && confirmResult.startsWith('ok|') && saveResult.startsWith('ok|');
    const consistent = scalar(`SELECT (l.vehicle_id=j.vehicle_id AND EXISTS (
        SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=l.id AND lj.job_id=j.id))::text
      FROM public.field_loads l JOIN public.jobs j ON j.id='${C.rigRaceJob}' WHERE l.id='${rigLoadId}';`) === 'true';
    if (!successfulPair || !consistent) rigRaceFailures += 1;
    if (successfulPair && consistent) rigRaceConsistent += 1;
    say(`RIG_CHANGE_CROSS_RACE_REPEAT ${i}/50 order=${order} confirm=${confirmSession.code}/${confirmResult.startsWith('ok|')?'ok':'error'} save_job=${saveSession.code}/${saveResult.startsWith('ok|')?'ok':'error'} same_rig=${consistent}`);
  }
  psql(`DROP TRIGGER zzz_field_loads_proof_pause_rig_save ON public.jobs;
    DROP FUNCTION public._field_loads_proof_pause_rig_save();`);
  recordCase(45, 'field-load confirmation and admin save_job rig change serialize without deadlock',
    '50 forced races in both start orders commit; each load is linked to the job and both retain the selected rig; no deadlock or failed pair',
    `repeats=50; confirm_first=${rigRaceConfirmFirst}; save_job_first=${rigRaceSaveFirst}; consistent=${rigRaceConsistent}/50; deadlocks=${rigRaceDeadlocks}; failures=${rigRaceFailures}`,
    rigRaceConfirmFirst === 25 && rigRaceSaveFirst === 25 && rigRaceConsistent === 50
      && rigRaceDeadlocks === 0 && rigRaceFailures === 0);

  // Round 7 Part A contract cases: protected vendor, source rules, and load snapshots.
  const customerVendorId = scalar(`SELECT id::text FROM public.vendors WHERE is_customer_source IS TRUE;`);
  assert.match(customerVendorId, /^[0-9a-f-]{36}$/i, 'migration must seed exactly one protected Customer vendor');

  const secondCustomerMarker = refused(attempt(USERS.admin,
    `BEGIN INSERT INTO public.vendors(name,is_customer_source) VALUES ('[UNDO] R7 duplicate source',true); t:='NOT REFUSED';
     EXCEPTION WHEN OTHERS THEN t:=SQLERRM; END; v:=t;`),
    'second Customer marker', 'CUSTOMER_VENDOR_PROTECTED');
  const customerRename = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.save_vendor('${customerVendorId}'::uuid,'{"name":"Customer Changed"}'::jsonb,'field-r7-customer-rename') INTO r;`)} v:=r::text;`),
    'Customer rename through save_vendor', 'CUSTOMER_VENDOR_PROTECTED');
  const customerSoftDelete = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.delete_vendor('${customerVendorId}'::uuid,'field-r7-customer-delete') INTO r;`)} v:=r::text;`),
    'Customer soft delete through delete_vendor', 'CUSTOMER_VENDOR_PROTECTED');
  const customerHardDelete = refused(attempt(USERS.admin,
    `BEGIN DELETE FROM public.vendors WHERE id='${customerVendorId}'; t:='NOT REFUSED';
     EXCEPTION WHEN OTHERS THEN t:=SQLERRM; END; v:=t;`),
    'Customer hard delete', 'CUSTOMER_VENDOR_PROTECTED');
  const customerMarkerClear = refused(attempt(USERS.admin,
    `BEGIN UPDATE public.vendors SET is_customer_source=false WHERE id='${customerVendorId}'; t:='NOT REFUSED';
     EXCEPTION WHEN OTHERS THEN t:=SQLERRM; END; v:=t;`),
    'Customer marker clear', 'CUSTOMER_VENDOR_PROTECTED');

  const poTriggerRefusal = refused(attempt(USERS.admin,
    `BEGIN INSERT INTO public.purchase_orders(id,po_number,vendor,status,created_by)
       VALUES ('${u('7f1')}','FL21-R7-CUSTOMER-TRIGGER','Customer','draft','${USERS.admin}'); t:='NOT REFUSED';
     EXCEPTION WHEN OTHERS THEN t:=SQLERRM; END; v:=t;`),
    'PO vendor-link trigger Customer path', 'CUSTOMER_VENDOR_NOT_ALLOWED');
  const poSaveRefusal = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.save_purchase_order(NULL,
       '{"vendor":"Customer","status":"draft","submitted_date":null,"expected_delivery_date":null,"notes":null}'::jsonb,
       '[{"product_id":"${C.liquid}","product_name":"[UNDO] Liquid Proof","quantity_ordered":1,"quantity_received":0,"unit_size":"gal","unit_cost":1,"unit_cost_cents":100}]'::jsonb,
       '${USERS.admin}'::uuid,'field-r7-customer-po') INTO r;`)} v:=r::text;`),
    'save_purchase_order with Customer vendor', 'CUSTOMER_VENDOR_NOT_ALLOWED');
  const apBillRefusal = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.create_vendor_bill('${customerVendorId}'::uuid,NULL,'FL21-R7-CUSTOMER-AP',current_date,NULL,NULL,100,0,NULL,'field-r7-customer-ap',false,NULL) INTO r;`)} v:=r::text;`),
    'create_vendor_bill with Customer vendor', 'CUSTOMER_VENDOR_NOT_ALLOWED');

  const insertCustomerUpper = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.save_vendor(NULL,'{"name":"CUSTOMER"}'::jsonb,'field-r9-vendor-customer-upper') INTO r;`)} v:=r::text;`),
    'save_vendor insert CUSTOMER', 'CUSTOMER_VENDOR_PROTECTED');
  const insertCustomerTrimmed = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.save_vendor(NULL,'{"name":" customer "}'::jsonb,'field-r9-vendor-customer-trimmed') INTO r;`)} v:=r::text;`),
    'save_vendor insert trimmed Customer', 'CUSTOMER_VENDOR_PROTECTED');
  const activeCustomerRename = refused(attempt(USERS.admin,
    `${asUser(`SELECT public.save_vendor('${C.vendorId}'::uuid,'{"name":" customer "}'::jsonb,'field-r9-vendor-active-rename') INTO r;`)} v:=r::text;`),
    'save_vendor rename active vendor to Customer', 'CUSTOMER_VENDOR_PROTECTED');
  const archivedCustomerRename = refused(attempt(USERS.admin,
    `BEGIN UPDATE public.vendors SET name=' customer ' WHERE id='${C.vendorArchived}'; t:='NOT REFUSED';
     EXCEPTION WHEN OTHERS THEN t:=SQLERRM; END; v:=t;`),
    'rename archived vendor to Customer', 'CUSTOMER_VENDOR_PROTECTED');
  const collidingVendorCount = scalar(`SELECT count(*) FROM public.vendors v
    WHERE v.id <> '${customerVendorId}' AND lower(btrim(regexp_replace(v.name, '[[:space:]]+', ' ', 'g'))) = 'customer';`);

  successful(attempt(USERS.admin,
    `${asUser(`SELECT public.reactivate_vendor('${C.vendorArchived}'::uuid,'field-r7-ordinary-reactivate-before') INTO r;`)} v:=r::text;`,
    { commit: true }), 'ordinary vendor initial reactivation');
  const ordinaryVendorRename = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.save_vendor('${C.vendorArchived}'::uuid,'{"name":"[UNDO] R7 Ordinary Supplier"}'::jsonb,'field-r7-ordinary-rename') INTO r;`)} v:=r::text;`,
    { commit: true }), 'ordinary vendor rename');
  successful(attempt(USERS.admin,
    `${asUser(`SELECT public.delete_vendor('${C.vendorArchived}'::uuid,'field-r7-ordinary-delete') INTO r;`)} v:=r::text;`,
    { commit: true }), 'ordinary vendor deactivation');
  successful(attempt(USERS.admin,
    `${asUser(`SELECT public.reactivate_vendor('${C.vendorArchived}'::uuid,'field-r7-ordinary-reactivate-after') INTO r;`)} v:=r::text;`,
    { commit: true }), 'ordinary vendor reactivation');
  const ordinaryVendorResult = scalar(`SELECT name || ':' || (deleted_at IS NULL)::text FROM public.vendors WHERE id='${C.vendorArchived}';`);
  const collisionPassed = customerCollisionProof?.status !== 0
    && /Cannot create the protected Customer vendor: an active or archived vendor already normalizes to "Customer"/.test(customerCollisionProof?.output ?? '');
  recordCase('A4', 'A4. Customer vendor protection and PO/AP refusal',
    'second marker, rename, soft-delete, hard delete, marker cleared → each refused; ordinary vendor rename/deactivate/reactivate via the RPCs still work; Customer refused on a PO and an AP bill. Migration stops on a normalized "customer" name collision (proved on a seeded copy).',
    `collision=${collisionPassed}; second=${secondCustomerMarker}; rename=${customerRename}; soft_delete=${customerSoftDelete}; hard_delete=${customerHardDelete}; marker_clear=${customerMarkerClear}; po_trigger=${poTriggerRefusal}; po_save=${poSaveRefusal}; ap=${apBillRefusal}; ordinary=${ordinaryVendorResult}`,
    collisionPassed && secondCustomerMarker.includes('CUSTOMER_VENDOR_PROTECTED')
      && customerRename.includes('CUSTOMER_VENDOR_PROTECTED') && customerSoftDelete.includes('CUSTOMER_VENDOR_PROTECTED')
      && customerHardDelete.includes('CUSTOMER_VENDOR_PROTECTED') && customerMarkerClear.includes('CUSTOMER_VENDOR_PROTECTED')
      && poTriggerRefusal.includes('CUSTOMER_VENDOR_NOT_ALLOWED') && poSaveRefusal.includes('CUSTOMER_VENDOR_NOT_ALLOWED')
      && apBillRefusal.includes('CUSTOMER_VENDOR_NOT_ALLOWED') && ordinaryVendorResult === '[UNDO] R7 Ordinary Supplier:true');
  recordCase('R9-vendor-name-reservation', 'Customer vendor name is reserved across normalized inserts and renames',
    'save_vendor refuses CUSTOMER and space-padded customer inserts; active and archived ordinary vendors cannot be renamed to the protected name; ordinary vendor rename remains available',
    `insert_upper=${insertCustomerUpper}; insert_trimmed=${insertCustomerTrimmed}; active_rename=${activeCustomerRename}; archived_rename=${archivedCustomerRename}; normalized_matches=${collidingVendorCount}; ordinary_rename=${ordinaryVendorRename}; ordinary_state=${ordinaryVendorResult}`,
    insertCustomerUpper.includes('CUSTOMER_VENDOR_PROTECTED') && insertCustomerTrimmed.includes('CUSTOMER_VENDOR_PROTECTED')
      && activeCustomerRename.includes('CUSTOMER_VENDOR_PROTECTED') && archivedCustomerRename.includes('CUSTOMER_VENDOR_PROTECTED')
      && collidingVendorCount === '0' && ordinaryVendorRename.includes('"success": true')
      && ordinaryVendorResult === '[UNDO] R7 Ordinary Supplier:true');

  psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  const a1Fields = [{ field_id: C.saveField, acres_to_treat: 4, sort_order: 0 }];
  const a1Chemicals = [
    { product_id:C.liquid, quantity:1, unit:'gal', rate_per_acre:0.25, rate_unit:'gal', customer_supplied:false,
      source_vendor_id:customerVendorId, cost_per_unit_cents:2500, price_per_unit_cents:5000, sort_order:0, driver:'rate' },
    { product_id:C.liquid2, quantity:1, unit:'gal', rate_per_acre:0.25, rate_unit:'gal', customer_supplied:true,
      source_vendor_id:C.vendorId, cost_per_unit_cents:150, price_per_unit_cents:300, sort_order:1, driver:'rate' },
    { product_id:C.liquid2, quantity:1, unit:'gal', rate_per_acre:0.25, rate_unit:'gal', customer_supplied:true,
      source_vendor_id:null, cost_per_unit_cents:150, price_per_unit_cents:300, sort_order:2, driver:'rate' },
    { product_id:C.dryProduct, quantity:1, unit:'oz', rate_per_acre:0.25, rate_unit:'oz', customer_supplied:true,
      source_vendor_id:null, cost_per_unit_cents:2500, price_per_unit_cents:5000, sort_order:3, driver:'rate' },
  ];
  const a1Payload = { customer_id:C.customer, job_date:'2026-11-27', status:'scheduled',
    applicator_id:USERS.applicator, vehicle_id:C.vehicle, notes:'[UNDO] R7 A1 source derivation', chemicals_source_aware:true };
  const a1UnpricedLine = { product_id:C.missing, quantity:1, unit:'bag', rate_per_acre:0.25, rate_unit:'bag',
    customer_supplied:true, source_vendor_id:C.vendorId, cost_per_unit_cents:0, price_per_unit_cents:0,
    sort_order:0, driver:'rate' };
  const a1UnpricedRefusal = refused(saveJobAttempt(USERS.admin, null,
    { ...a1Payload, notes:'[UNDO] R7 A1 outside-vendor unpriced refusal' }, a1Fields, [a1UnpricedLine],
    'field-r7-a1-unpriced', true), 'A1 unpriced outside-vendor line', 'CHEM_PRICE_REQUIRED');
  const a1UnpricedJobs = scalar(`SELECT count(*) FROM public.jobs WHERE notes='[UNDO] R7 A1 outside-vendor unpriced refusal';`);
  const a1Saved = JSON.parse(successful(saveJobAttempt(USERS.admin, null, a1Payload, a1Fields, a1Chemicals,
    'field-r7-a1-save', true), 'A1 source-derived batch save'));
  const a1Stored = scalar(`SELECT j.stock_path || ':' || j.total_cost_cents::text || ':' || j.total_price_cents::text || ':' ||
      string_agg(COALESCE(jc.source_vendor_id::text,'CRX') || '=' || jc.customer_supplied::text || '=' ||
        jc.cost_per_unit_cents::text || '=' || jc.price_per_unit_cents::text, ',' ORDER BY jc.sort_order)
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${a1Saved.job_id}' GROUP BY j.id;`);
  const a1OutsideName = scalar(`SELECT name FROM public.vendors WHERE id='${C.vendorId}';`);
  const a1Reload = successful(attempt(USERS.applicator,
    `${asUser(`SELECT to_jsonb(string_agg(source_label || ':' || customer_supplied::text, ',' ORDER BY sort_order)) INTO r
       FROM public.job_chemicals_crew WHERE job_id='${a1Saved.job_id}';`)} v:=r::text;`), 'A1 crew reread of saved source values');
  recordCase('A1', 'A1. Batch save',
    'Customer vendor + tick false → stored true and $0; outside vendor + tick true → stored false, keeps CRX cost/price, and counts in header totals; an unpriced outside-vendor line is refused with CHEM_PRICE_REQUIRED. No vendor → CRX, priced as today. Reload returns the sources.',
    `job=${a1Saved.job_id}; stored=${a1Stored}; unpriced_refusal=${a1UnpricedRefusal}; unpriced_jobs=${a1UnpricedJobs}; reload=${a1Reload}`,
    a1Stored.startsWith('batch:2800:5600:')
      && a1Stored.includes(`${customerVendorId}=true=0=0`)
      && a1Stored.includes(`${C.vendorId}=false=150=300`)
      && a1Stored.includes('CRX=false=150=300') && a1Stored.includes('CRX=false=2500=5000')
      && a1UnpricedRefusal.includes('CHEM_PRICE_REQUIRED') && a1UnpricedJobs === '0'
      && a1Reload.includes('(customer):true') && a1Reload.includes(`${a1OutsideName}:false`));

  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  const a2OldPayload = { customer_id:C.customer, job_date:'2026-11-27', status:'in_progress',
    applicator_id:USERS.applicator, vehicle_id:C.vehicle, notes:'[UNDO] R7 A2 old-path tick' };
  const a2OldFields = [{ field_id:C.saveField, acres_to_treat:1, sort_order:0 }];
  const a2OldLine = { product_id:C.liquid, quantity:1, unit:'gal', rate_per_acre:1, rate_unit:'gal', customer_supplied:true,
    cost_per_unit_cents:2500, price_per_unit_cents:5000, sort_order:0, driver:'rate' };
  const a2OldSaved = JSON.parse(successful(saveJobAttempt(USERS.admin, null, a2OldPayload, a2OldFields,
    [a2OldLine], null, true), 'A2 legacy tick-only save'));
  const a2StoredBefore = scalar(`SELECT stock_path || ':' || customer_supplied::text || ':' || COALESCE(source_vendor_id::text,'NULL')
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${a2OldSaved.job_id}';`);
  const a2VendorLine = { ...a2OldLine, source_vendor_id:C.vendorId };
  const a2VendorRefusal = refused(saveJobAttempt(USERS.admin, a2OldSaved.job_id,
    { ...a2OldPayload, expected_version:JSON.parse(successful(attempt(USERS.admin,
      `${asUser(`SELECT public.job_edit_version('${a2OldSaved.job_id}'::uuid) INTO r;`)} v:=r::text;`), 'A2 edit version')) },
    a2OldFields, [a2VendorLine], 'field-r7-a2-old-vendor'),
    'A2 source vendor on at_completion line', 'FIELD_VENDOR_OLD_PATH_NOT_ALLOWED');
  const a2StockBefore = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const a2Complete = successful(attempt(USERS.admin,
    `${asUser(`SELECT public.complete_job('${a2OldSaved.job_id}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'field-r7-a2-complete') INTO r;`)} v:=r::text;`,
    { commit:true }), 'A2 at_completion customer-supplied completion');
  const a2StockAfter = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const a2Status = scalar(`SELECT status || ':' || (SELECT customer_supplied::text FROM public.job_chemicals WHERE job_id=j.id)
    FROM public.jobs j WHERE id='${a2OldSaved.job_id}';`);
  recordCase('A2', 'A2. Old path',
    'tick-only line saves and completes as today; a vendor id on an old-path line is refused.',
    `saved=${a2StoredBefore}; vendor_refusal=${a2VendorRefusal}; completion=${a2Complete}; status=${a2Status}; stock=${a2StockBefore}->${a2StockAfter}`,
    a2StoredBefore === 'at_completion:true:NULL' && a2VendorRefusal.includes('FIELD_VENDOR_OLD_PATH_NOT_ALLOWED')
      && a2Status === 'completed:true' && a2StockBefore === a2StockAfter);
  psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);

  const a3MissingLine = { product_id:C.liquid, quantity:1, unit:'gal', rate_per_acre:1, rate_unit:'gal', customer_supplied:true,
    cost_per_unit_cents:2500, price_per_unit_cents:5000, sort_order:0, driver:'rate' };
  const a3Missing = refused(saveJobAttempt(USERS.admin, null,
    { ...a1Payload, notes:'[UNDO] R7 A3 missing source key' }, a1Fields, [a3MissingLine], 'field-r7-a3-missing'),
    'A3 missing source_vendor_id key', 'This screen is out of date. Reload the page. Nothing was saved.');
  const a3NullSaved = JSON.parse(successful(saveJobAttempt(USERS.admin, null,
    { ...a1Payload, notes:'[UNDO] R7 A3 explicit null' }, a1Fields,
    [{ ...a3MissingLine, quantity:4, customer_supplied:true, source_vendor_id:null }],
    'field-r7-a3-null', true), 'A3 explicit null source key'));
  const a3NullState = scalar(`SELECT stock_path || ':' || customer_supplied::text || ':' || COALESCE(source_vendor_id::text,'NULL')
    FROM public.jobs j JOIN public.job_chemicals jc ON jc.job_id=j.id WHERE j.id='${a3NullSaved.job_id}';`);
  const a3MissingJobs = scalar(`SELECT count(*) FROM public.jobs WHERE notes='[UNDO] R7 A3 missing source key';`);
  recordCase('A3', 'A3. Batch save missing-key guard',
    'batch save with a line missing the source_vendor_id key is refused with the reload message; with the key null it saves as CRX.',
    `missing=${a3Missing}; missing_jobs=${a3MissingJobs}; explicit_null=${a3NullState}`,
    a3Missing.includes('This screen is out of date. Reload the page. Nothing was saved.')
      && a3MissingJobs === '0' && a3NullState === 'batch:false:NULL');

  const a5OutsideName = scalar(`SELECT name FROM public.vendors WHERE id='${C.vendorId}';`);
  const a5Payload = { customer_id:C.customer, job_date:'2026-11-27', status:'in_progress',
    applicator_id:USERS.applicator, vehicle_id:C.vehicle, notes:'[UNDO] R7 A5 load source snapshot', chemicals_source_aware:true };
  const a5Lines = [
    { product_id:C.liquid, quantity:4, unit:'gal', rate_per_acre:1, rate_unit:'gal', source_vendor_id:customerVendorId,
      customer_supplied:false, cost_per_unit_cents:2500, price_per_unit_cents:5000, sort_order:0, driver:'rate' },
    { product_id:C.liquid2, quantity:4, unit:'gal', rate_per_acre:1, rate_unit:'gal', source_vendor_id:C.vendorId,
      customer_supplied:true, cost_per_unit_cents:150, price_per_unit_cents:300, warehouse:WAREHOUSE_NAME, sort_order:1, driver:'rate' },
  ];
  const a5SavedJob = JSON.parse(successful(saveJobAttempt(USERS.admin, null, a5Payload, a1Fields, a5Lines,
    'field-r7-a5-save', true), 'A5 source-aware job'));
  const a5JobMoney = scalar(`SELECT string_agg(product_id::text || ':' || cost_per_unit_cents::text || ':' || price_per_unit_cents::text, ',' ORDER BY sort_order)
    FROM public.job_chemicals WHERE job_id='${a5SavedJob.job_id}';`);
  const a5LoadId = u('7f2');
  const a5LineIds = scalar(`SELECT string_agg(id::text, ',' ORDER BY sort_order) FROM public.job_chemicals WHERE job_id='${a5SavedJob.job_id}';`).split(',');
  assert.equal(a5LineIds.length, 2, 'A5 job contains the Customer and outside-vendor lines');
  psql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${C.liquid2}','${WAREHOUSE_NAME}',20,0,0)
      ON CONFLICT (product_id,location) DO UPDATE SET quantity_available=20, quantity_prebooked=0, quantity_on_order=0;`);
  const a5BeforeInventory = scalar(`SELECT string_agg(product_id::text || ':' || location || ':' || quantity_available::text, ',' ORDER BY product_id,location)
    FROM public.inventory WHERE (product_id='${C.liquid}' AND location='${MAIN}')
       OR (product_id='${C.liquid2}' AND location IN ('${MAIN}','${WAREHOUSE_NAME}'));`);
  const a5LiquidBefore = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const a5Liquid2MainBefore = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${MAIN}';`);
  const a5Liquid2WarehouseBefore = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${WAREHOUSE_NAME}';`);
  const a5Inputs = [
    cInput(C.liquid,1,{job_id:a5SavedJob.job_id,job_chemical_id:a5LineIds[0]}),
    cInput(C.liquid2,1,{job_id:a5SavedJob.job_id,job_chemical_id:a5LineIds[1]}),
  ];
  const a5Load = JSON.parse(successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({load:a5LoadId,jobs:[a5SavedJob.job_id],inputs:a5Inputs,
      key:'field-r7-a5-load',vehicle:C.vehicle,finished:10})} INTO r;`)} v:=r::text;`,
    { commit:true }), 'A5 Customer and priced outside-vendor load inputs'));
  const a5StoredBeforeRename = scalar(`SELECT string_agg(source_customer_supplied::text || ':' || source_vendor_id::text || ':' || source_vendor_name, ',' ORDER BY source_customer_supplied DESC)
    FROM public.field_load_inputs WHERE revision_id='${a5Load.current_revision_id}';`);
  const a5WarehouseSnapshot = scalar(`SELECT warehouse_id::text || ':' || stock_location FROM public.field_load_inputs
    WHERE revision_id='${a5Load.current_revision_id}' AND product_id='${C.liquid2}';`);
  const a5LiquidAfterConfirm = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid}' AND location='${MAIN}';`);
  const a5Liquid2MainAfterConfirm = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${MAIN}';`);
  const a5Liquid2WarehouseAfterConfirm = scalar(`SELECT quantity_available FROM public.inventory WHERE product_id='${C.liquid2}' AND location='${WAREHOUSE_NAME}';`);
  const a5LedgerInitialRows = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${a5LoadId}' AND transaction_type='field_load';`);
  const a5CustomerLedgerInitial = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${a5LoadId}' AND product_id='${C.liquid}' AND transaction_type='field_load';`);
  successful(attempt(USERS.admin,
    `${asUser(`SELECT public.save_vendor('${C.vendorId}'::uuid,'{"name":"[UNDO] R7 Current Supplier Name"}'::jsonb,'field-r7-a5-rename-after-load') INTO r;`)} v:=r::text;`,
    { commit:true }), 'rename outside vendor after load confirmation');
  const a5CurrentName = scalar(`SELECT name FROM public.vendors WHERE id='${C.vendorId}';`);
  const a5FieldLoadRead = successful(attempt(USERS.applicator,
    `${asUser(`SELECT public.get_field_load('${a5LoadId}'::uuid) INTO r; v:=r::text;`)} v:=COALESCE(v,r::text);`), 'A5 get_field_load reader');
  const a5JobLoadsRead = successful(attempt(USERS.applicator,
    `${asUser(`SELECT public.get_job_field_loads('${a5SavedJob.job_id}'::uuid) INTO r; v:=r::text;`)} v:=r::text;`), 'A5 get_job_field_loads reader');
  const a5MixableRead = successful(attempt(USERS.rep,
    `${asUser(`SELECT jsonb_build_object('latest_mix',latest_mix) INTO r FROM public.get_mixable_jobs() WHERE job_id='${a5SavedJob.job_id}';`)} v:=r::text;`), 'A5 get_mixable_jobs reader');
  const a5CrewRead = successful(attempt(USERS.applicator,
    `${asUser(`SELECT to_jsonb(string_agg(source_vendor_id::text || ':' || source_label, ',' ORDER BY sort_order)) INTO r
       FROM public.job_chemicals_crew WHERE job_id='${a5SavedJob.job_id}';`)} v:=r::text;`), 'A5 job_chemicals_crew reader');
  const a5StoredAfterRename = scalar(`SELECT string_agg(source_customer_supplied::text || ':' || source_vendor_id::text || ':' || source_vendor_name, ',' ORDER BY source_customer_supplied DESC)
    FROM public.field_load_inputs WHERE revision_id='${a5Load.current_revision_id}';`);
  const a5SnapshotReaders = [a5FieldLoadRead,a5JobLoadsRead,a5MixableRead];
  const a5SnapshotPass = a5SnapshotReaders.every((x) => x.includes(customerVendorId) && x.includes(C.vendorId)
    && x.includes('(customer)') && x.includes(a5OutsideName) && !x.includes(a5CurrentName));
  const a5CrewPass = a5CrewRead.includes(customerVendorId) && a5CrewRead.includes(C.vendorId)
    && a5CrewRead.includes('(customer)') && a5CrewRead.includes(a5CurrentName);
  const a5SourcePass = a5StoredBeforeRename.includes(`true:${customerVendorId}:Customer`)
    && a5StoredBeforeRename.includes(`false:${C.vendorId}:${a5OutsideName}`)
    && a5StoredAfterRename === a5StoredBeforeRename;
  const a5ChangedVersion = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT public.job_edit_version('${a5SavedJob.job_id}'::uuid) INTO r;`)} v:=r::text;`), 'A5 pre-correction job version'));
  const a5ChangedLines = [
    { ...a5Lines[0], customer_supplied:false, cost_per_unit_cents:2500, price_per_unit_cents:5000 },
    { ...a5Lines[1], source_vendor_id:customerVendorId, customer_supplied:false },
  ];
  successful(saveJobAttempt(USERS.admin, a5SavedJob.job_id,
    { ...a5Payload, expected_version:a5ChangedVersion }, a1Fields, a5ChangedLines, 'field-r7-a5-source-flip', true),
    'A5 change current job source from outside vendor to Customer');
  const a5CorrectLineIds = scalar(`SELECT string_agg(id::text, ',' ORDER BY sort_order) FROM public.job_chemicals WHERE job_id='${a5SavedJob.job_id}';`).split(',');
  const a5CorrectRevision = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT ${callCorrect(a5LoadId, a5Load.current_revision_id, [
      cInput(C.liquid,0,{job_id:a5SavedJob.job_id,job_chemical_id:a5CorrectLineIds[0]}),
      cInput(C.liquid2,0,{job_id:a5SavedJob.job_id,rate_per_acre:1,rate_unit:'gal'}),
    ], 'field-r7-a5-correct-zero', 'correct after the job source changed')} INTO r;`)} v:=r::text;`,
    { commit:true }), 'A5 correction uses the prior source snapshot after job line rewrite'));
  const a5StoredAfterCorrection = scalar(`SELECT string_agg(source_customer_supplied::text || ':' || source_vendor_id::text || ':' || source_vendor_name, ',' ORDER BY source_customer_supplied DESC)
    FROM public.field_load_inputs WHERE revision_id='${a5CorrectRevision.current_revision_id}';`);
  const a5CorrectedWarehouseSnapshot = scalar(`SELECT warehouse_id::text || ':' || stock_location FROM public.field_load_inputs
    WHERE revision_id='${a5CorrectRevision.current_revision_id}' AND product_id='${C.liquid2}';`);
  const a5AfterInventory = scalar(`SELECT string_agg(product_id::text || ':' || location || ':' || quantity_available::text, ',' ORDER BY product_id,location)
    FROM public.inventory WHERE (product_id='${C.liquid}' AND location='${MAIN}')
       OR (product_id='${C.liquid2}' AND location IN ('${MAIN}','${WAREHOUSE_NAME}'));`);
  const a5LedgerAfterCorrection = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${a5LoadId}' AND transaction_type='field_load';`);
  const a5CustomerLedgerAfter = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${a5LoadId}' AND product_id='${C.liquid}' AND transaction_type='field_load';`);
  const a5OutsideLedgerDirections = scalar(`SELECT count(*) FILTER (WHERE from_location='${MAIN}')::text || ':' || count(*) FILTER (WHERE to_location='${MAIN}')::text
    FROM public.inventory_transactions WHERE field_load_id='${a5LoadId}' AND product_id='${C.liquid2}' AND transaction_type='field_load';`);
  const a5OutsideWarehouseDirections = scalar(`SELECT count(*) FILTER (WHERE from_location='${WAREHOUSE_NAME}')::text || ':' || count(*) FILTER (WHERE to_location='${WAREHOUSE_NAME}')::text
    FROM public.inventory_transactions WHERE field_load_id='${a5LoadId}' AND product_id='${C.liquid2}' AND transaction_type='field_load';`);
  const a5CorrectionSourcePass = a5StoredAfterCorrection.includes(`true:${customerVendorId}:Customer`)
    && a5StoredAfterCorrection.includes(`false:${C.vendorId}:${a5OutsideName}`)
    && !a5StoredAfterCorrection.includes(a5CurrentName);
  recordCase('A5', 'A5. Loads',
    'Customer line saves at $0 and leaves CRX stock unchanged; outside-vendor normal-sale line saves priced and draws one gallon from its selected CRX warehouse. A correction that omits the line ID still uses the confirmed source and warehouse snapshot after the job line changes to Customer, crediting that warehouse back.',
    `job_money=${a5JobMoney}; sources=${a5StoredBeforeRename}; warehouse_snapshot=${a5WarehouseSnapshot}->${a5CorrectedWarehouseSnapshot}; confirm_stock=${a5LiquidBefore}->${a5LiquidAfterConfirm},${a5Liquid2MainBefore}->${a5Liquid2MainAfterConfirm},warehouse=${a5Liquid2WarehouseBefore}->${a5Liquid2WarehouseAfterConfirm}; correction_sources=${a5StoredAfterCorrection}; final=${a5BeforeInventory}->${a5AfterInventory}; ledger_rows=${a5LedgerInitialRows}->${a5LedgerAfterCorrection}; customer_rows=${a5CustomerLedgerInitial}/${a5CustomerLedgerAfter}; outside_directions=${a5OutsideLedgerDirections}; warehouse_directions=${a5OutsideWarehouseDirections}; readers=${a5SnapshotPass}; crew_current_name=${a5CrewPass}`,
    a5SourcePass && a5SnapshotReaders.every((x) => x.includes(a5OutsideName) && !x.includes(a5CurrentName))
      && a5CrewPass && Number(a5LiquidAfterConfirm) === Number(a5LiquidBefore)
      && Number(a5Liquid2MainAfterConfirm) === Number(a5Liquid2MainBefore)
      && Number(a5Liquid2WarehouseAfterConfirm) === Number(a5Liquid2WarehouseBefore) - 1
      && a5WarehouseSnapshot === `${C.warehouseId}:${WAREHOUSE_NAME}`
      && a5CorrectedWarehouseSnapshot === a5WarehouseSnapshot
      && a5JobMoney.includes(`${C.liquid}:0:0`) && a5JobMoney.includes(`${C.liquid2}:150:300`)
      && a5CorrectionSourcePass && a5BeforeInventory === a5AfterInventory
      && a5LedgerInitialRows === '1' && a5LedgerAfterCorrection === '2'
      && a5CustomerLedgerInitial === '0' && a5CustomerLedgerAfter === '0'
      && a5OutsideLedgerDirections === '0:0' && a5OutsideWarehouseDirections === '1:1');

  // Codex P2 (717dfd3cf): an unlinked correction whose rate matches one snapshot and whose warehouse matches
  // another keeps the rate-matched source; it never silently switches to the warehouse-matched one.
  const p2Payload = { ...a5Payload, notes:'[UNDO] Codex P2 correction snapshot set' };
  const p2Lines = [
    { ...a5Lines[1], rate_per_acre:1, warehouse:undefined, sort_order:0 },
    { ...a5Lines[0], product_id:C.liquid2, rate_per_acre:2, quantity:8, warehouse:WAREHOUSE_NAME, sort_order:1 },
  ].map((line) => JSON.parse(JSON.stringify(line)));
  const p2Job = JSON.parse(successful(saveJobAttempt(USERS.admin, null, p2Payload, a1Fields, p2Lines,
    'field-p2-save', true), 'P2 two same-product lines'));
  const p2LineIds = scalar(`SELECT string_agg(id::text, ',' ORDER BY sort_order) FROM public.job_chemicals WHERE job_id='${p2Job.job_id}';`).split(',');
  const p2Stock = () => scalar(`SELECT string_agg(location || '=' || quantity_available::text, ',' ORDER BY location)
    FROM public.inventory WHERE product_id='${C.liquid2}' AND location IN ('${MAIN}','${WAREHOUSE_NAME}');`);
  const p2Before = p2Stock();
  const p2Load = JSON.parse(successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({load:u('7f3'),jobs:[p2Job.job_id],inputs:[
      cInput(C.liquid2,1,{job_id:p2Job.job_id,job_chemical_id:p2LineIds[0]}),
      cInput(C.liquid2,1,{job_id:p2Job.job_id,job_chemical_id:p2LineIds[1]}),
    ],key:'field-p2-load',finished:10})} INTO r;`)} v:=r::text;`, { commit:true }), 'P2 load draws Main and proof warehouse'));
  const p2Snapshots = scalar(`SELECT string_agg(rate_per_acre::text || ':' || source_customer_supplied::text || '@' || COALESCE(warehouse_id::text,'none'), ',' ORDER BY rate_per_acre)
    FROM public.field_load_inputs WHERE revision_id='${p2Load.current_revision_id}';`);
  const p2AfterConfirm = p2Stock();
  const p2Correct = JSON.parse(successful(attempt(USERS.admin,
    `${asUser(`SELECT ${callCorrect(u('7f3'), p2Load.current_revision_id, [
      cInput(C.liquid2,1,{job_id:p2Job.job_id,rate_per_acre:1,rate_unit:'gal',warehouse_id:C.warehouseId}),
    ], 'field-p2-correct', 'keep only the rate-1 line')} INTO r;`)} v:=r::text;`, { commit:true }), 'P2 unlinked correction'));
  const p2Corrected = scalar(`SELECT string_agg(rate_per_acre::text || ':' || source_customer_supplied::text, ',')
    FROM public.field_load_inputs WHERE revision_id='${p2Correct.current_revision_id}';`);
  const p2After = p2Stock();
  const p2Qty = (str, loc) => Number(str.split(',').find((x) => x.startsWith(`${loc}=`))?.split('=')[1]);
  recordCase('P2-correction-snapshot-set', 'an unlinked correction keeps the snapshot its rate matched',
    'one product loaded twice: rate 1 from CRX stock, rate 2 Customer-supplied tied to the proof warehouse. Correcting to only the rate-1 line while naming the proof warehouse keeps the CRX source, so one gallon stays drawn from CRX stock (no credit without a matching draw)',
    `snapshots=${p2Snapshots}; stock=${p2Before} -> ${p2AfterConfirm} -> ${p2After}; corrected=${p2Corrected}`,
    p2Snapshots.includes(`2:true@${C.warehouseId}`) && p2Corrected === '1:false'
      && p2Qty(p2After, MAIN) + p2Qty(p2After, WAREHOUSE_NAME) === p2Qty(p2Before, MAIN) + p2Qty(p2Before, WAREHOUSE_NAME) - 1);

  // Taha MED 4 (d214b3336): two rate-matched snapshots plus a Customer snapshot at the named warehouse.
  // The warehouse step narrows only the rate-matched set, so the correction is refused as ambiguous
  // instead of switching to the Customer source.
  const p4Lines = [
    { ...a5Lines[1], rate_per_acre:1, warehouse:undefined, sort_order:0 },
    { ...a5Lines[1], rate_per_acre:1, warehouse:undefined, sort_order:1 },
    { ...a5Lines[0], product_id:C.liquid2, rate_per_acre:2, quantity:8, warehouse:WAREHOUSE_NAME, sort_order:2 },
  ].map((line) => JSON.parse(JSON.stringify(line)));
  const p4Job = JSON.parse(successful(saveJobAttempt(USERS.admin, null,
    { ...a5Payload, notes:'[UNDO] Taha MED 4 rate-matched pair' }, a1Fields, p4Lines, 'field-p4-save', true), 'P4 job'));
  const p4LineIds = scalar(`SELECT string_agg(id::text, ',' ORDER BY sort_order) FROM public.job_chemicals WHERE job_id='${p4Job.job_id}';`).split(',');
  const p4Load = JSON.parse(successful(attempt(USERS.applicator,
    `${asUser(`SELECT ${callConfirm({load:u('7f4'),jobs:[p4Job.job_id],inputs:p4LineIds.map((id) =>
      cInput(C.liquid2,1,{job_id:p4Job.job_id,job_chemical_id:id})),key:'field-p4-load',finished:10})} INTO r;`)} v:=r::text;`,
    { commit:true }), 'P4 load'));
  const p4Snapshots = scalar(`SELECT string_agg(rate_per_acre::text || ':' || source_customer_supplied::text || '@' || COALESCE(warehouse_id::text,'none'), ',' ORDER BY rate_per_acre, source_customer_supplied)
    FROM public.field_load_inputs WHERE revision_id='${p4Load.current_revision_id}';`);
  const p4StockBefore = p2Stock();
  const p4Refusal = refused(attempt(USERS.admin,
    `${asUser(`SELECT ${callCorrect(u('7f4'), p4Load.current_revision_id, [
      cInput(C.liquid2,1,{rate_per_acre:1,rate_unit:'gal',warehouse_id:C.warehouseId}),
    ], 'field-p4-correct', 'one rate-1 line at the Customer warehouse')} INTO r;`)} v:=r::text;`, { commit:true }),
    'P4 correction', 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS');
  const p4Revision = scalar(`SELECT current_revision_id FROM public.field_loads WHERE id='${u('7f4')}';`);
  const p4StockAfter = p2Stock();
  recordCase('P4-correction-rate-then-warehouse', 'a named warehouse never widens an unlinked correction past its rate',
    'two rate-1 CRX snapshots and one rate-2 Customer snapshot at the proof warehouse; an unlinked rate-1 correction naming that warehouse is refused as ambiguous, with no new revision and no stock change',
    `snapshots=${p4Snapshots}; refusal=${p4Refusal.slice(0, 120)}; revision_unchanged=${p4Revision === p4Load.current_revision_id}; stock=${p4StockBefore} -> ${p4StockAfter}`,
    p4Snapshots.includes(`2:true@${C.warehouseId}`) && p4Refusal.includes('FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS')
      && p4Revision === p4Load.current_revision_id && p4StockAfter === p4StockBefore);

  const hashLine = `sha256  ${HASH}  ${CANDIDATE}\n`;
  writeFileSync(path.join(PROOF_DIR, 'migration.sha256'), hashLine, 'utf8');
  writeFileSync(path.join(PROOF_DIR, 'baseline-chain.txt'), `Baseline (a): current staging at ${STAGING_REF}@${stagingCommit}. Baseline (b): production plus pending staging migrations in release order. The harness reconstructs both from the same production baseline and migration files, so the file sets are identical. This worktree lacks ${stagingTail.length} staging-only migrations from origin/staging; the proof applies those exact blobs in timestamp order, then applies this unchanged candidate as if it had the later delivery stamp.\n\n${baselineFiles.join('\n')}\n`, 'utf8');
  for (const item of CASES) {
    const md = `# Case ${String(item.number).padStart(2, '0')}: ${item.name}\n\n| Expected | Observed | Result |\n|---|---|---|\n| ${item.expected.replaceAll('|','\\|')} | ${item.observed.replaceAll('|','\\|')} | ${item.pass ? 'PASS' : 'FAIL'} |\n`;
    writeFileSync(path.join(PROOF_DIR, `case-${String(item.number).padStart(2, '0')}.md`), md, 'utf8');
  }
  say(`FIELD_LOADS_PROOF_PASS cases=${CASES.length} sha256=${HASH}`);
} catch (error) {
  say(`FIELD_LOADS_PROOF_FAIL ${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  try { removeContainer(); } catch (error) { say(`CONTAINER_CLEANUP_FAIL ${error?.message ?? error}`); process.exitCode = 1; }
  try {
    writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`, 'utf8');
    writeFileSync(path.join(PROOF_DIR, 'expected-vs-observed.md'), `# Field loads and stock proof results\n\n| Case | Expected | Observed | Result |\n|---|---|---|---|\n${CASES.map((x) => `| ${x.number} ${x.name} | ${x.expected.replaceAll('|','\\|')} | ${x.observed.replaceAll('|','\\|')} | ${x.pass ? 'PASS' : 'FAIL'} |`).join('\n')}\n`, 'utf8');
  } catch (error) { console.error(`proof output write failed: ${error?.message ?? error}`); process.exitCode = 1; }
}
