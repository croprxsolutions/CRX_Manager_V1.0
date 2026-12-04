#!/usr/bin/env node
/**
 * Real-schema proof for 20270417055000_team_comment_mention_on_edit.sql (#2961: an @mention added by editing a
 * Team Board comment sent no notification).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs). App-shaped writes commit as the signed-in
 * user through row-level security; one privileged write checks attribution when no user is signed in.
 *   BEFORE (red):  a new comment notifies its mention; an edit that adds a mention notifies nobody.
 *   APPLY:         POSTFLIGHT_OK.
 *   AFTER (green): a new comment notifies each mention once (a repeated id too); an edit notifies only the newly
 *                  added person, not people already mentioned; a text-only edit, a removal, and an edit of a deleted
 *                  comment notify nobody; an admin's edit names the admin. Also checks legacy arrays,
 *                  alternate UUID spellings, unknown profiles, editor permissions and trigger grants.
 *   MUTATION:      putting the INSERT-only trigger back stops edits notifying again.
 *
 * Run: node scripts/smoke/prove-2961-comment-mention-on-edit-real-schema.mjs   (needs Docker; never touches live)
 * Prints COMMENT_MENTION_ON_EDIT_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, docker, psql, scalar, USERS, ROOT, NAME, id, claims } from './undo-paths/harness.mjs';

const CANDIDATE = '20270417055000_team_comment_mention_on_edit.sql';
const MIGRATION = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const NOTE = id('c1');
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;

const asUser = (uid, stmt) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${stmt}; COMMIT;`);
const pings = (uid) => Number(scalar(`SELECT count(*) FROM public.notifications
  WHERE user_id = '${uid}' AND notification_type = 'mention' AND related_entity_id = '${NOTE}';`));
const all = () => ({ admin: pings(ADMIN), rep: pings(REP), driver: pings(DRIVER), applicator: pings(APPLICATOR) });
const mentions = (...ids) => `ARRAY[${ids.map((u) => u === null ? 'NULL' : `'${u}'`).join(',')}]::text[]`;
const profileName = (uid) => scalar(`SELECT full_name FROM public.profiles WHERE id = '${uid}'`);
const messageFrom = (uid) => `${profileName(uid)} mentioned you in "Mention proof task"`;
const post = (cid, ...ids) => asUser(REP, `INSERT INTO public.team_note_comments (id, note_id, created_by, content, mentions)
  VALUES ('${cid}', '${NOTE}', '${REP}', 'hello', ${mentions(...ids)})`);
const edit = (uid, cid, ...ids) => asUser(uid, `UPDATE public.team_note_comments SET content = 'edited', mentions = ${mentions(...ids)} WHERE id = '${cid}'`);
function applyFile(text, name) {
  const host = path.join(tmpdir(), `cme-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/cme-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/cme-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  // The note activity trigger records auth.uid(), so the fixture note is written as the signed-in admin.
  psql(`BEGIN; ${claims(ADMIN)} INSERT INTO public.team_notes (id, title, created_by) VALUES ('${NOTE}', 'Mention proof task', '${ADMIN}'); COMMIT;`);

  // BEFORE (red).
  post(id('d1'), DRIVER);
  edit(REP, id('d1'), DRIVER, APPLICATOR);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 0 });
  console.log('[before] a new comment notifies its mention; adding a mention by editing notifies nobody');
  psql(`DELETE FROM public.notifications WHERE related_entity_id = '${NOTE}'; DELETE FROM public.team_note_comments WHERE note_id = '${NOTE}';`);

  // PREFLIGHT: a second (edit) trigger from another fix would double every alert, so the file refuses it.
  psql(`CREATE TRIGGER notify_on_comment_mention_update AFTER UPDATE OF mentions ON public.team_note_comments
    FOR EACH ROW EXECUTE FUNCTION public.notify_mentioned_users_in_comment();`);
  const refused = applyFile(MIGRATION, 'refused.sql');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, /PREFLIGHT_FAIL/);
  psql('DROP TRIGGER notify_on_comment_mention_update ON public.team_note_comments;');
  console.log('[preflight] a second edit trigger on the function is refused; nothing changed');

  // APPLY.
  const applied = applyFile(MIGRATION, 'migration.sql');
  assert.equal(applied.status, 0, applied.out);
  assert.match(applied.out, /POSTFLIGHT_OK/);
  console.log('[apply] POSTFLIGHT_OK');

  // AFTER (green).
  post(id('d2'), DRIVER, DRIVER);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 0 });
  assert.equal(scalar(`SELECT created_by FROM public.notifications WHERE user_id = '${DRIVER}' AND related_entity_id = '${NOTE}';`), REP,
    'a new comment names its signed-in poster as sender');
  console.log('[after] a new comment notifies its mention once, even with the id repeated, sent by the poster');

  edit(REP, id('d2'), DRIVER, APPLICATOR);
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 1 });
  assert.deepEqual(JSON.parse(scalar(`SELECT json_build_object('message', message, 'title', title, 'entity', related_entity_type)
    FROM public.notifications WHERE user_id = '${APPLICATOR}' AND related_entity_id = '${NOTE}' AND notification_type = 'mention';`)),
    { message: messageFrom(REP), title: 'You were mentioned', entity: 'team_note' });
  assert.equal(scalar(`SELECT created_by FROM public.notifications WHERE user_id = '${APPLICATOR}' AND related_entity_id = '${NOTE}';`), REP,
    'the notification records the editor as its sender');
  console.log('[after] an edit that adds a mention notifies only the new person, with the usual wording; the driver is not notified twice');

  asUser(REP, `UPDATE public.team_note_comments SET content = 'text only' WHERE id = '${id('d2')}'`);
  edit(REP, id('d2'), DRIVER, APPLICATOR);
  assert.equal(scalar(`SELECT content FROM public.team_note_comments WHERE id = '${id('d2')}'`), 'edited');
  edit(REP, id('d2'), DRIVER);
  assert.equal(scalar(`SELECT mentions = ${mentions(DRIVER)} FROM public.team_note_comments WHERE id = '${id('d2')}'`), 't');
  assert.deepEqual(all(), { admin: 0, rep: 0, driver: 1, applicator: 1 });
  console.log('[after] a text-only edit, an unchanged list, and a removed mention notify nobody');

  edit(ADMIN, id('d2'), DRIVER, ADMIN);
  assert.deepEqual(all(), { admin: 1, rep: 0, driver: 1, applicator: 1 });
  assert.equal(scalar(`SELECT message FROM public.notifications WHERE user_id = '${ADMIN}' AND related_entity_id = '${NOTE}';`),
    messageFrom(ADMIN));
  console.log('[after] an admin editing someone else\'s comment is named as the one who mentioned');

  asUser(REP, `UPDATE public.team_note_comments SET deleted_at = now() WHERE id = '${id('d2')}'`);
  edit(ADMIN, id('d2'), DRIVER, ADMIN, REP);
  assert.equal(scalar(`SELECT '${REP}' = ANY(mentions) FROM public.team_note_comments WHERE id = '${id('d2')}'`), 't');
  asUser(ADMIN, `UPDATE public.team_note_comments SET deleted_at = NULL, mentions = ${mentions(DRIVER, ADMIN, REP, APPLICATOR)}
    WHERE id = '${id('d2')}'`);
  assert.equal(scalar(`SELECT deleted_at IS NULL AND '${APPLICATOR}' = ANY(mentions)
    FROM public.team_note_comments WHERE id = '${id('d2')}'`), 't');
  assert.deepEqual(all(), { admin: 1, rep: 0, driver: 1, applicator: 1 });
  console.log('[after] editing a deleted comment, including an edit that restores it, notifies nobody');

  edit(DRIVER, id('d2'), DRIVER, ADMIN, REP, APPLICATOR, id('ff'));
  assert.equal(scalar(`SELECT '${id('ff')}' = ANY(mentions) FROM public.team_note_comments WHERE id = '${id('d2')}'`), 'f');
  assert.equal(scalar(`SELECT bool_or(has_function_privilege(role_name, 'public.notify_mentioned_users_in_comment()', 'EXECUTE'))
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS roles(role_name);`), 'f');
  console.log('[after] a teammate cannot edit someone else\'s comment or execute the trigger function directly');

  asUser(REP, `INSERT INTO public.team_note_comments (id, note_id, created_by, content, mentions)
    VALUES ('${id('d4')}', '${NOTE}', '${REP}', 'legacy null mentions', NULL)`);
  edit(REP, id('d4'), null, 'not-a-uuid', id('ff'), DRIVER.toUpperCase(), DRIVER);
  assert.deepEqual(all(), { admin: 1, rep: 0, driver: 2, applicator: 1 });
  psql(`BEGIN; SET LOCAL ROLE service_role;
    UPDATE public.team_note_comments SET mentions = ${mentions(DRIVER, APPLICATOR, APPLICATOR.toUpperCase())}
    WHERE id = '${id('d4')}'; COMMIT;`);
  assert.deepEqual(all(), { admin: 1, rep: 0, driver: 2, applicator: 2 });
  assert.deepEqual(JSON.parse(scalar(`SELECT json_agg(DISTINCT message) FROM public.notifications
    WHERE user_id = '${APPLICATOR}' AND related_entity_id = '${NOTE}';`)), [messageFrom(REP)]);
  console.log('[after] null, malformed and missing IDs are ignored, alternate UUID spellings deduplicate, and server edits name the author');

  // MUTATION: the old INSERT-only trigger stops edits notifying.
  psql(`DROP TRIGGER notify_on_comment_mention ON public.team_note_comments;
    CREATE TRIGGER notify_on_comment_mention AFTER INSERT ON public.team_note_comments
    FOR EACH ROW EXECUTE FUNCTION public.notify_mentioned_users_in_comment();`);
  post(id('d3'), DRIVER);
  edit(REP, id('d3'), DRIVER, APPLICATOR);
  assert.deepEqual(all(), { admin: 1, rep: 0, driver: 3, applicator: 2 });
  console.log('[mutation] with the INSERT-only trigger back, the added applicator gets nothing (the checks above catch it)');

  console.log('\nCOMMENT_MENTION_ON_EDIT_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
