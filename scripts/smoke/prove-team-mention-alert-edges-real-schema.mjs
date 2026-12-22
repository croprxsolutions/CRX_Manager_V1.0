#!/usr/bin/env node
/**
 * Real-schema proof for 20270430110000_team_comment_mention_alert_edges.sql (Team Board comment mention alerts:
 * a deactivated teammate was still alerted, a deleted task still sent alerts, and an alert failure could fail the save).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs). App-shaped writes commit as the signed-in user
 * through row-level security.
 *   BEFORE (red):  a deactivated teammate is alerted; a comment on a deleted task alerts; a failing alert fails the save.
 *   APPLY:         POSTFLIGHT_OK (the preflight accepts the live function body).
 *   AFTER (green): normal new and edited comments still alert once; a deactivated teammate gets nothing (and is
 *                  alerted again once reactivated and re-added); a deleted task alerts nobody on a new or edited
 *                  comment; removing and re-adding someone still alerts again; a failing alert write leaves the
 *                  comment saved.
 *
 * Run: node scripts/smoke/prove-team-mention-alert-edges-real-schema.mjs   (needs Docker; never touches live)
 * Prints TEAM_MENTION_ALERT_EDGES_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, docker, psql, scalar, USERS, ROOT, NAME, id, claims } from './undo-paths/harness.mjs';

const CANDIDATE = '20270430110000_team_comment_mention_alert_edges.sql';
const MIGRATION = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const NOTE = id('c1');
const DELETED_NOTE = id('c2');
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;

const asUser = (uid, stmt) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${stmt}; COMMIT;`);
const pings = (uid, note = NOTE) => Number(scalar(`SELECT count(*) FROM public.notifications
  WHERE user_id = '${uid}' AND notification_type = 'mention' AND related_entity_id = '${note}';`));
const all = (note = NOTE) => ({ admin: pings(ADMIN, note), rep: pings(REP, note), driver: pings(DRIVER, note), applicator: pings(APPLICATOR, note) });
const mentions = (...ids) => `ARRAY[${ids.map((u) => `'${u}'`).join(',')}]::text[]`;
const post = (cid, note, ...ids) => asUser(REP, `INSERT INTO public.team_note_comments (id, note_id, created_by, content, mentions)
  VALUES ('${cid}', '${note}', '${REP}', 'hello', ${mentions(...ids)})`);
const edit = (cid, ...ids) => asUser(REP, `UPDATE public.team_note_comments SET content = 'edited', mentions = ${mentions(...ids)} WHERE id = '${cid}'`);
const setActive = (uid, on) => asUser(ADMIN, `UPDATE public.profiles SET is_active = ${on} WHERE id = '${uid}'`);
const clear = () => psql(`DELETE FROM public.notifications WHERE related_entity_id IN ('${NOTE}', '${DELETED_NOTE}');
  DELETE FROM public.team_note_comments WHERE note_id IN ('${NOTE}', '${DELETED_NOTE}');`);
function applyFile(text, name) {
  const host = path.join(tmpdir(), `tmae-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/tmae-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/tmae-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const failAlerts = () => psql(`CREATE OR REPLACE FUNCTION public.proof_fail_alert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'proof: alert write fails'; END $$;
  CREATE TRIGGER proof_fail_alert BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.proof_fail_alert();`);
const restoreAlerts = () => psql('DROP TRIGGER proof_fail_alert ON public.notifications; DROP FUNCTION public.proof_fail_alert();');

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.team_notes (id, title, created_by) VALUES ('${NOTE}', 'Mention proof task', '${ADMIN}');
    INSERT INTO public.team_notes (id, title, created_by) VALUES ('${DELETED_NOTE}', 'Deleted proof task', '${ADMIN}'); COMMIT;`);

  // BEFORE (red).
  post(id('d1'), NOTE, DRIVER);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 0 });
  setActive(APPLICATOR, false);
  edit(id('d1'), DRIVER, APPLICATOR);
  assert.equal(pings(APPLICATOR), 1, 'before: a deactivated teammate is alerted');
  asUser(ADMIN, `UPDATE public.team_notes SET deleted_at = now(), deleted_by = '${ADMIN}' WHERE id = '${DELETED_NOTE}'`);
  post(id('d2'), DELETED_NOTE, DRIVER);
  assert.equal(pings(DRIVER, DELETED_NOTE), 1, 'before: a deleted task still alerts');
  failAlerts();
  const blocked = psql(`BEGIN; ${claims(REP)} SET LOCAL ROLE authenticated;
    INSERT INTO public.team_note_comments (id, note_id, created_by, content, mentions) VALUES ('${id('d3')}', '${NOTE}', '${REP}', 'x', ${mentions(DRIVER)}); COMMIT;`,
  { allowFailure: true });
  assert.notEqual(blocked.status, 0, 'before: a failing alert write fails the comment save');
  assert.match(`${blocked.stderr}`, /proof: alert write fails/);
  restoreAlerts();
  console.log('[before] deactivated teammate alerted, deleted task alerts, a failing alert fails the save');
  clear();
  setActive(APPLICATOR, true);

  // APPLY.
  const applied = applyFile(MIGRATION, 'migration.sql');
  assert.equal(applied.status, 0, applied.out);
  assert.match(applied.out, /POSTFLIGHT_OK/);
  const again = applyFile(MIGRATION.replace('ebb67b7f20a6223d35b8dc14fe28752c', '00000000000000000000000000000000'), 'refused.sql');
  assert.notEqual(again.status, 0);
  assert.match(again.out, /PREFLIGHT_FAIL/);
  console.log('[apply] POSTFLIGHT_OK; a function body that is not the expected one is refused');

  // AFTER (green): normal behavior first.
  post(id('e1'), NOTE, DRIVER, DRIVER);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 0 });
  assert.equal(scalar(`SELECT created_by FROM public.notifications WHERE user_id = '${DRIVER}' AND related_entity_id = '${NOTE}'`), REP);
  edit(id('e1'), DRIVER, APPLICATOR);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 1 });
  edit(id('e1'), DRIVER, APPLICATOR);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 1 });
  console.log('[after] a new comment alerts its mention once; an edit alerts only the added person; an unchanged list alerts nobody');

  edit(id('e1'), DRIVER);
  edit(id('e1'), DRIVER, APPLICATOR);
  assert.equal(pings(APPLICATOR), 2);
  console.log('[after] removing someone and adding them back later still alerts again (accepted behavior)');

  // Deactivated teammate.
  setActive(APPLICATOR, false);
  post(id('e2'), NOTE, APPLICATOR, ADMIN);
  edit(id('e1'), DRIVER, APPLICATOR, APPLICATOR.toUpperCase());
  assert.equal(pings(APPLICATOR), 2, 'deactivated teammate gets nothing');
  assert.equal(pings(ADMIN), 1, 'the active teammate in the same save is still alerted (one comment, one alert)');
  assert.equal(scalar(`SELECT count(*) FROM public.team_note_comments WHERE id IN ('${id('e1')}','${id('e2')}')`), '2');
  console.log('[after] a deactivated teammate gets nothing; an active one in the same comment still does; the comments save');
  setActive(APPLICATOR, true);

  // Deleted task.
  clear();
  post(id('f1'), DELETED_NOTE, DRIVER, ADMIN);
  edit(id('f1'), DRIVER, ADMIN, APPLICATOR);
  assert.deepEqual(all(DELETED_NOTE), { admin: 0, rep: 0, driver: 0, applicator: 0 });
  assert.equal(scalar(`SELECT count(*) FROM public.team_note_comments WHERE id = '${id('f1')}'`), '1');
  console.log('[after] a new or edited comment on a deleted task saves and alerts nobody');
  // A task deleted after the comment exists: the edit alerts nobody, the live task keeps working.
  post(id('f2'), NOTE, DRIVER);
  asUser(ADMIN, `UPDATE public.team_notes SET deleted_at = now(), deleted_by = '${ADMIN}' WHERE id = '${NOTE}'`);
  edit(id('f2'), DRIVER, APPLICATOR);
  assert.equal(pings(APPLICATOR), 0);
  asUser(ADMIN, `UPDATE public.team_notes SET deleted_at = NULL, deleted_by = NULL WHERE id = '${NOTE}'`);
  edit(id('f2'), DRIVER, APPLICATOR, ADMIN);
  assert.equal(pings(ADMIN), 1);
  assert.equal(pings(APPLICATOR), 0, 'someone tagged while the task was deleted is not alerted later');
  console.log('[after] a task deleted after the comment silences edits; restored, alerts work again');

  // Alerts never block the save.
  failAlerts();
  post(id('g1'), NOTE, DRIVER);
  edit(id('g1'), DRIVER, APPLICATOR);
  assert.equal(scalar(`SELECT mentions = ${mentions(DRIVER, APPLICATOR)} FROM public.team_note_comments WHERE id = '${id('g1')}'`), 't');
  restoreAlerts();
  console.log('[after] when writing the alerts fails, the comment and its edit still save');

  assert.equal(scalar(`SELECT bool_or(has_function_privilege(role_name, 'public.notify_mentioned_users_in_comment()', 'EXECUTE'))
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS roles(role_name);`), 'f');
  console.log('\nTEAM_MENTION_ALERT_EDGES_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
