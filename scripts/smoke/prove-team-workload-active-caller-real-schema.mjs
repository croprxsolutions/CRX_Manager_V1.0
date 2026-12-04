#!/usr/bin/env node
// #2962: replay the checked-in schema in a disposable PostgreSQL container.
// Compare active callers before and after, and check access refusals after the fix.
// Run: node scripts/smoke/prove-team-workload-active-caller-real-schema.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { assertLocalDockerEndpoint } from '../local-app/target.mjs';
import { ROOT, USERS, buildContainer, claims, docker, id, psql, removeContainer, scalar } from './undo-paths/harness.mjs';

const migrationsDir = path.join(ROOT, 'supabase', 'migrations');
const candidates = readdirSync(migrationsDir).filter(name => /^\d{14}_team_workload_active_caller\.sql$/.test(name));
assert.equal(candidates.length, 1, 'Expected exactly one team workload access migration');
const [candidate] = candidates;
const migration = readFileSync(path.join(migrationsDir, candidate), 'utf8').replaceAll('\r', '');
const active = { admin: USERS.admin, sales_rep: USERS.rep, applicator: USERS.applicator, driver: USERS.driver, office: id('b5') };
const inactive = id('b6');
const noProfile = id('b7');
const profiles = [...Object.entries(active), ['sales_rep', inactive]];
const expectedTask = JSON.stringify([{ id: active.driver, open_tasks: 1, overdue_tasks: 1 }]);

function seedProfiles() {
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, email) VALUES
      ${[...profiles.map(([, uid]) => uid), noProfile].map(uid => `('${uid}', '${uid}@workload-proof.example.invalid')`).join(',\n')};
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES
      ${profiles.map(([role, uid]) => `('${uid}', '${uid}@workload-proof.example.invalid', 'Workload proof ${role} ${uid}', '${role}', ${uid !== inactive})`).join(',\n')};
    COMMIT;`, { user: 'supabase_admin' });
}

const asActive = (uid, checkResult) => `
  ${claims(uid)}
  DO $active$ DECLARE v_result jsonb; BEGIN
    SET LOCAL ROLE authenticated;
    v_result := public.get_team_workload();
    RESET ROLE;
    ${checkResult}
  END $active$;`;

const expectRefusal = (label, identity, role = 'authenticated') => `
  ${identity}
  DO $refuse$ BEGIN
    SET LOCAL ROLE ${role};
    PERFORM public.get_team_workload();
    RAISE EXCEPTION '% was allowed', '${label}';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Access denied: active profile required' THEN RAISE; END IF;
  END $refuse$;`;

// Before the change the old body answers any caller: this is the gap #2962 closes.
const expectAllowedBefore = (label, identity) => `
  ${identity}
  DO $allow$ BEGIN
    SET LOCAL ROLE authenticated;
    IF public.get_team_workload() IS NULL THEN RAISE EXCEPTION '% got no workload before the change', '${label}'; END IF;
    RESET ROLE;
  END $allow$;`;

const noIdentity = `
  SET LOCAL request.jwt.claim.sub = '';
  SET LOCAL request.jwt.claims = '';`;

try {
  // A remote Docker context would place the fixture outside this machine.
  const context = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).stdout.trim();
  assertLocalDockerEndpoint(context);
  if (process.env.DOCKER_HOST) assertLocalDockerEndpoint(process.env.DOCKER_HOST);
  buildContainer({ stopBefore: candidate });
  const bodyHash = scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
    WHERE oid = 'public.get_team_workload()'::regprocedure;`);
  assert.equal(bodyHash, '41cef289d7d81bb1bc3f2074792ec7cf', 'Expected the Team Board expiry migration body');
  seedProfiles();
  psql(`BEGIN;
    ${claims(active.admin)}
    INSERT INTO public.team_notes (title, note_type, priority, due_date, assigned_to, created_by)
    VALUES ('Invented overdue workload task', 'todo', 'low', (now() AT TIME ZONE 'America/Chicago')::date - 1,
            '${active.driver}', '${active.admin}');
    CREATE TEMP TABLE workload_before (profile_role text PRIMARY KEY, result jsonb NOT NULL);

    ${Object.entries(active).map(([role, uid]) => asActive(uid, `
      IF (v_result @> '${expectedTask}'::jsonb) IS NOT TRUE THEN
        RAISE EXCEPTION 'Expected the seeded task in the workload for %', '${role}';
      END IF;
      INSERT INTO workload_before VALUES ('${role}', v_result);`)).join('\n')}
    ${expectAllowedBefore('inactive profile', claims(inactive))}
    ${expectAllowedBefore('user without a profile', claims(noProfile))}

    ${migration}

    ${Object.entries(active).map(([role, uid]) => asActive(uid, `
      IF v_result IS DISTINCT FROM (SELECT result FROM workload_before WHERE profile_role = '${role}') THEN
        RAISE EXCEPTION 'Workload changed for active %', '${role}';
      END IF;`)).join('\n')}
    ${expectRefusal('inactive profile', claims(inactive))}
    ${expectRefusal('user without a profile', claims(noProfile))}
    ${expectRefusal('no signed-in user', noIdentity)}
    ${expectRefusal('service role without a signed-in user', noIdentity, 'service_role')}

    ${migration}
    ROLLBACK;`);
  console.log('TEAM_WORKLOAD_ACTIVE_CALLER_PROOF_PASS');
} finally {
  removeContainer();
}
