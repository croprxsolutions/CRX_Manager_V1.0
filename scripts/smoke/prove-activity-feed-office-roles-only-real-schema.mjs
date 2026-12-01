#!/usr/bin/env node
/**
 * Real-schema proof for 20270413160000_activity_feed_office_roles_only.sql (applicator crew lockdown follow-up, item 10:
 * invoice and payment dollar amounts in activity_feed must not reach applicators or dispatched crew).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), plants one profile per role (plus an inactive admin),
 * writes a money row into activity_feed, then, each call made as that signed-in user (role authenticated) and rolled back:
 *   BEFORE (red): every active role, applicators and drivers included, reads the money row.
 *   AUTOCOMMIT:   run statement by statement the file stops at its preflight; nothing changed.
 *   APPLY:        POSTFLIGHT_OK; a second apply is refused by the preflight.
 *   AFTER (green): admin, sales rep and office read the row; applicator, driver, entity recipient and an inactive admin
 *                 read none; an applicator can still write its own row but not as someone else; delete stays refused.
 *   EXTRA POLICY: a second policy that reaches SELECT (FOR ALL) makes the migration refuse.
 *   MUTATION:     putting the old policy back makes the crew read the row again.
 *
 * Run: node scripts/smoke/prove-activity-feed-office-roles-only-real-schema.mjs   (needs Docker; never touches live)
 * Prints ACTIVITY_FEED_OFFICE_ROLES_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, docker, psql, scalar, USERS, ROOT, NAME, id, claims } from './undo-paths/harness.mjs';

const CANDIDATE = '20270413160000_activity_feed_office_roles_only.sql';
const MIGRATION = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const OFFICE = id('b5');
const RECIPIENT = id('b6');
const INACTIVE_ADMIN = id('b7');
const MONEY = 'Posted INV-AF-1 for $123.45';
const OLD_POLICY = 'ALTER POLICY activity_select ON public.activity_feed USING ((SELECT public.is_active_profile()));';

const rows = (uid) => Number(scalar(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;
  SELECT count(*) FROM public.activity_feed WHERE description = '${MONEY}'; ROLLBACK;`));
const writeAs = (uid, performedBy) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;
  INSERT INTO public.activity_feed (event_type, description, performed_by) VALUES ('af_probe', 'probe', '${performedBy}'); ROLLBACK;`, { allowFailure: true });
function applyFile(text, name, { oneTransaction = true } = {}) {
  const host = path.join(tmpdir(), `afo-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/afo-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/afo-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const policy = () => scalar("SELECT md5(coalesce(qual, '')) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'activity_feed' AND policyname = 'activity_select';");
const WHO = { admin: USERS.admin, rep: USERS.rep, office: OFFICE, driver: USERS.driver, applicator: USERS.applicator, recipient: RECIPIENT, inactiveAdmin: INACTIVE_ADMIN };

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'af-office@example.invalid', '{"full_name":"[AF] Office","role":"office"}'::jsonb),
    ('${RECIPIENT}', 'af-recipient@example.invalid', '{"full_name":"[AF] Recipient","role":"entity_recipient"}'::jsonb),
    ('${INACTIVE_ADMIN}', 'af-inactive@example.invalid', '{"full_name":"[AF] Inactive admin","role":"admin"}'::jsonb);
    INSERT INTO public.activity_feed (event_type, description, performed_by) VALUES ('invoice_posted', '${MONEY}', '${USERS.admin}');`);
  // Fixture shortcut: the profile guard lets only a signed-in admin deactivate, so do it with triggers off.
  psql(`SET session_replication_role = replica; UPDATE public.profiles SET is_active = false WHERE id = '${INACTIVE_ADMIN}';`, { user: 'supabase_admin' });
  assert.equal(scalar(`SELECT string_agg(role || ':' || is_active, ',' ORDER BY role) FROM public.profiles WHERE id IN ('${OFFICE}', '${RECIPIENT}', '${INACTIVE_ADMIN}');`),
    'admin:false,entity_recipient:true,office:true');

  // BEFORE (red): every active profile reads the money row.
  const before = Object.fromEntries(Object.entries(WHO).map(([k, uid]) => [k, rows(uid)]));
  assert.deepEqual(before, { admin: 1, rep: 1, office: 1, driver: 1, applicator: 1, recipient: 1, inactiveAdmin: 0 });
  console.log('[before] every active role, applicator and driver included, reads the dollar row:', JSON.stringify(before));

  // AUTOCOMMIT: statement by statement, the file stops at its preflight and changes nothing.
  const oldHash = policy();
  const auto = applyFile(MIGRATION, 'auto.sql', { oneTransaction: false });
  assert.notEqual(auto.status, 0);
  assert.match(auto.out, /ACTIVITY_FEED_POLICY_NEEDS_TRANSACTION/);
  assert.equal(policy(), oldHash);
  console.log('[autocommit] refused by the preflight; policy unchanged');

  // EXTRA POLICY: a second SELECT policy is refused too.
  psql(`CREATE POLICY af_extra ON public.activity_feed FOR ALL TO authenticated USING (true);`);
  const extra = applyFile(MIGRATION, 'extra.sql');
  assert.notEqual(extra.status, 0);
  assert.match(extra.out, /ACTIVITY_FEED_POLICY_PRECHECK_FAIL/);
  psql('DROP POLICY af_extra ON public.activity_feed;');
  assert.equal(policy(), oldHash);
  console.log('[extra policy] refused by the preflight; policy unchanged');

  // RLS OFF: the policy would be moot, so the preflight refuses.
  psql('ALTER TABLE public.activity_feed DISABLE ROW LEVEL SECURITY;');
  const noRls = applyFile(MIGRATION, 'norls.sql');
  assert.notEqual(noRls.status, 0);
  assert.match(noRls.out, /ACTIVITY_FEED_POLICY_PRECHECK_FAIL/);
  psql('ALTER TABLE public.activity_feed ENABLE ROW LEVEL SECURITY;');
  assert.equal(policy(), oldHash);
  console.log('[rls off] refused by the preflight; policy unchanged');

  // APPLY.
  const applied = applyFile(MIGRATION, 'migration.sql');
  assert.equal(applied.status, 0, applied.out);
  assert.match(applied.out, /POSTFLIGHT_OK/);
  const again = applyFile(MIGRATION, 'again.sql');
  assert.notEqual(again.status, 0);
  assert.match(again.out, /ACTIVITY_FEED_POLICY_PRECHECK_FAIL/);
  console.log('[apply] POSTFLIGHT_OK; a second apply is refused');

  // AFTER (green).
  const after = Object.fromEntries(Object.entries(WHO).map(([k, uid]) => [k, rows(uid)]));
  assert.deepEqual(after, { admin: 1, rep: 1, office: 1, driver: 0, applicator: 0, recipient: 0, inactiveAdmin: 0 });
  console.log('[after] admin, sales rep and office read the row; driver, applicator, entity recipient and an inactive admin read none:', JSON.stringify(after));
  assert.equal(writeAs(USERS.applicator, USERS.applicator).status, 0, 'an applicator can still write its own feed row');
  const forged = writeAs(USERS.applicator, USERS.admin);
  assert.notEqual(forged.status, 0);
  assert.match(forged.stderr, /row-level security/);
  const del = scalar(`BEGIN; ${claims(USERS.admin)} SET LOCAL ROLE authenticated; WITH d AS (DELETE FROM public.activity_feed RETURNING 1) SELECT count(*) FROM d; ROLLBACK;`);
  assert.equal(del, '0');
  console.log('[writes] an applicator still writes its own row, cannot write as another user, and nobody deletes');

  // MUTATION: the old policy puts the leak back.
  psql(OLD_POLICY);
  assert.equal(rows(USERS.applicator), 1);
  assert.equal(rows(USERS.driver), 1);
  console.log('[mutation] restoring the old policy lets the applicator and driver read the dollar row again (the checks above fail without the migration)');

  console.log('\nACTIVITY_FEED_OFFICE_ROLES_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
