#!/usr/bin/env node
/**
 * Real-schema proof for 20270502200000_print_manufacturer_setting_readable.sql (T1.5, Luna r1 HIGH: non-admins could
 * not read the order printing setting, so their prints fell back to the manufacturer column ON).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), sets print_manufacturer_on_orders = 'false', then,
 * each read made as that signed-in user (role authenticated) and rolled back:
 *   BEFORE (red):  sales rep, driver, applicator and office read no row for the key; admin reads 'false'.
 *   AUTOCOMMIT / EXTRA POLICY / RLS OFF: the file refuses at its preflight and changes nothing.
 *   PLAIN PSQL:    without ON_ERROR_STOP (autocommit and -1), a drifted policy is refused and left as it was.
 *   SEARCH_PATH:   applied from a session whose search_path has no public, it still applies (pins under the fixed path).
 *   APPLY:         POSTFLIGHT_OK; a second apply is refused by the preflight (md5 pin).
 *   AFTER (green): sales rep, driver, applicator and office read 'false'; nobody but admin reads a non-listed key
 *                  (auto_draft_invoice_on_job_completion); every other key each role reads is unchanged; an active
 *                  entity-recipient login, an inactive profile of each staff role and anon read nothing; admin unchanged; a rep's UPDATE changes 0 rows and INSERT is refused.
 *   SMOKE:         smoke-print-manufacturer-setting-readable.sql fails before the apply and passes (rolled back) after.
 *   REVERSE:       the -reverse.sql script restores the old qual and the rep reads no row again.
 *
 * Run: node scripts/smoke/prove-print-manufacturer-setting-readable-real-schema.mjs   (needs Docker; never touches live)
 * Prints PRINT_MFR_SETTING_READ_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, docker, psql, scalar, USERS, ROOT, NAME, id, claims } from './undo-paths/harness.mjs';

const CANDIDATE = '20270502200000_print_manufacturer_setting_readable.sql';
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const MIGRATION = read(`supabase/migrations/${CANDIDATE}`);
const REVERSE = read('scripts/smoke/20270502200000_print_manufacturer_setting_readable-reverse.sql');
const OLD_PIN = MIGRATION.match(/md5\(qual\) = '([0-9a-f]{32})'/)?.[1];
const NEW_PIN = REVERSE.match(/md5\(qual\) = '([0-9a-f]{32})'/)?.[1];
const KEY = 'print_manufacturer_on_orders';
const UNLISTED = 'auto_draft_invoice_on_job_completion';
const OFFICE = id('b5');
const INACTIVE_REP = id('b6');
const RECIPIENT = id('b7');
const INACTIVE = { rep: INACTIVE_REP, driver: id('b8'), applicator: id('b9'), office: id('ba') };

const asUser = (uid, sql) => `BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} ROLLBACK;`;
const valueFor = (uid, key) => scalar(asUser(uid, `SELECT coalesce((SELECT setting_value FROM public.app_settings WHERE setting_key = '${key}'), '<none>');`));
const keysFor = (uid) => scalar(asUser(uid, `SELECT coalesce(string_agg(setting_key, ',' ORDER BY setting_key), '') || '|' FROM public.app_settings;`)).replace(/\|$/, '');
// The pins are md5s of pg_policies.qual deparsed under the search_path the migration fixes ('public, pg_temp').
const QUAL_SQL = "SELECT md5(qual) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'app_settings' AND policyname = 'settings_select';";
const qualMd5 = (searchPath = 'public, pg_temp') => scalar(`SET search_path = ${searchPath}; ${QUAL_SQL}`);
// stopOnError false = plain psql, which carries on after an error (the client default, Sol r1 MED 7).
function applyFile(text, name, { oneTransaction = true, stopOnError = true } = {}) {
  const host = path.join(tmpdir(), `pmsr-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/pmsr-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q',
    ...(stopOnError ? ['-v', 'ON_ERROR_STOP=1'] : []),
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/pmsr-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const SMOKE = read('scripts/smoke/smoke-print-manufacturer-setting-readable.sql');
const smoke = () => (/ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
  { input: SMOKE, allowFailure: true }).stderr)?.[1] ?? '(no error raised)').trim();
const ROLES = { rep: USERS.rep, driver: USERS.driver, applicator: USERS.applicator, office: OFFICE };
const values = (key) => Object.fromEntries(Object.entries(ROLES).map(([k, uid]) => [k, valueFor(uid, key)]));

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'pmsr-office@example.invalid', '{"full_name":"[PMSR] Office","role":"office"}'::jsonb),
    ('${RECIPIENT}', 'pmsr-recipient@example.invalid', '{"full_name":"[PMSR] Entity recipient","role":"entity_recipient"}'::jsonb),
    ('${INACTIVE.rep}', 'pmsr-inactive-rep@example.invalid', '{"full_name":"[PMSR] Inactive rep","role":"sales_rep"}'::jsonb),
    ('${INACTIVE.driver}', 'pmsr-inactive-driver@example.invalid', '{"full_name":"[PMSR] Inactive driver","role":"driver"}'::jsonb),
    ('${INACTIVE.applicator}', 'pmsr-inactive-applicator@example.invalid', '{"full_name":"[PMSR] Inactive applicator","role":"applicator"}'::jsonb),
    ('${INACTIVE.office}', 'pmsr-inactive-office@example.invalid', '{"full_name":"[PMSR] Inactive office","role":"office"}'::jsonb);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${KEY}', 'false'), ('${UNLISTED}', 'true'), ('company_name', 'ZZ Test Farms (fake)')
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`);
  psql(`SET session_replication_role = replica; UPDATE public.profiles SET is_active = false WHERE id IN ('${Object.values(INACTIVE).join("','")}');`, { user: 'supabase_admin' });
  assert.equal(scalar(`SELECT string_agg(role || ':' || is_active, ',' ORDER BY role, is_active) FROM public.profiles WHERE id IN ('${OFFICE}', '${RECIPIENT}', '${Object.values(INACTIVE).join("','")}');`),
    'applicator:false,driver:false,entity_recipient:true,office:false,office:true,sales_rep:false');

  const oldMd5 = qualMd5();
  console.log(`[pin] settings_select qual md5 before: ${oldMd5}`);
  assert.equal(valueFor(RECIPIENT, KEY), '<none>');
  assert.equal(OLD_PIN, oldMd5, 'the migration preflight must pin the replayed 20270311020000 qual');

  // BEFORE (red): no non-admin role reads the key, so their prints fell back to ON.
  assert.deepEqual(values(KEY), { rep: '<none>', driver: '<none>', applicator: '<none>', office: '<none>' });
  assert.equal(valueFor(USERS.admin, KEY), 'false');
  const keysBefore = Object.fromEntries(Object.entries({ ...ROLES, admin: USERS.admin }).map(([k, uid]) => [k, keysFor(uid)]));
  console.log('[before] rep, driver, applicator and office read no print_manufacturer_on_orders row; admin reads false');
  const smokeBefore = smoke();
  assert.match(smokeBefore, /SMOKE_FAIL: \w+ read <none> for print_manufacturer_on_orders/);
  console.log(`[before] smoke chain fails as expected: ${smokeBefore}`);

  // Refusals: autocommit, an extra SELECT policy, RLS off.
  const auto = applyFile(MIGRATION, 'auto.sql', { oneTransaction: false });
  assert.notEqual(auto.status, 0); assert.match(auto.out, /PRINT_MFR_SETTING_READ_NOT_IN_TRANSACTION/); assert.equal(qualMd5(), oldMd5);
  psql('CREATE POLICY pmsr_extra ON public.app_settings FOR ALL TO authenticated USING (true);');
  const extra = applyFile(MIGRATION, 'extra.sql');
  assert.notEqual(extra.status, 0); assert.match(extra.out, /PRINT_MFR_SETTING_READ_PRECHECK_FAIL/);
  psql('DROP POLICY pmsr_extra ON public.app_settings;');
  psql('ALTER TABLE public.app_settings DISABLE ROW LEVEL SECURITY;');
  const noRls = applyFile(MIGRATION, 'norls.sql');
  assert.notEqual(noRls.status, 0); assert.match(noRls.out, /PRINT_MFR_SETTING_READ_PRECHECK_FAIL/);
  psql('ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;');
  assert.equal(qualMd5(), oldMd5);
  console.log('[refusals] autocommit, an extra SELECT policy and RLS off are each refused; policy unchanged');

  // Plain psql (no ON_ERROR_STOP), autocommit and one transaction, against a policy that does not match the pin:
  // the ALTER sits in the same DO block as the refusal, so nothing changes (Sol r1 MED 7).
  psql('ALTER POLICY settings_select ON public.app_settings USING ((SELECT public.is_admin()));');
  const drifted = qualMd5();
  for (const oneTransaction of [false, true]) {
    const plain = applyFile(MIGRATION, `plain-${oneTransaction}.sql`, { oneTransaction, stopOnError: false });
    assert.match(plain.out, /PRINT_MFR_SETTING_READ_(NOT_IN_TRANSACTION|PRECHECK_FAIL)/);
    assert.equal(qualMd5(), drifted, `plain psql (one transaction: ${oneTransaction}) must not change a drifted policy`);
  }
  psql(read('supabase/migrations/20270311020000_scope_app_settings_browser_reads.sql').split('\n').slice(26, 50).join('\n'));
  assert.equal(qualMd5(), oldMd5);
  console.log('[plain psql] without ON_ERROR_STOP a drifted policy is refused and left as it was, autocommit and -1');

  // search_path: a session without public deparses the qual schema-qualified; the pin must not depend on it (MED 8).
  const bare = qualMd5('pg_catalog');
  assert.notEqual(bare, oldMd5, 'without public on the path the deparsed qual differs (what the old pin compared)');

  // APPLY.
  // Applied from a session whose search_path has no public: the block fixes its own path, so it still applies.
  const applied = applyFile(`SET search_path = pg_catalog;\n${MIGRATION}`, 'migration.sql');
  assert.equal(applied.status, 0, applied.out); assert.match(applied.out, /POSTFLIGHT_OK/);
  const newMd5 = qualMd5();
  console.log(`[pin] settings_select qual md5 after: ${newMd5}`);
  const again = applyFile(MIGRATION, 'again.sql');
  assert.notEqual(again.status, 0); assert.match(again.out, /PRINT_MFR_SETTING_READ_PRECHECK_FAIL/);
  console.log(`[apply] POSTFLIGHT_OK from a session with search_path = pg_catalog (its own deparse ${bare} differs from the pin); a second apply is refused`);

  // AFTER (green).
  assert.deepEqual(values(KEY), { rep: 'false', driver: 'false', applicator: 'false', office: 'false' });
  assert.deepEqual(values(UNLISTED), { rep: '<none>', driver: '<none>', applicator: '<none>', office: '<none>' });
  assert.equal(valueFor(USERS.admin, KEY), 'false');
  assert.equal(valueFor(USERS.admin, UNLISTED), 'true');
  for (const [k, uid] of Object.entries({ ...ROLES, admin: USERS.admin })) {
    const plus = keysBefore[k].split(',').filter(Boolean).concat(KEY).filter((v, i, a) => a.indexOf(v) === i).sort().join(',');
    assert.equal(keysFor(uid), plus, `${k}: only the new key is added`);
  }
  // Staff roles only: an active entity-recipient login still reads no settings row at all (20270311020000).
  assert.equal(valueFor(RECIPIENT, KEY), '<none>', 'an entity-recipient login must not read the key');
  assert.equal(keysFor(RECIPIENT), '');
  for (const [k, uid] of Object.entries(INACTIVE)) {
    assert.equal(valueFor(uid, KEY), '<none>', `inactive ${k}`);
    assert.equal(keysFor(uid), '', `inactive ${k}`);
  }
  const anon = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'],
    { input: `BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.app_settings; ROLLBACK;`, allowFailure: true });
  // anon has no SELECT grant on app_settings at all; either way it reads no row.
  assert.ok(/permission denied for table app_settings/.test(anon.stderr) || anon.stdout.trim() === '0', `anon must read nothing: ${anon.stdout}${anon.stderr}`);
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  console.log('[after] smoke-print-manufacturer-setting-readable.sql: SMOKE_PASS_ROLLBACK');
  console.log('[after] rep, driver, applicator and office read false; unlisted key still admin only; other keys unchanged; entity recipient, every inactive role and anon read nothing');

  // Writes stay admin only.
  assert.equal(scalar(asUser(USERS.rep, `WITH u AS (UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = '${KEY}' RETURNING 1) SELECT count(*) FROM u;`)), '0');
  const ins = psql(`BEGIN; DELETE FROM public.app_settings WHERE setting_key = '${KEY}'; ${claims(USERS.rep)} SET LOCAL ROLE authenticated;
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${KEY}', 'true'); ROLLBACK;`, { allowFailure: true });
  assert.notEqual(ins.status, 0); assert.match(ins.stderr, /row-level security/);
  assert.equal(scalar(asUser(USERS.admin, `WITH u AS (UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = '${KEY}' RETURNING 1) SELECT count(*) FROM u;`)), '1');
  assert.equal(valueFor(USERS.admin, KEY), 'false', 'the admin update rolled back');
  console.log('[writes] a rep UPDATE changes 0 rows, a rep INSERT is refused by RLS, an admin UPDATE changes 1 row');

  assert.equal(NEW_PIN, newMd5, 'the reverse script must pin the applied qual');

  // REVERSE (and mutation check: without the branch the rep reads nothing again).
  const rev = applyFile(REVERSE, 'reverse.sql');
  assert.equal(rev.status, 0, rev.out); assert.match(rev.out, /REVERSE_OK/);
  assert.equal(qualMd5(), oldMd5);
  assert.equal(valueFor(USERS.rep, KEY), '<none>');
  const revAgain = applyFile(REVERSE, 'reverse-again.sql');
  assert.notEqual(revAgain.status, 0); assert.match(revAgain.out, /PRINT_MFR_SETTING_READ_REVERSE_PREFLIGHT/);
  console.log('[reverse] the old qual is back (md5 matches), the rep reads no row again, a second reverse is refused');

  console.log('\nPRINT_MFR_SETTING_READ_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
