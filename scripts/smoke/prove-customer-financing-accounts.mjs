import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  NAME, USERS, applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, psql, removeContainer, scalar, seedUsers,
  signIn,
} from './undo-paths/harness.mjs';

const MIGRATION = '20270424070000_customer_financing_accounts.sql';
const TABLE = 'public.customer_financing_accounts';
const CUSTOMER = randomUUID();
const OTHER_CUSTOMER = randomUUID();
const OFFICE = randomUUID();
const DENIED_REP = randomUUID();
const INACTIVE_REP = randomUUID();
const RECIPIENT = randomUUID();
const customerFilter = `WHERE customer_id = '${CUSTOMER}'`;
const countRecords = `n := (SELECT count(*) FROM ${TABLE} ${customerFilter}); v := n::text;`;

function verify() {
  const profiles = [[OFFICE, 'office'], [DENIED_REP, 'sales_rep'], [INACTIVE_REP, 'sales_rep'], [RECIPIENT, 'entity_recipient']];
  const fixtures = profiles.map(([actor, role]) =>
    `('${actor}', '${actor}@example.invalid', '${JSON.stringify({ full_name: 'Invented ' + role + ' ' + actor.slice(0, 8), role })}')`);
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${fixtures.join(',')};`);
  psql(`BEGIN;
    ${claims(USERS.admin)}
    UPDATE public.profiles SET denied_pages = ARRAY['customers'] WHERE id IN ('${DENIED_REP}', '${OFFICE}');
    UPDATE public.profiles SET is_active = false WHERE id = '${INACTIVE_REP}';
    INSERT INTO public.customers (id, farm_name) VALUES
      ('${CUSTOMER}', 'Invented Financing Farm'), ('${OTHER_CUSTOMER}', 'Other Invented Financing Farm');
    COMMIT;`);
  assert.equal(attempt(USERS.admin, asUser(countRecords)), 'ok|0');

  const insert = `INSERT INTO ${TABLE}
    (customer_id, cfa_account_number, john_deere_financial_account_number, dll_account_number)
    VALUES ('${CUSTOMER}', '001-CFA', '00 JD-123', '004DLL');`;
  assert.equal(attempt(OFFICE, asUser(insert), { commit: true }), 'ok|<null>');
  assert.match(attempt(USERS.admin, asUser(insert)), /^23505\|/);
  const read = `v := (SELECT concat_ws('|', cfa_account_number, john_deere_financial_account_number,
    dll_account_number, row_version) FROM ${TABLE} ${customerFilter});`;
  assert.equal(attempt(USERS.rep, asUser(read)), 'ok|001-CFA|00 JD-123|004DLL|1');

  const save = `UPDATE ${TABLE} SET cfa_account_number = '000-NEW', dll_account_number = NULL
    ${customerFilter} AND row_version = 1;`;
  const stale = `UPDATE ${TABLE} SET cfa_account_number = 'OLD EDIT'
    ${customerFilter} AND row_version = 1; GET DIAGNOSTICS n = ROW_COUNT; v := n::text;`;
  assert.equal(attempt(USERS.rep, asUser(save) + signIn(USERS.admin) + asUser(stale), { commit: true }), 'ok|0');
  assert.equal(attempt(USERS.admin, asUser(read)), 'ok|000-NEW|00 JD-123|2');

  const events = scalar(`SELECT string_agg(performed_by::text, ',' ORDER BY created_at) FROM public.activity_feed
    WHERE customer_id = '${CUSTOMER}' AND description = 'Financing account details updated';`);
  assert.equal(events, OFFICE + ',' + USERS.rep);

  const deniedInsert = `INSERT INTO ${TABLE} (customer_id, cfa_account_number)
    VALUES ('${OTHER_CUSTOMER}', 'DENIED-FIXTURE');`;
  const deniedUpdate = `UPDATE ${TABLE} SET dll_account_number = 'DENIED'
    ${customerFilter}; GET DIAGNOSTICS n = ROW_COUNT; v := n::text;`;
  for (const actor of [DENIED_REP, INACTIVE_REP, RECIPIENT, USERS.driver, USERS.applicator]) {
    assert.equal(attempt(actor, asUser(countRecords)), 'ok|0');
    assert.match(attempt(actor, asUser(deniedInsert)), /^42501\|/);
    assert.equal(attempt(actor, asUser(deniedUpdate)), 'ok|0');
  }
  for (const invalid of ["chr(160) || 'FIXTURE'", "'A' || chr(10) || 'B'", "repeat('a',129)"]) {
    assert.match(attempt(USERS.admin, asUser(`UPDATE ${TABLE} SET cfa_account_number =
      ${invalid} ${customerFilter};`)), /^23514\|/);
  }

  for (const role of ['anon', 'service_role', 'metabase_ro']) {
    assert.equal(scalar(`SELECT has_any_column_privilege('${role}', '${TABLE}',
      'SELECT,INSERT,UPDATE,REFERENCES');`), 'f');
  }
  assert.equal(scalar(`SELECT string_agg(privilege_type, ',' ORDER BY privilege_type)
    FROM information_schema.role_table_grants WHERE table_schema = 'public'
      AND table_name = 'customer_financing_accounts' AND grantee = 'authenticated';`), 'SELECT');
  for (const column of ['customer_id', 'created_at', 'updated_at', 'row_version']) {
    assert.equal(scalar(`SELECT has_column_privilege('authenticated', '${TABLE}', '${column}', 'UPDATE');`), 'f');
  }
  for (const column of ['created_at', 'updated_at', 'row_version']) {
    assert.equal(scalar(`SELECT has_column_privilege('authenticated', '${TABLE}', '${column}', 'INSERT');`), 'f');
  }
  assert.equal(attempt(USERS.admin, asUser(`UPDATE public.customers SET is_active = false WHERE id = '${CUSTOMER}';
    ${countRecords}`)), 'ok|1');
  assert.equal(scalar(`SELECT (to_jsonb(c) ->> 'cfa_account_number') IS NULL
    FROM public.customers c WHERE id = '${CUSTOMER}';`), 't');
}


function verifyBackups() {
  assert.equal(attempt(USERS.admin, `
    r := public.run_weekly_db_backup()::jsonb;
    v := concat_ws('|', r->>'succeeded',
      EXISTS (
        SELECT 1 FROM public.backup_snapshots
        WHERE table_name = 'customers' AND taken_at = (r->>'taken_at')::timestamptz
          AND data @> jsonb_build_array(jsonb_build_object('id', '${CUSTOMER}'))
      ),
      EXISTS (
        SELECT 1 FROM public.backup_snapshots
        WHERE taken_at = (r->>'taken_at')::timestamptz
          AND (table_name = 'customer_financing_accounts' OR data::text LIKE '%000-NEW%')
      ));
  `), 'ok|true|t|f', 'weekly in-app backup keeps customers and excludes financing account numbers');

  const backup = docker([
    'exec', NAME, 'pg_dump', '-U', 'postgres', '-d', 'postgres', '--no-owner',
    '--no-privileges', '--data-only', '--table=' + TABLE,
  ]).stdout;
  assert.match(backup, /COPY public\.customer_financing_accounts /);
  assert.match(backup, /000-NEW/);
}

try {
  if (process.env.UNDO_PATHS_REUSE !== '1') {
    buildContainer({ stopBefore: MIGRATION });
    seedUsers();
  }
  if (scalar(`SELECT to_regclass('${TABLE}') IS NULL;`) === 't') {
    applyAsOneMessage('supabase/migrations/' + MIGRATION);
  }
  verify();
  verifyBackups();
  console.log('CUSTOMER_FINANCING_ACCOUNTS_PROOF_PASS');
} finally {
  removeContainer();
}
