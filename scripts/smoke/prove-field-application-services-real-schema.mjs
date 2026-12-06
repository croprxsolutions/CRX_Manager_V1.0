#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270417170000_field_application_services (slice 2.3).
 * Builds the schema from the checked-in baseline plus every earlier migration (no remote
 * database), seeds fixtures, runs every case BEFORE the candidate (each rule must fail there), applies
 * the candidate, and runs every case again (each must pass). Set F23_REUSE=1 with
 * UNDO_PATHS_CONTAINER=<name> to reuse an already-built container (it is then left running).
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  asUser, attempt, buildContainer, docker, id, NAME, psql, refuse, removeContainer, ROOT, scalar, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270417170000_field_application_services.sql';
const REUSE = process.env.F23_REUSE === '1';
const SQL = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');

const u = (n) => id(n);
const X = {
  inactive: u('a5'), deniedRep: u('a9'), grower1: u('c1'), grower2: u('c2'), vendorOut: u('c3'), vendorArchived: u('c4'),
  rig1: u('c5'), rig2: u('c6'), rigInactive: u('c7'), svcBilled: u('c8'), svcNoRig: u('c9'), svcInactiveRig: u('ca'),
  fieldA: u('cb'), fieldB: u('cc'), jobOld: u('d1'), jobCancelled: u('d2'), jobShared: u('d3'),
  rec1: u('e1'), rec2: u('e2'), load1: u('f1'), load2: u('f2'), rev1: u('f3'), rev2: u('f4'),
  jobLegacy: u('d4'), rec3: u('e3'), load3: u('f5'), rev3: u('f6'),
  fieldC: u('cd'), jobBatch: u('d5'), rec4: u('e4'), rec5: u('e5'), rec6: u('e6'),
  rf4: u('e7'), rf5: u('e8'), rf6: u('e9'), load4: u('f7'), rev4: u('f8'),
  grower3: u('c0'), jobParent: u('d6'), rec7: u('ea'), svcRetired: u('cf'),
};
const PRODUCT_X = `'${u('b1')}'::uuid`;
const PRODUCT_Z = `'${u('b2')}'::uuid`;
const CUSTOMER_VENDOR = '(SELECT id FROM public.vendors WHERE is_customer_source)';

function seedFixtures() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${X.inactive}', 'f23-inactive@example.invalid', '{"full_name":"[F23] Inactive","role":"applicator"}'::jsonb),
    ('${X.deniedRep}', 'f23-denied-rep@example.invalid', '{"full_name":"[F23] Jobs Denied Rep","role":"sales_rep"}'::jsonb);`);
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET is_active = false WHERE id = '${X.inactive}';
    UPDATE public.profiles SET role = 'sales_rep', denied_pages = ARRAY['jobs'] WHERE id = '${X.deniedRep}';
  COMMIT;`);
  psql(`BEGIN;
  INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, is_active) VALUES
    (${PRODUCT_X}, '[F23] Product X', 'liquid', 'Gal', 'Gal', 'Gal', true),
    (${PRODUCT_Z}, '[F23] Product Z', 'liquid', 'Gal', 'Gal', 'Gal', true);
  INSERT INTO public.customers (id, farm_name) VALUES ('${X.grower1}', '[F23] Grower 1'), ('${X.grower2}', '[F23] Grower 2');
  INSERT INTO public.vendors (id, name) VALUES ('${X.vendorOut}', '[F23] Custom Air LLC'), ('${X.vendorArchived}', '[F23] Gone Vendor');
  UPDATE public.vendors SET deleted_at = now() WHERE id = '${X.vendorArchived}';
  INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES
    ('${X.rig1}', '[F23] Rig 1', 'ground', 'active'), ('${X.rig2}', '[F23] Rig 2', 'ground', 'active'),
    ('${X.rigInactive}', '[F23] Old Rig', 'ground', 'inactive');
  INSERT INTO public.application_services (id, name, vehicle_id, default_rate_per_acre_cents, is_active, sort_order) VALUES
    ('${X.svcBilled}', '[F23] Our sprayer', '${X.rig1}', 700, true, 1),
    ('${X.svcNoRig}', '[F23] Side-dress bar', NULL, 300, true, 2),
    ('${X.svcInactiveRig}', '[F23] Old rig service', '${X.rigInactive}', 300, true, 3),
    ('${X.svcRetired}', '[F23] Retired service', '${X.rig2}', 300, false, 4);
  INSERT INTO public.fields (id, customer_id, field_name) VALUES
    ('${X.fieldA}', '${X.grower1}', '[F23] Field A'), ('${X.fieldB}', '${X.grower1}', '[F23] Field B');
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, application_service_id) VALUES
    ('${X.jobOld}', 'F23-1001', '${X.grower1}', '2027-04-12', 2027, 'in_progress', '${X.svcBilled}'),
    ('${X.jobCancelled}', 'F23-1002', '${X.grower2}', '2027-04-12', 2027, 'cancelled', '${X.svcBilled}'),
    ('${X.jobShared}', 'F23-1003', '${X.grower2}', '2027-04-12', 2027, 'in_progress', NULL);
  INSERT INTO public.job_applied_records (id, job_id, application_date) VALUES
    ('${X.rec1}', '${X.jobOld}', '2027-04-12'), ('${X.rec2}', '${X.jobCancelled}', '2027-04-12');
  INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES
    ('${X.rec1}', '${X.fieldA}', 49), ('${X.rec1}', '${X.fieldB}', 0), ('${X.rec2}', '${X.fieldA}', 10);
  INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, confirmed_at, finished_gallons,
      water_gallons, confirmation_fingerprint) VALUES
    ('${X.load1}', '${X.rig1}', 'Mixer', '${USERS.admin}', '2027-04-12 15:00+00', 3480, 3412, 'f23-1'),
    ('${X.load2}', '${X.rig1}', 'Mixer', '${USERS.admin}', '2027-05-01 15:00+00', 3480, 3412, 'f23-2');
  INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) VALUES
    ('${X.rev1}', '${X.load1}', 1, 'confirm', '${USERS.admin}'), ('${X.rev2}', '${X.load2}', 1, 'confirm', '${USERS.admin}');
  UPDATE public.field_loads SET current_revision_id = '${X.rev1}' WHERE id = '${X.load1}';
  UPDATE public.field_loads SET current_revision_id = '${X.rev2}' WHERE id = '${X.load2}';
  INSERT INTO public.field_load_jobs (load_id, job_id) VALUES
    ('${X.load1}', '${X.jobOld}'), ('${X.load1}', '${X.jobShared}'), ('${X.load2}', '${X.jobOld}');
  INSERT INTO public.field_load_inputs (load_id, revision_id, product_id, product_name, input_amount, input_unit,
      stock_amount, source_customer_supplied, source_vendor_id, source_vendor_name, is_carried_in) VALUES
    ('${X.load1}', '${X.rev1}', ${PRODUCT_X}, 'X', 58, 'gal', 58, false, NULL, NULL, false),
    ('${X.load1}', '${X.rev1}', ${PRODUCT_Z}, 'Z', 10, 'gal', 10, false, '${X.vendorOut}', '[F23] Custom Air LLC', false),
    ('${X.load1}', '${X.rev1}', ${PRODUCT_Z}, 'Z', 3, 'gal', 3, false, '${X.vendorOut}', '[F23] Custom Air (old name)', false),
    ('${X.load1}', '${X.rev1}', ${PRODUCT_X}, 'X', 5, 'gal', 5, false, NULL, NULL, true),
    ('${X.load2}', '${X.rev2}', ${PRODUCT_X}, 'X', 40, 'gal', 40, false, NULL, NULL, false);
  -- Sol early #12/#17: a legacy job with no stored season, on a load it shares only with a cancelled job.
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status) VALUES
    ('${X.jobLegacy}', 'F23-1004', '${X.grower2}', '2027-04-20', 2027, 'in_progress');
  INSERT INTO public.job_applied_records (id, job_id, application_date) VALUES ('${X.rec3}', '${X.jobLegacy}', '2027-04-20');
  INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ('${X.rec3}', '${X.fieldB}', 7);
  INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, confirmed_at, finished_gallons,
      water_gallons, confirmation_fingerprint) VALUES
    ('${X.load3}', '${X.rig1}', 'Mixer', '${USERS.admin}', '2027-04-20 15:00+00', 3480, 3412, 'f23-3');
  INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) VALUES
    ('${X.rev3}', '${X.load3}', 1, 'confirm', '${USERS.admin}');
  UPDATE public.field_loads SET current_revision_id = '${X.rev3}' WHERE id = '${X.load3}';
  INSERT INTO public.field_load_jobs (load_id, job_id) VALUES ('${X.load3}', '${X.jobLegacy}'), ('${X.load3}', '${X.jobCancelled}');
  INSERT INTO public.field_load_inputs (load_id, revision_id, product_id, product_name, input_amount, input_unit,
      stock_amount, source_customer_supplied, source_vendor_id, source_vendor_name, is_carried_in) VALUES
    ('${X.load3}', '${X.rev3}', ${PRODUCT_X}, 'X', 4, 'gal', 4, false, NULL, NULL, false);
  CREATE SCHEMA IF NOT EXISTS f23;
  CREATE TABLE f23.before (job_id uuid PRIMARY KEY, updated_at timestamptz NOT NULL);
  INSERT INTO f23.before SELECT id, updated_at FROM public.jobs;
  COMMIT;`);
  // Older jobs can carry no season; the save path always stamps one, so clear it with triggers off.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.jobs SET season = NULL WHERE id = '${X.jobLegacy}'; COMMIT;`);
  // 2.2 batch-path passes on their own load (triggers off; 2.2's own proof covers its pass writers): a kept pass
  // sprayed on 04-15 but dated 04-01, a pass the office removed in review, and a note-only pass with no field.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
  INSERT INTO public.fields (id, customer_id, field_name) VALUES ('${X.fieldC}', '${X.grower2}', '[F23] Field C');
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, stock_path, carrier_rate_gpa) VALUES
    ('${X.jobBatch}', 'F23-1005', '${X.grower2}', '2027-04-01', 2027, 'in_progress', 'batch', 20);
  INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, confirmed_at, finished_gallons,
      water_gallons, carried_in_gallons, confirmation_fingerprint) VALUES
    ('${X.load4}', '${X.rig1}', 'Mixer', '${USERS.admin}', '2027-04-15 15:00+00', 3480, 3412, 0, 'f23-4');
  INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) VALUES
    ('${X.rev4}', '${X.load4}', 1, 'confirm', '${USERS.admin}');
  UPDATE public.field_loads SET current_revision_id = '${X.rev4}' WHERE id = '${X.load4}';
  INSERT INTO public.field_load_jobs (load_id, job_id) VALUES ('${X.load4}', '${X.jobBatch}');
  INSERT INTO public.field_load_inputs (load_id, revision_id, product_id, product_name, input_amount, input_unit,
      stock_amount, source_customer_supplied, source_vendor_id, source_vendor_name, is_carried_in) VALUES
    ('${X.load4}', '${X.rev4}', ${PRODUCT_X}, 'X', 58, 'gal', 58, false, NULL, NULL, false);
  INSERT INTO public.job_applied_records (id, job_id, application_date, spray_date, start_at, carrier_rate_gpa, applied_acres,
      review_decision, review_by, review_at) VALUES
    ('${X.rec4}', '${X.jobBatch}', '2027-04-01', '2027-04-15', '2027-04-15 14:00+00', 20, 49, NULL, NULL, NULL),
    ('${X.rec5}', '${X.jobBatch}', '2027-04-15', '2027-04-15', '2027-04-15 16:00+00', 20, 12, 'removed', '${USERS.admin}', now()),
    ('${X.rec6}', '${X.jobBatch}', '2027-04-16', '2027-04-16', '2027-04-16 14:00+00', 20, 0, NULL, NULL, NULL);
  INSERT INTO public.job_applied_record_fields (id, application_record_id, field_id, applied_acres, extra_field_note) VALUES
    ('${X.rf4}', '${X.rec4}', '${X.fieldC}', 49, NULL), ('${X.rf5}', '${X.rec5}', '${X.fieldC}', 12, NULL),
    ('${X.rf6}', '${X.rec6}', NULL, 0, 'Ditch by the road');
  INSERT INTO public.job_applied_record_segments (record_field_id, load_id, sprayed_revision_id, applied_acres) VALUES
    ('${X.rf4}', '${X.load4}', '${X.rev4}', 49), ('${X.rf5}', '${X.load4}', '${X.rev4}', 12);
  -- An older entry that stored its acres on the record only, with no per-field rows.
  INSERT INTO public.customers (id, farm_name) VALUES ('${X.grower3}', '[F23] Grower 3');
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status) VALUES
    ('${X.jobParent}', 'F23-1006', '${X.grower3}', '2027-04-22', 2027, 'completed');
  INSERT INTO public.job_applied_records (id, job_id, application_date, applied_acres) VALUES ('${X.rec7}', '${X.jobParent}', '2027-04-22', 40);
  COMMIT;`);
}

const save = (args) => `r := public.admin_save_application_service(${args});`;
const base = (service, name, key) => `p_service_id => ${service}, p_name => '${name}', p_default_rate_per_acre_cents => 500,
  p_cost_per_acre_cents => NULL, p_is_active => true, p_sort_order => 9, p_vehicle_id => NULL, p_idempotency_key => '${key}'`;
// The save refuses "not billed" until the fee change (Mason 2026-12-06); cases that need such a service set it as the owner.
const unbill = (svc) => `UPDATE public.application_services SET bills_customer = false WHERE id = ${svc};`;
// Runs a write as the database owner with the signed-in identity (what a SECURITY DEFINER RPC does); t gets the refusal or 'NOT REFUSED'.
const asDefiner = (stmt) => `BEGIN ${stmt} t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END;`;
const expect = (cond, msg) => `IF (${cond}) IS NOT TRUE THEN RAISE EXCEPTION 'CASE_FAILED: %', ${msg}; END IF;`;
const newJob = (job, service, vehicle = 'NULL') => `INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status,
  application_service_id, vehicle_id) VALUES ('${job}', 'F23-' || left('${job}', 4) || right('${job}', 4), '${X.grower1}', '2027-04-12', 2027,
  'in_progress', ${service}, ${vehicle});`;

// expect: 'ok' (result must be ok|...) or a regex the error must match. `regression` cases must pass before too.
const CASES = [
  { name: 'R1 new service bills the customer by default', uid: USERS.admin, body: `
    ${asUser(save(base('NULL', '[F23] New', 'f23-r1')))}
    SELECT bills_customer::text INTO v FROM public.application_services WHERE id = (r->>'service_id')::uuid;
    ${expect("v = 'true' AND r->>'bills_customer' = 'true'", 'v')}` },
  { name: 'R2 null flag keeps the saved flag (Taha #2751)', uid: USERS.admin, body: `
    ${asUser(save(base('NULL', '[F23] Unbilled', 'f23-r2a')))}
    u := (r->>'service_id')::uuid;
    ${unbill('u')}
    ${asUser(save(base('u', '[F23] Unbilled renamed', 'f23-r2b') + ', p_bills_customer => NULL'))}
    SELECT bills_customer::text INTO v FROM public.application_services WHERE id = u;
    ${expect("v = 'false'", 'v')}
    ${asUser(save(base('u', '[F23] Unbilled renamed', 'f23-r2c') + ', p_bills_customer => true'))}
    SELECT bills_customer::text INTO v FROM public.application_services WHERE id = u;
    ${expect("v = 'true'", 'v')}` },
  { name: 'R3 outside company set, kept, cleared; set+clear refused', uid: USERS.admin, body: `
    ${asUser(save(base('NULL', '[F23] Custom', 'f23-r3a') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    u := (r->>'service_id')::uuid;
    ${asUser(save(base('u', '[F23] Custom 2', 'f23-r3b') + ', p_outside_vendor_id => NULL, p_clear_outside_vendor => false'))}
    SELECT outside_vendor_id::text INTO v FROM public.application_services WHERE id = u;
    ${expect(`v = '${X.vendorOut}'`, 'v')}
    ${asUser(save(base('u', '[F23] Custom 2', 'f23-r3c') + ', p_outside_vendor_id => NULL, p_clear_outside_vendor => true'))}
    SELECT coalesce(outside_vendor_id::text, '<none>') INTO v FROM public.application_services WHERE id = u;
    ${expect("v = '<none>'", 'v')}
    ${refuse(save(base('u', '[F23] Custom 2', 'f23-r3d') + `, p_outside_vendor_id => '${X.vendorOut}', p_clear_outside_vendor => true`))}
    ${expect("t LIKE 'OUTSIDE_VENDOR_CONFLICT%'", 't')}` },
  { name: 'R4 archived or Customer-source vendor refused as a new choice', uid: USERS.admin, body: `
    ${refuse(save(base('NULL', '[F23] Bad', 'f23-r4a') + `, p_outside_vendor_id => '${X.vendorArchived}'`))}
    ${expect("t LIKE 'OUTSIDE_VENDOR_INVALID%'", 't')}
    ${refuse(save(base('NULL', '[F23] Bad', 'f23-r4b') + `, p_outside_vendor_id => ${CUSTOMER_VENDOR}`))}
    ${expect("t LIKE 'OUTSIDE_VENDOR_INVALID%'", 't')}
    ${refuse(save(base('NULL', '[F23] Bad', 'f23-r4c') + `, p_outside_vendor_id => '${u('999')}'`))}
    ${expect("t LIKE 'OUTSIDE_VENDOR_INVALID%'", 't')}` },
  { name: 'R5 a kept company that was later archived does not block an edit', uid: USERS.admin, body: `
    ${asUser(save(base('NULL', '[F23] Keep', 'f23-r5a') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    u := (r->>'service_id')::uuid;
    UPDATE public.vendors SET deleted_at = now() WHERE id = '${X.vendorOut}';
    ${asUser(save(base('u', '[F23] Keep renamed', 'f23-r5b') + ', p_bills_customer => true'))}
    SELECT outside_vendor_id::text || '/' || bills_customer::text INTO v FROM public.application_services WHERE id = u;
    ${expect(`v = '${X.vendorOut}/true'`, 'v')}` },
  { name: 'R6 sales rep and applicator cannot save billing settings', uid: USERS.rep, body: `
    ${refuse(save(base('NULL', '[F23] Rep', 'f23-r6a') + ', p_bills_customer => false'))}
    ${expect("t LIKE 'INSUFFICIENT_ROLE%'", 't')}
    ${signIn(USERS.applicator)}
    ${refuse(save(base(`'${X.svcBilled}'`, '[F23] App', 'f23-r6b') + ', p_bills_customer => false'))}
    ${expect("t LIKE 'INSUFFICIENT_ROLE%'", 't')}` },
  { name: 'R7 no direct browser write to the billing columns, even for an admin', uid: USERS.admin, body: `
    ${refuse(`UPDATE public.application_services SET bills_customer = false WHERE id = '${X.svcBilled}';`)}
    ${expect("t LIKE 'permission denied%'", 't')}
    ${refuse(`UPDATE public.application_services SET outside_vendor_id = '${X.vendorOut}' WHERE id = '${X.svcBilled}';`)}
    ${expect("t LIKE 'permission denied%'", 't')}
    ${refuse(`UPDATE public.jobs SET application_service_bills_customer = false WHERE id = '${X.jobOld}';`)}
    ${expect("t LIKE 'permission denied%'", 't')}
    ${asUser(`SELECT count(*) INTO n FROM public.application_services WHERE bills_customer;`)}
    ${expect('n >= 3', 'n')}` },
  { name: 'R8 a job copies its service flag and company when the service is picked', uid: USERS.admin, body: `
    ${asUser(save(base('NULL', '[F23] Custom applicator', 'f23-r8') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    ${unbill("(r->>'service_id')::uuid")}
    ${newJob(u('d10'), "(r->>'service_id')::uuid")}
    ${newJob(u('d11'), 'NULL')}
    SELECT string_agg(coalesce(application_service_bills_customer::text, '-') || ':' || coalesce(application_service_vendor_id::text, '-'), ',' ORDER BY id)
      INTO v FROM public.jobs WHERE id IN ('${u('d10')}', '${u('d11')}');
    ${expect(`v = 'false:${X.vendorOut},-:-'`, 'v')}` },
  { name: 'R9 a later service change never moves an old job; a new service re-copies', uid: USERS.admin, body: `
    ${newJob(u('d12'), `'${X.svcNoRig}'`)}
    ${asUser(save(base(`'${X.svcNoRig}'`, '[F23] Side-dress bar', 'f23-r9') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    ${unbill(`'${X.svcNoRig}'`)}
    SELECT application_service_bills_customer::text || ':' || coalesce(application_service_vendor_id::text, '-') INTO v FROM public.jobs WHERE id = '${u('d12')}';
    ${expect("v = 'true:-'", 'v')}
    UPDATE public.jobs SET application_service_id = '${X.svcNoRig}' WHERE id = '${X.jobOld}';
    SELECT application_service_bills_customer::text || ':' || coalesce(application_service_vendor_id::text, '-') INTO v FROM public.jobs WHERE id = '${X.jobOld}';
    ${expect(`v = 'false:${X.vendorOut}'`, 'v')}
    UPDATE public.jobs SET application_service_id = NULL WHERE id = '${X.jobOld}';
    SELECT coalesce(application_service_bills_customer::text, '-') || ':' || coalesce(application_service_vendor_id::text, '-') INTO v FROM public.jobs WHERE id = '${X.jobOld}';
    ${expect("v = '-:-'", 'v')}` },
  { name: 'R10 the job copy cannot be rewritten without changing the service', uid: USERS.admin, body: `
    UPDATE public.jobs SET application_service_bills_customer = false, application_service_vendor_id = '${X.vendorOut}' WHERE id = '${X.jobOld}';
    SELECT application_service_bills_customer::text || ':' || coalesce(application_service_vendor_id::text, '-') INTO v FROM public.jobs WHERE id = '${X.jobOld}';
    ${expect("v = 'true:-'", 'v')}` },
  { name: 'R11 the service rig fills an empty job rig only, and only an active rig', uid: USERS.admin, body: `
    ${newJob(u('d13'), `'${X.svcBilled}'`)}
    ${newJob(u('d14'), `'${X.svcBilled}'`, `'${X.rig2}'`)}
    ${newJob(u('d15'), `'${X.svcInactiveRig}'`)}
    ${newJob(u('d16'), 'NULL')}
    UPDATE public.jobs SET application_service_id = '${X.svcBilled}' WHERE id = '${u('d16')}';
    SELECT string_agg(coalesce(vehicle_id::text, '-'), ',' ORDER BY id) INTO v FROM public.jobs
     WHERE id IN ('${u('d13')}', '${u('d14')}', '${u('d15')}', '${u('d16')}');
    ${expect(`v = '${X.rig1},${X.rig2},-,${X.rig1}'`, 'v')}
    SELECT application_service_bills_customer::text INTO v FROM public.jobs WHERE id = '${u('d16')}';
    ${expect("v = 'true'", 'v')}` },
  { name: 'R12 rig carrier default: admin sets it, zero refused, a rep cannot', uid: USERS.admin, body: `
    ${asUser(`UPDATE public.vehicles SET default_carrier_gpa = 15 WHERE id = '${X.rig1}';`)}
    ${refuse(`UPDATE public.vehicles SET default_carrier_gpa = 0 WHERE id = '${X.rig1}';`)}
    ${expect("t LIKE '%vehicles_default_carrier_gpa_positive%'", 't')}
    ${refuse(`UPDATE public.vehicles SET default_carrier_gpa = 'NaN' WHERE id = '${X.rig1}';`)}
    ${expect("t LIKE '%vehicles_default_carrier_gpa_positive%'", 't')}
    ${refuse(`UPDATE public.vehicles SET default_carrier_gpa = 'Infinity' WHERE id = '${X.rig1}';`)}
    ${expect("t LIKE '%vehicles_default_carrier_gpa_positive%'", 't')}
    ${refuse(`UPDATE public.vehicles SET default_carrier_gpa = 0.0005 WHERE id = '${X.rig1}';`)}
    ${expect("t LIKE '%vehicles_default_carrier_gpa_positive%'", 't')}
    ${signIn(USERS.rep)}
    ${asUser(`UPDATE public.vehicles SET default_carrier_gpa = 20 WHERE id = '${X.rig1}';`)}
    SELECT default_carrier_gpa::text INTO v FROM public.vehicles WHERE id = '${X.rig1}';
    ${expect("v = '15'", 'v')}
    ${signIn(USERS.applicator)}
    ${asUser(`SELECT default_carrier_gpa::text INTO v FROM public.vehicles WHERE id = '${X.rig1}';`)}
    ${expect("v = '15'", 'v')}` },
  { name: 'R13 existing jobs got their service flag without an edit stamp', uid: USERS.admin, body: `
    SELECT count(*) INTO n FROM public.jobs j WHERE j.application_service_id IS NOT NULL AND j.application_service_bills_customer IS NOT TRUE;
    ${expect('n = 0', 'n')}
    SELECT count(*) INTO n FROM public.jobs j JOIN f23.before b ON b.job_id = j.id WHERE j.updated_at IS DISTINCT FROM b.updated_at;
    ${expect('n = 0', 'n')}
    SELECT count(*) INTO n FROM public.jobs WHERE id = '${X.jobOld}' AND application_service_bills_customer;
    ${expect('n = 1', 'n')}` },
  { name: 'R14 season acres: office rows, cancelled and zero-acre entries left out', uid: USERS.rep, body: `
    ${asUser('r := public.get_field_season_acres_report(2027);')}
    SELECT count(*) INTO n FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_id' IN ('${X.jobOld}', '${X.jobCancelled}');
    ${expect('n = 1', 'n')}
    SELECT e->>'grower_name' || '|' || (e->>'field_name') || '|' || (e->>'acres') || '|' || (e->>'billed_by_crx') || '|' || (e->>'application_service_name')
      INTO v FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_id' = '${X.jobOld}';
    ${expect("v = '[F23] Grower 1|[F23] Field A|49|true|[F23] Our sprayer'", 'v')}
    SELECT e->>'acres' INTO v FROM jsonb_array_elements(r->'totals_by_grower') e WHERE e->>'grower_id' = '${X.grower1}';
    ${expect("v = '49'", 'v')}
    ${asUser(`r := public.get_field_season_acres_report(2026);`)}
    ${expect("jsonb_array_length(r->'rows') = 0", 'r')}
    ${asUser(`r := public.get_field_season_acres_report(2027, '${X.svcNoRig}');`)}
    ${expect("jsonb_array_length(r->'rows') = 0", 'r')}` },
  { name: 'R15 S32 custom applicator: acres logged, billed by CRX no, outside company shown', uid: USERS.admin, body: `
    ${asUser(save(base('NULL', '[F23] Custom applicator V', 'f23-r15') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    u := (r->>'service_id')::uuid;
    ${unbill('u')}
    ${newJob(u('d17'), 'u')}
    INSERT INTO public.job_applied_records (id, job_id, application_date) VALUES ('${u('e17')}', '${u('d17')}', '2027-04-12');
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ('${u('e17')}', '${X.fieldA}', 49);
    ${asUser('r := public.get_field_season_acres_report(2027, u);')}
    ${expect("jsonb_array_length(r->'rows') = 1", 'r')}
    SELECT e->>'billed_by_crx' || '|' || (e->>'outside_vendor_name') || '|' || (e->>'acres') INTO v FROM jsonb_array_elements(r->'rows') e;
    ${expect("v = 'false|[F23] Custom Air LLC|49'", 'v')}
    SELECT e->>'acres' INTO v FROM jsonb_array_elements(r->'totals_by_service') e;
    ${expect("v = '49'", 'v')}` },
  { name: 'R16 reports are office only; anon cannot run them', uid: USERS.applicator, body: `
    ${refuse('r := public.get_field_season_acres_report(2027);')}
    ${expect("t = 'INSUFFICIENT_ROLE'", 't')}
    ${refuse('r := public.get_field_blend_report(2027);')}
    ${expect("t = 'INSUFFICIENT_ROLE'", 't')}
    ${signIn(USERS.driver)}
    ${refuse('r := public.get_field_blend_report(2027);')}
    ${expect("t = 'INSUFFICIENT_ROLE'", 't')}
    ${signIn(X.inactive)}
    ${refuse('r := public.get_field_season_acres_report(2027);')}
    ${expect("t = 'INSUFFICIENT_ROLE'", 't')}
    ${signIn(X.deniedRep)}
    ${refuse('r := public.get_field_blend_report(2027);')}
    ${expect("t = 'INSUFFICIENT_ROLE'", 't')}
    ${expect("NOT has_function_privilege('anon', 'public.get_field_season_acres_report(integer,uuid)', 'EXECUTE')"
      + " AND NOT has_function_privilege('anon', 'public.get_field_blend_report(integer,date,date)', 'EXECUTE')", "'anon'")}` },
  { name: 'R17 blend report: one row per load, product and source; shared load listed once', uid: USERS.admin, body: `
    ${asUser("r := public.get_field_blend_report(2027, '2027-04-01', '2027-04-30');")}
    SELECT string_agg((e->>'product_name') || ':' || (e->>'amount') || ':' || (e->>'sourced_from') || ':' || jsonb_array_length(e->'jobs') || ':' || (e->>'vehicle_name'), ',' ORDER BY e->>'product_name')
      INTO v FROM jsonb_array_elements(r->'rows') e WHERE e->>'load_id' IN ('${X.load1}', '${X.load2}');
    ${expect("v = 'X:58:CRX stock:2:[F23] Rig 1,Z:13:[F23] Custom Air LLC:2:[F23] Rig 1'", 'v')}
    ${asUser("r := public.get_field_blend_report(2027);")}
    SELECT count(*) INTO n FROM jsonb_array_elements(r->'rows') e WHERE e->>'load_id' IN ('${X.load1}', '${X.load2}');
    ${expect('n = 3', 'n')}
    ${refuse("r := public.get_field_blend_report(2027, '2027-05-01', '2027-04-01');")}
    ${expect("t = 'DATE_RANGE_INVALID'", 't')}` },
  { name: 'R19 a legacy job with no season counts by its date; a cancelled job is not listed on a load', uid: USERS.admin, body: `
    ${asUser('r := public.get_field_season_acres_report(2027);')}
    SELECT e->>'acres' INTO v FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_id' = '${X.jobLegacy}';
    ${expect("v = '7'", 'v')}
    ${asUser('r := public.get_field_blend_report(2027);')}
    SELECT string_agg(j->>'job_id', ',') INTO v FROM jsonb_array_elements(r->'rows') e, jsonb_array_elements(e->'jobs') j
     WHERE e->>'load_id' = '${X.load3}';
    ${expect(`v = '${X.jobLegacy}'`, 'v')}` },
  { name: 'R20 season acres from 2.2 passes: spray day, tank products, note-only kept, review-removed left out', uid: USERS.rep, body: `
    ${asUser('r := public.get_field_season_acres_report(2027);')}
    SELECT string_agg(coalesce(e->>'field_name', '-') || '|' || (e->>'application_date') || '|' || (e->>'acres') || '|' || coalesce(e->>'note', '-'),
      ',' ORDER BY e->>'application_date') INTO v FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_id' = '${X.jobBatch}';
    ${expect("v = '[F23] Field C|2027-04-15|49|-,-|2027-04-16|0|Ditch by the road'", 'v')}
    -- 58 gal in a 3480 gal tank at 20 gal/ac covers 174 ac, so 49 ac carried 16.33 gal of X.
    SELECT (p->>'product_id') || '|' || round((p->>'quantity')::numeric, 2) INTO v FROM jsonb_array_elements(r->'rows') e,
      jsonb_array_elements(e->'products') p WHERE e->>'record_id' = '${X.rec4}';
    ${expect(`v = '${u('b1')}|16.33'`, 'v')}
    SELECT e->>'acres' INTO v FROM jsonb_array_elements(r->'totals_by_grower') e WHERE e->>'grower_id' = '${X.grower2}';
    ${expect("v = '56'", 'v')}` },
  { name: 'R21 blend report lists the linked work of each load; a load with none shows an empty list', uid: USERS.admin, body: `
    ${asUser("r := public.get_field_blend_report(2027, '2027-04-01', '2027-04-30');")}
    SELECT string_agg(DISTINCT (w->>'record_id') || '|' || (w->>'spray_date') || '|' || (w->>'acres') || '|' || (w->>'field_name'), ',') INTO v
      FROM jsonb_array_elements(r->'rows') e, jsonb_array_elements(e->'work') w WHERE e->>'load_id' = '${X.load4}';
    ${expect(`v = '${X.rec4}|2027-04-15|49|[F23] Field C'`, 'v')}
    SELECT count(*) INTO n FROM jsonb_array_elements(r->'rows') e WHERE e->>'load_id' = '${X.load1}' AND e->'work' = '[]'::jsonb;
    ${expect('n = 2', 'n')}` },
  { name: 'R22 an older entry with acres only on the record is one row with no field', uid: USERS.admin, body: `
    ${asUser('r := public.get_field_season_acres_report(2027);')}
    SELECT coalesce(e->>'field_id', '-') || '|' || (e->>'acres') INTO v FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_id' = '${X.jobParent}';
    ${expect("v = '-|40'", 'v')}
    SELECT e->>'acres' INTO v FROM jsonb_array_elements(r->'totals_by_grower') e WHERE e->>'grower_id' = '${X.grower3}';
    ${expect("v = '40'", 'v')}` },
  { name: 'R23 a retired service fills no rig', uid: USERS.admin, body: `
    ${newJob(u('d18'), `'${X.svcRetired}'`)}
    SELECT coalesce(vehicle_id::text, '-') || '|' || coalesce(application_service_bills_customer::text, '-') INTO v FROM public.jobs WHERE id = '${u('d18')}';
    ${expect("v = '-|true'", 'v')}` },
  { name: 'R24 blend report leaves out a product line corrected to zero', uid: USERS.admin, body: `
    UPDATE public.field_load_inputs SET input_amount = 0 WHERE revision_id = '${X.rev3}';
    ${asUser("r := public.get_field_blend_report(2027);")}
    SELECT count(*) INTO n FROM jsonb_array_elements(r->'rows') e WHERE e->>'load_id' = '${X.load3}';
    ${expect('n = 0', 'n')}` },
  // save_job is SECURITY DEFINER: its job UPDATE runs as the owner with the caller's identity, as these do.
  { name: 'R26 only the own rep of a job or an admin changes its service; same-service saves are unaffected', uid: USERS.rep, body: `
    ${asDefiner(`UPDATE public.jobs SET application_service_id = '${X.svcNoRig}' WHERE id = '${X.jobOld}';`)}
    ${expect("t LIKE 'APPLICATION_SERVICE_OWNER_ONLY%'", 't')}
    ${asDefiner(`UPDATE public.jobs SET application_service_id = NULL WHERE id = '${X.jobOld}';`)}
    ${expect("t LIKE 'APPLICATION_SERVICE_OWNER_ONLY%'", 't')}
    ${asDefiner(`UPDATE public.jobs SET notes = 'rep edit', application_service_id = '${X.svcBilled}' WHERE id = '${X.jobOld}';`)}
    ${expect("t = 'NOT REFUSED'", 't')}
    ${signIn(USERS.applicator)}
    ${asDefiner(`UPDATE public.jobs SET application_service_id = '${X.svcNoRig}' WHERE id = '${X.jobOld}';`)}
    ${expect("t LIKE 'APPLICATION_SERVICE_OWNER_ONLY%'", 't')}
    ${signIn(USERS.rep)}
    UPDATE public.jobs SET created_by = '${USERS.rep}' WHERE id = '${X.jobOld}';
    ${asDefiner(`UPDATE public.jobs SET application_service_id = '${X.svcNoRig}' WHERE id = '${X.jobOld}';`)}
    ${expect("t = 'NOT REFUSED'", 't')}
    ${signIn(USERS.admin)}
    ${asDefiner(`UPDATE public.jobs SET application_service_id = '${X.svcBilled}' WHERE id = '${X.jobShared}';`)}
    ${expect("t = 'NOT REFUSED'", 't')}
    SELECT string_agg(coalesce(application_service_id::text, '-') || ':' || coalesce(notes, '-'), ',' ORDER BY job_number) INTO v
      FROM public.jobs WHERE id IN ('${X.jobOld}', '${X.jobShared}');
    ${expect(`v = '${X.svcNoRig}:rep edit,${X.svcBilled}:-'`, 'v')}` },
  { name: 'R18 billing settings are part of the edit retry key', uid: USERS.admin, body: `
    ${asUser(save(base(`'${X.svcNoRig}'`, '[F23] Side-dress bar', 'f23-r18') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    ${asUser(save(base(`'${X.svcNoRig}'`, '[F23] Side-dress bar', 'f23-r18') + `, p_outside_vendor_id => '${X.vendorOut}'`))}
    ${refuse(save(base(`'${X.svcNoRig}'`, '[F23] Side-dress bar', 'f23-r18') + ', p_clear_outside_vendor => true'))}
    ${expect("t LIKE '%IDEMPOTENCY%'", 't')}
    SELECT outside_vendor_id::text INTO v FROM public.application_services WHERE id = '${X.svcNoRig}';
    ${expect(`v = '${X.vendorOut}'`, 'v')}` },
  { name: 'R25 "not billed by CRX" is refused until the fee change, on create and on edit', uid: USERS.admin, body: `
    ${refuse(save(base('NULL', '[F23] Unbilled new', 'f23-r25a') + ', p_bills_customer => false'))}
    ${expect("t LIKE 'SERVICE_NOT_BILLED_NOT_YET%'", 't')}
    ${refuse(save(base(`'${X.svcBilled}'`, '[F23] Our sprayer', 'f23-r25b') + ', p_bills_customer => false'))}
    ${expect("t LIKE 'SERVICE_NOT_BILLED_NOT_YET%'", 't')}
    SELECT count(*) INTO n FROM public.application_services WHERE NOT bills_customer OR name = '[F23] Unbilled new';
    ${expect('n = 0', 'n')}` },
  { name: 'G1 an 8-argument positional save still works', regression: true, uid: USERS.admin, body: `
    ${asUser(`r := public.admin_save_application_service('${X.svcNoRig}'::uuid, '[F23] Side-dress bar', 300::bigint, NULL::bigint, true, 2, NULL::uuid, 'f23-g1');`)}
    ${expect("r->>'success' = 'true'", 'r')}` },
];

function runCases(phase) {
  const results = [];
  for (const c of CASES) {
    const out = attempt(c.uid, c.body);
    const passed = out.startsWith('ok|');
    results.push({ phase, name: c.name, passed, out });
    console.log(`[${phase}] ${passed ? 'PASS' : 'FAIL'} ${c.name}${passed ? '' : `  -> ${out}`}`);
  }
  return results;
}

// Reuse mode (disposable local container only): the first run saves the built database as a
// template; later runs rebuild the working database from it.
function restoreOrSnapshot() {
  const admin = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql });
  const has = docker(['exec', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-At', '-c',
    "SELECT count(*) FROM pg_database WHERE datname = 'f23_snap'"]).stdout.trim();
  if (has === '0') {
    admin("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postgres' AND pid <> pg_backend_pid();\nCREATE DATABASE f23_snap TEMPLATE postgres;");
  }
  // TEMPLATE copies neither the owner nor database grants; the image's postgres database is owned by postgres.
  else admin('DROP DATABASE postgres WITH (FORCE);\nCREATE DATABASE postgres OWNER postgres TEMPLATE f23_snap;');
}

try {
  if (!REUSE) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else {
    // Reuse resets the container's postgres database, so only ever on a throwaway proof container.
    assert.ok(/^crx-f23-/.test(NAME), `F23_REUSE needs UNDO_PATHS_CONTAINER named crx-f23-*, got ${NAME}`);
    // A name alone is not proof: only a network-less container built from the proof image is ever reset.
    const shape = docker(['inspect', '-f', '{{.HostConfig.NetworkMode}} {{.Config.Image}}', NAME]).stdout.trim();
    assert.equal(shape, 'none public.ecr.aws/supabase/postgres:17.6.1.143', `F23_REUSE refuses ${NAME}: not a disposable proof container (${shape})`);
    restoreOrSnapshot();
  }
  assert.equal(scalar("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '20270417170000_field_application_services';"), '0',
    'the candidate must not be applied yet');
  psql('DROP SCHEMA IF EXISTS f23 CASCADE;');
  seedFixtures();
  assert.ok(Number(scalar('SELECT count(*) FROM public.products;')) >= 2, 'two products are needed');

  // Taha LOW 2 + MED: the file refuses to run outside one transaction (autocommit), and passes both when
  // psql sends it statement by statement and when it arrives as one message, as apply-migration-file.mjs sends it.
  const marker = SQL.match(/CREATE TEMP TABLE field_application_services_tx[\s\S]*?;/)?.[0];
  const guard = SQL.match(/DO \$one_transaction\$[\s\S]*?\$one_transaction\$;/)?.[0];
  assert.ok(marker && guard, 'the one-transaction marker and guard must be in the migration');
  const alone = psql(`${marker}\n${guard}`, { allowFailure: true });
  assert.match(`${alone.stdout}${alone.stderr}`, /FIELD_APPLICATION_SERVICES_ONE_TRANSACTION/, 'the guard must refuse under autocommit');
  psql(`BEGIN;\n${marker}\n${guard}\nROLLBACK;`);
  const oneMessage = (sql, options = {}) => {
    const staged = path.join(tmpdir(), `${NAME}-one-message.sql`);
    writeFileSync(staged, sql, 'utf8');
    try { docker(['cp', staged, `${NAME}:/tmp/one-message.sql`]); } finally { unlinkSync(staged); }
    // psql -c sends the whole string as ONE simple-query message, so every statement shares one statement_timestamp().
    return docker(['exec', NAME, 'sh', '-c', 'psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c "$(cat /tmp/one-message.sql)"'], options);
  };
  const before = runCases('before');
  // Applied exactly as apply-migration-file.mjs sends it: BEGIN; <file> ; COMMIT; in one message.
  oneMessage(`BEGIN;\n${SQL}\n;\nCOMMIT;`);
  const after = runCases('after');

  for (const c of CASES) {
    const b = before.find((x) => x.name === c.name);
    const a = after.find((x) => x.name === c.name);
    assert.ok(a.passed, `${c.name} must pass after the migration: ${a.out}`);
    if (c.regression) assert.ok(b.passed, `${c.name} must pass before the migration too: ${b.out}`);
    else assert.ok(!b.passed, `${c.name} must fail before the migration (fail-before): ${b.out}`);
  }
  console.log(`FIELD_APPLICATION_SERVICES_PROOF_PASS (${CASES.length} cases, fail-before for ${CASES.filter((c) => !c.regression).length})`);
} finally {
  if (!REUSE) removeContainer();
}
