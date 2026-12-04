import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'rolldown';
import { createClient } from '@supabase/supabase-js';

// #3037 proof on a real migrated database: the database owns team_notes.updated_at, and the Team Board
// edit save (the real updateTeamNote, through the real local API) refuses stale edits and treats a retry
// of a landed save as saved. Run against a started walkthrough from this checkout
// (`node scripts/local-app/walkthrough.mjs start`). Every user and row is invented
// (@edit-stamp-proof.example.test) and stays only in this lane's local test database.
const root = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
process.env.CRX_LOCAL_APP_PROFILE = 'screen-walk';
process.env.CRX_LOCAL_APP_LANE = createHash('sha256')
  .update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex').slice(0, 8);
const target = await import('./target.mjs');
const state = Object.fromEntries(readFileSync(new URL('./.state/screen-walk/local.env', import.meta.url), 'utf8')
  .trim().split(/\r?\n/).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
target.assertCleanEnvironment();
target.assertLocalState(state);
assert.match(new URL(state.LOCAL_API_URL).hostname, /^(127\.0\.0\.1|localhost)$/, 'local API only');

const docker = (args, input) => {
  const run = spawnSync('docker', args, { input, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
  return (run.stdout + run.stderr).trim();
};
// Pin the checked Docker address so a context switch mid-run cannot send SQL elsewhere.
const host = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
target.assertLocalDockerEndpoint(host);
const container = target.PROJECT + '-db-1';
assert.equal(docker(['-H', host, 'inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', container]), target.PROJECT);
const psqlArgs = ['-H', host, 'exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
const psql = sql => docker(psqlArgs, sql);
const psqlAsync = sql => new Promise((resolve) => {
  const child = spawn('docker', psqlArgs);
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  child.on('close', status => resolve({ status, out: out.trim() }));
  child.stdin.end(sql);
});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

let failures = 0;
const check = (label, ok, detail = '') => {
  if (ok) console.log(`PASS ${label}`);
  else { failures++; console.log(`FAIL ${label}${detail ? ` : ${detail}` : ''}`); }
};

// ─── Invented users: alice (sales rep, creator), boss (admin), carol (sales rep, not the creator) ───
const service = createClient(state.LOCAL_API_URL, state.LOCAL_SERVICE_KEY, { auth: { persistSession: false } });
const password = randomUUID();
const tag = randomUUID().slice(0, 8);
async function makeUser(name, role) {
  const email = `${name}-${tag}@edit-stamp-proof.example.test`;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `${name} ${tag} (invented)` } });
  if (error) throw error;
  const id = data.user.id;
  // The profile role lock lets only an admin set a role: act as the lane's seeded admin.
  psql(`SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM public.profiles WHERE email = '${state.LOCAL_TEST_EMAIL}'))::text, false);
        INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES ('${id}', '${email}', '${name} ${tag} (invented)', '${role}', true)
        ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = true, full_name = EXCLUDED.full_name;`);
  const client = createClient(state.LOCAL_API_URL, state.LOCAL_ANON_KEY, { auth: { persistSession: false } });
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw signIn.error;
  return { id, client };
}
// Removes this run's invented accounts and notes (its tag only, so a parallel run is left alone).
async function removeProofData() {
  const users = `SELECT id FROM auth.users WHERE email LIKE '%-${tag}@edit-stamp-proof.example.test'`;
  const notes = `SELECT id FROM public.team_notes WHERE created_by IN (${users})`;
  // Triggers off so the delete is not logged against a missing user; children removed by hand.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    ${['note_activity_log', 'team_note_attachments', 'team_note_comments', 'team_note_tags', 'team_note_due_reminders']
      .map(t => `DELETE FROM public.${t} WHERE note_id IN (${notes});`).join(' ')}
    DELETE FROM public.team_notes WHERE created_by IN (${users});
    COMMIT;`);
  for (const id of psql(`${users};`).split(/\s+/).filter(Boolean)) {
    const { error } = await service.auth.admin.deleteUser(id);
    if (error) throw error;
  }
}
let alice, boss, carol;
try {
  alice = await makeUser('alice', 'sales_rep');
  boss = await makeUser('boss', 'admin');
  carol = await makeUser('carol', 'sales_rep');
} catch (error) {
  await removeProofData();
  throw error;
}

// ─── The real updateTeamNote, bundled with its db import pointed at a per-call signed-in client ───
const work = mkdtempSync(path.join(tmpdir(), 'edit-stamp-proof-'));
const shim = path.join(work, 'db-shim.mjs');
writeFileSync(shim, `
export const supabase = new Proxy({}, { get: (_t, key) => globalThis.__proofClient[key] });
${readFileSync(path.join(root, 'src/lib/db.ts'), 'utf8').match(/export function checkMutationResult[\s\S]*?\r?\n}\r?\n/)[0]
  .replace(/\(\s*result: \{[^)]*\},\s*operation: string\s*\): void/, '(result, operation)')}`);
const bundle = path.join(work, 'save-team-note.mjs');
await build({
  input: path.join(root, 'src/components/team/saveTeamNote.ts'),
  platform: 'node',
  external: id => !id.startsWith('.') && !path.isAbsolute(id),
  plugins: [{ name: 'db-shim', resolveId: source => (/\/lib\/db$/.test(source) ? shim : null) }],
  logLevel: 'warn',
  output: { file: bundle, format: 'esm' },
});
const { updateTeamNote } = await import(pathToFileURL(bundle).href);
const save = (who, opened, fields) => { globalThis.__proofClient = who.client; return updateTeamNote(opened, fields); };
const outcome = async (who, opened, fields) => {
  try { return await save(who, opened, fields); } catch (error) { return `threw: ${error.message}`; }
};

const boardRead = async (who, id) => {
  // The board's own read: select('*'), no reformatting of updated_at.
  const { data, error } = await who.client.from('team_notes').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
};
const formOf = note => ({
  title: note.title, content: note.content || null, note_type: note.note_type, priority: note.priority,
  assigned_to: note.assigned_to || null, due_date: note.due_date || null,
  linked_entity_type: note.linked_entity_type || null, linked_entity_id: note.linked_entity_id || null,
});
const newNote = (title, stamp = '2026-12-01 15:00:00.123456+00') => {
  const id = randomUUID();
  psql(`
    SELECT set_config('request.jwt.claims', '{"sub":"${alice.id}"}', false);
    INSERT INTO public.team_notes (id, title, note_type, priority, created_by, linked_entity_type, linked_entity_id, updated_at)
    VALUES ('${id}', '${title}', 'todo', 'low', '${alice.id}', 'customer', '${randomUUID()}', '${stamp}');`);
  return id;
};
const stampOf = id => psql(`SELECT updated_at FROM public.team_notes WHERE id = '${id}';`);
const as = id => `SELECT set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);
  SELECT set_config('request.jwt.claim.sub', '${id}', true); SET LOCAL ROLE authenticated;`;

try {
  // ─── 1 + 2: every changing writer moves the stamp strictly later; no-ops and stamp-only writes do not ───
  const n1 = newNote('Proof 1');
  const sql1 = psql(`
    BEGIN;
    ${as(alice.id)}
    CREATE TEMP TABLE s (ord serial, step text, at timestamptz) ON COMMIT DROP;
    INSERT INTO s (step, at) SELECT 'start', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET title = 'Proof 1 edited', updated_at = '2000-01-01' WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'edit with an old client stamp', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET is_pinned = true WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'pin (same now() as the edit)', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET is_pinned = true WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'pin again (no-op)', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET updated_at = '2099-01-01' WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'stamp-only write (no-op)', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET content = 'x' WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'content NULL to value', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET content = NULL WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'content value to NULL', updated_at FROM team_notes WHERE id = '${n1}';
    SELECT complete_team_note('${n1}', true, NULL);
    INSERT INTO s (step, at) SELECT 'complete_team_note', updated_at FROM team_notes WHERE id = '${n1}';
    SELECT complete_team_note('${n1}', true, NULL);
    INSERT INTO s (step, at) SELECT 'complete_team_note again (no-op)', updated_at FROM team_notes WHERE id = '${n1}';
    UPDATE team_notes SET deleted_at = now(), deleted_by = '${alice.id}' WHERE id = '${n1}';
    INSERT INTO s (step, at) SELECT 'soft delete', updated_at FROM team_notes WHERE id = '${n1}';
    SELECT step || '|' || CASE WHEN at > lag(at) OVER (ORDER BY ord) THEN 'later' WHEN at = lag(at) OVER (ORDER BY ord) THEN 'same' ELSE 'start' END
      FROM s ORDER BY ord;
    ROLLBACK;`).split(/\r?\n/).filter(line => line.includes('|'));
  const want = {
    'start': 'start', 'edit with an old client stamp': 'later', 'pin (same now() as the edit)': 'later',
    'pin again (no-op)': 'same', 'stamp-only write (no-op)': 'same', 'content NULL to value': 'later',
    'content value to NULL': 'later', 'complete_team_note': 'later', 'complete_team_note again (no-op)': 'same',
    'soft delete': 'later',
  };
  for (const line of sql1) {
    const [step, got] = line.split('|');
    check(`1/2 ${step}: ${want[step]}`, got === want[step], `got ${got}`);
  }
  check('1/2 every step reported', sql1.length === Object.keys(want).length, sql1.join('; '));

  // ─── 3: two editors from the same opened stamp; the second waits on the first's row lock ───
  for (const firstEnds of ['COMMIT', 'ROLLBACK']) {
    const n3 = newNote(`Proof 3 ${firstEnds}`);
    const opened = stampOf(n3);
    const first = psqlAsync(`BEGIN; ${as(alice.id)}
      UPDATE team_notes SET title = 'from alice' WHERE id = '${n3}' AND updated_at = '${opened}' AND deleted_at IS NULL;
      SELECT pg_sleep(3); ${firstEnds};`);
    await delay(1000);
    const pending = psqlAsync(`BEGIN; ${as(boss.id)}
      WITH u AS (UPDATE team_notes SET title = 'from boss' WHERE id = '${n3}' AND updated_at = '${opened}' AND deleted_at IS NULL RETURNING 1)
      SELECT 'rows=' || count(*) FROM u; COMMIT;`);
    // Observe the wait itself: the second session shows up blocked on a lock while the first still holds the row.
    let waited = false;
    for (let i = 0; i < 15 && !waited; i++) {
      waited = psql(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%''from boss''%' AND pid <> pg_backend_pid();`) === '1';
      if (!waited) await delay(100);
    }
    const second = await pending;
    const firstRun = await first;
    check(`3 (${firstEnds}) first session ran`, firstRun.status === 0, firstRun.out);
    check(`3 (${firstEnds}) second session waited on the lock`, waited);
    const rows = /rows=(\d+)/.exec(second.out)?.[1];
    const title = psql(`SELECT title FROM team_notes WHERE id = '${n3}';`);
    if (firstEnds === 'COMMIT') check('3 first commits: second updates 0 rows, first save kept', rows === '0' && title === 'from alice', `${second.out} / ${title}`);
    else check('3 first rolls back: second updates 1 row', rows === '1' && title === 'from boss', `${second.out} / ${title}`);
  }

  // ─── 4: real API, real helper, real board read ───
  const n4 = newNote('Proof 4');
  const opened4 = await boardRead(alice, n4);
  check('4 board read keeps the microsecond stamp', /\.123456/.test(opened4.updated_at), opened4.updated_at);
  const draft4 = { ...formOf(opened4), title: 'Proof 4 edited' };
  check('4 uncontested edit saves', await outcome(alice, opened4, draft4) === 'saved');
  const after4 = stampOf(n4);
  check('4 same draft sent again from the old stamp: saved', await outcome(alice, opened4, draft4) === 'saved');
  check('4 ... and nothing written', stampOf(n4) === after4);
  check('4 revised draft from the old stamp: conflict', await outcome(alice, opened4, { ...draft4, priority: 'high' }) === 'conflict');
  check('4 ... and nothing written', stampOf(n4) === after4 && psql(`SELECT priority FROM team_notes WHERE id = '${n4}';`) === 'low');

  // ─── 5: someone else changed, pinned or deleted the task after the form opened ───
  const n5 = newNote('Proof 5');
  const opened5 = await boardRead(alice, n5);
  globalThis.__proofClient = boss.client;
  await boss.client.from('team_notes').update({ linked_entity_id: randomUUID() }).eq('id', n5).select().then(r => assert.ifError(r.error));
  check('5 other user changed only the link id: conflict', await outcome(alice, opened5, { ...formOf(opened5), title: 'mine' }) === 'conflict');
  check('5 ... and nothing written', psql(`SELECT title FROM team_notes WHERE id = '${n5}';`) === 'Proof 5');

  const n5b = newNote('Proof 5b');
  const opened5b = await boardRead(alice, n5b);
  await boss.client.from('team_notes').update({ is_pinned: true }).eq('id', n5b).select().then(r => assert.ifError(r.error));
  check('5 other user pinned: a changed form gets conflict', await outcome(alice, opened5b, { ...formOf(opened5b), title: 'mine' }) === 'conflict');
  check('5 other user pinned: an unchanged form gets saved', await outcome(alice, opened5b, formOf(opened5b)) === 'saved');
  check('5 ... and nothing written', psql(`SELECT title FROM team_notes WHERE id = '${n5b}';`) === 'Proof 5b');

  const n5c = newNote('Proof 5c');
  const opened5c = await boardRead(alice, n5c);
  await boss.client.from('team_notes').update({ deleted_at: new Date().toISOString(), deleted_by: boss.id }).eq('id', n5c).select().then(r => assert.ifError(r.error));
  check('5 soft-deleted: a changed form gets gone', await outcome(alice, opened5c, { ...formOf(opened5c), title: 'mine' }) === 'gone');
  check('5 soft-deleted: an unchanged form gets gone', await outcome(alice, opened5c, formOf(opened5c)) === 'gone');
  check('5 ... and nothing written', psql(`SELECT title FROM team_notes WHERE id = '${n5c}';`) === 'Proof 5c');

  // ─── 6: a signed-in user who may not edit (not the creator, not an admin) ───
  const n6 = newNote('Proof 6');
  const opened6 = await boardRead(carol, n6);
  const before6 = stampOf(n6);
  check('6 non-editor with a different draft: told they can no longer edit',
    await outcome(carol, opened6, { ...formOf(opened6), title: 'not mine' }) === 'threw: You can no longer edit this task');
  check('6 non-editor whose form already matches: saved', await outcome(carol, opened6, formOf(opened6)) === 'saved');
  check('6 ... and nothing written', stampOf(n6) === before6 && psql(`SELECT title FROM team_notes WHERE id = '${n6}';`) === 'Proof 6');
} finally {
  rmSync(work, { recursive: true, force: true });
  await removeProofData();
}

console.log(failures ? `FAILED ${failures} check(s)` : 'ALL PASS');
process.exit(failures ? 1 : 0);
