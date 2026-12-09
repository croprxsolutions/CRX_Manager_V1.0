// Invented data in a network-isolated database: a former assignee's own spray record keeps the field,
// but not the job's markers or marker-save receipts, visible after the job no longer grants access.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { USERS, buildContainer, claims, id, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const { admin, rep, applicator } = USERS;
const farm = id(3610), field = id(3611), job = id(3612), jobField = id(3613), pin = id(3614), record = id(3615);
const migration = new URL('../../supabase/migrations/20270419160000_keep_field_marker_create_receipts.sql', import.meta.url);
const as = (who, sql, end = 'ROLLBACK') => `BEGIN; ${claims(who)} SET LOCAL ROLE authenticated; ${sql}; ${end};`;
const state = (who) => scalar(as(who, `SELECT public.get_field_marker_create_result('${field}', '${pin}')->>'state'`));
const count = (who, table) => scalar(as(who, `SELECT count(*) FROM public.${table} WHERE ${table === 'fields' ? 'id' : 'field_id'} = '${field}'`));

try {
  buildContainer({ stopBefore: '20270419160000_keep_field_marker_create_receipts.sql' });
  seedUsers();
  psql(`BEGIN; ${claims(admin)}
    INSERT INTO public.customers (id,farm_name) VALUES ('${farm}','Synthetic marker proof');
    INSERT INTO public.fields (id,customer_id,field_name) VALUES ('${field}','${farm}','Synthetic field');
    INSERT INTO public.jobs (id,job_number,customer_id,job_date,status,applicator_id) VALUES ('${job}','FORMER-MARKER-QA','${farm}',CURRENT_DATE,'scheduled','${applicator}');
    INSERT INTO public.job_fields (id,job_id,field_id) VALUES ('${jobField}','${job}','${field}'); COMMIT;`);
  psql(`BEGIN; ${readFileSync(migration, 'utf8').replaceAll('\r\n', '\n')} COMMIT;`);
  psql(as(applicator, `INSERT INTO public.field_obstacles (id,field_id,kind,point_geojson) VALUES ('${pin}','${field}','washout','{"type":"Point","coordinates":[-89,40]}')`, 'COMMIT'));
  assert.equal(state(applicator), 'saved');
  assert.equal(state(rep), 'missing');
  // This synthetic record is inserted as fixture data; the production record workflow is not run.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.application_records (id,record_number,source_type,source_id,customer_id,applicator_id,field_id,application_date)
    VALUES ('${record}','FORMER-MARKER-RECORD','job','${job}','${farm}','${applicator}','${field}',CURRENT_DATE);
    COMMIT; DELETE FROM public.job_fields WHERE id='${jobField}';`);
  assert.equal(count(applicator, 'fields'), '1', 'own record keeps field readable');
  assert.equal(scalar(`SELECT count(*) FROM public.field_obstacles WHERE id='${pin}'`), '1', 'marker remains stored');
  assert.equal(count(applicator, 'field_obstacles'), '0', 'former assignee cannot list marker');
  assert.equal(count(applicator, 'field_marker_create_receipts'), '0', 'former assignee cannot read receipt');
  assert.equal(state(applicator), 'unavailable');
  psql(`INSERT INTO public.job_fields (id,job_id,field_id) VALUES ('${jobField}','${job}','${field}')`);
  assert.equal(state(applicator), 'saved', 'reassignment restores visibility');
  psql(`DELETE FROM public.job_fields WHERE id='${jobField}'`);
  psql(`BEGIN; ${claims(admin)} UPDATE public.profiles SET is_active=false WHERE id='${applicator}'; COMMIT;`);
  assert.equal(count(applicator, 'fields'), '0');
  assert.equal(state(applicator), 'unavailable');
  psql(`BEGIN; ${claims(admin)} UPDATE public.profiles SET is_active=true WHERE id='${applicator}'; COMMIT;`);
  psql(`DELETE FROM public.application_records WHERE id='${record}'`);
  psql(as(admin, `DELETE FROM public.fields WHERE id='${field}'`, 'COMMIT'));
  assert.equal(state(applicator), 'unavailable');
  assert.equal(scalar(`SELECT count(*) FROM public.field_marker_create_receipts WHERE id='${pin}'`), '1', 'ID stays reserved');
  console.log('FORMER_APPLICATOR_MARKER_VISIBILITY_PROOF_PASS');
} finally { removeContainer(); }
