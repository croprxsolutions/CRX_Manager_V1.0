import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// #2715 proof on a real migrated database: reminders, workload and dashboard. Run against a started
// walkthrough from this checkout. Every fixture is invented and rolls back.
const root = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
process.env.CRX_LOCAL_APP_PROFILE = 'screen-walk';
process.env.CRX_LOCAL_APP_LANE = createHash('sha256')
  .update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex').slice(0, 8);
const target = await import('./target.mjs');
const state = Object.fromEntries(readFileSync(new URL('./.state/screen-walk/local.env', import.meta.url), 'utf8')
  .trim().split(/\r?\n/).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
target.assertCleanEnvironment();
target.assertLocalState(state);

const docker = (args, input) => {
  const run = spawnSync('docker', args, { input, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
  return (run.stdout + run.stderr).trim();
};
target.assertLocalDockerEndpoint(docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']));
const container = target.PROJECT + '-db-1';
assert.equal(docker(['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', container]), target.PROJECT);
const psql = sql => docker(['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], sql);

const U = { admin: randomUUID(), alice: randomUUID(), bob: randomUUID(), gone: randomUUID() };
const user = (id, name, role, active) => `
  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${id}', '${id}@reminder-proof.example.test', '{"full_name":"${name}"}');
  INSERT INTO public.profiles (id, email, full_name, role, is_active)
    VALUES ('${id}', '${id}@reminder-proof.example.test', '${name}', '${role}', ${active})
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, role = EXCLUDED.role, is_active = EXCLUDED.is_active;`;
const as = id => `
  SELECT set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);
  SELECT set_config('request.jwt.claim.sub', '${id}', true);
  SET LOCAL ROLE authenticated;`;
const asAuthor = `SELECT set_config('request.jwt.claims', '{"sub":"${U.alice}"}', true); SELECT set_config('request.jwt.claim.sub', '${U.alice}', true);`; // note triggers log the acting user
const asCron = `RESET ROLE; SELECT set_config('request.jwt.claims', '', true); SELECT set_config('request.jwt.claim.sub', '', true);`;
// note(title, type, due offset or null, assignee, extra columns)
const note = (title, type, due, assignee, extra = '') => `
  INSERT INTO public.team_notes (title, note_type, priority, due_date, assigned_to, created_by${extra ? ', ' + extra.split('=')[0] : ''})
  VALUES ('${title}', '${type}', 'low', ${due === null ? 'NULL' : `(SELECT d FROM t_today) + ${due}`}, ${assignee ? `'${assignee}'` : 'NULL'}, '${U.alice}'${extra ? ', ' + extra.split('=')[1] : ''});`;
const expect = (label, sql, want) => `
DO $p$ DECLARE got text; BEGIN
  ${sql.includes('INTO got') ? sql : `SELECT (${sql})::text INTO got;`}
  IF got IS DISTINCT FROM '${want}' THEN RAISE EXCEPTION 'FAIL % : got %, want ${want}', '${label}', got; END IF;
  RAISE NOTICE 'PASS %', '${label}';
END $p$;`;
const sent = (title, who) => `(SELECT string_agg(n.title, ' | ' ORDER BY n.title) FROM public.notifications n JOIN public.team_notes tn ON tn.id = n.related_entity_id
  WHERE n.notification_type = 'task_due_reminder' AND tn.title = '${title}' AND n.user_id = '${who}')`;
const count = title => `(SELECT count(*) FROM public.notifications n JOIN public.team_notes tn ON tn.id = n.related_entity_id
  WHERE n.notification_type = 'task_due_reminder' AND tn.title = '${title}')`;

const out = psql(`
\\set QUIET on
SET client_min_messages = notice;
BEGIN;
-- Drain reminders already due for rows outside this proof, so the counts below see only the fixtures (rolled back).
SELECT public.send_team_note_due_reminders();
SET LOCAL session_replication_role = replica; -- invented users only; triggers back on before any note
${user(U.admin, 'Invented Proof Admin', 'admin', true)}
${user(U.alice, 'Invented Alice', 'sales_rep', true)}
${user(U.bob, 'Invented Bob', 'sales_rep', true)}
${user(U.gone, 'Invented Inactive', 'sales_rep', false)}
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE t_today AS SELECT (now() AT TIME ZONE 'America/Chicago')::date AS d;
GRANT SELECT ON t_today TO authenticated;
${asAuthor}
${note('P-before', 'todo', 3, U.bob)}
${note('P-dueday-unassigned', 'todo', 0, null)}
${note('P-after-note', 'note', -2, U.bob)}
${note('P-ann-after', 'announcement', -2, U.bob)}
${note('P-ann-before', 'announcement', 3, U.bob)}
${note('P-ann-today', 'announcement', 0, U.bob)}
${note('P-ann-undated', 'announcement', null, U.bob)}
${note('P-done', 'todo', 0, U.bob, 'is_completed=true')}
${note('P-deleted', 'todo', 0, U.bob, 'deleted_at=now()')}
${note('P-inactive-assignee', 'todo', 0, U.gone)}
${note('P-tomorrow', 'todo', 1, U.bob)}
${note('P-undated', 'todo', null, U.bob)}
${asCron}
${expect('first run sends exactly the 6 due reminders', `SELECT public.send_team_note_due_reminders()::text INTO got;`, '6')}
${expect('3 days before goes to the assignee', sent('P-before', U.bob), 'Due in 3 days')}
${expect('due day of an unassigned item goes to the creator', sent('P-dueday-unassigned', U.alice), 'Due today')}
${expect('2 days after a dated note', sent('P-after-note', U.bob), 'Overdue by 2 days')}
${expect('announcement: no after-reminder', count('P-ann-after'), '0')}
${expect('announcement 3 days before', sent('P-ann-before', U.bob), 'Announcement ends in 3 days')}
${expect('announcement on its last day', sent('P-ann-today', U.bob), 'Announcement ends today')}
${expect('inactive assignee: the creator gets it', sent('P-inactive-assignee', U.alice), 'Due today')}
${expect('completed, deleted, tomorrow and undated get none',
  `(SELECT ${count('P-done')} + ${count('P-deleted')} + ${count('P-tomorrow')} + ${count('P-undated')} + ${count('P-ann-undated')})`, '0')}
${expect('reminder is a system notice (no sender)', `(SELECT count(*) FROM public.notifications WHERE notification_type = 'task_due_reminder' AND created_by IS NOT NULL)`, '0')}
${expect('second run the same day sends nothing', `SELECT public.send_team_note_due_reminders()::text INTO got;`, '0')}
${asAuthor}
UPDATE public.team_notes SET due_date = (SELECT d FROM t_today) WHERE title = 'P-tomorrow';
${asCron}
${expect('moving a date to today sends that day once', `SELECT public.send_team_note_due_reminders()::text INTO got;`, '1')}
${asAuthor}
UPDATE public.team_notes SET is_completed = false WHERE title = 'P-done';
${asCron}
${expect('reopened item gets the remaining reminder', `SELECT public.send_team_note_due_reminders()::text INTO got;`, '1')}
SAVEPOINT denied;
${as(U.bob)}
DO $p$ BEGIN
  PERFORM public.send_team_note_due_reminders();
  RAISE EXCEPTION 'FAIL a signed-in user ran the reminder sweep';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS a signed-in user cannot run the sweep';
END $p$;
ROLLBACK TO SAVEPOINT denied;
SAVEPOINT reads;
${as(U.bob)}
${expect('non-admin sees no ledger rows', '(SELECT count(*) FROM public.team_note_due_reminders)', '0')}
DO $p$ BEGIN
  INSERT INTO public.team_note_due_reminders (note_id, due_date, reminder_kind, recipient_id)
  SELECT id, due_date, 'due_day', created_by FROM public.team_notes WHERE title = 'P-undated';
  RAISE EXCEPTION 'FAIL a signed-in user wrote the ledger';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS a signed-in user cannot write the ledger';
END $p$;
ROLLBACK TO SAVEPOINT reads;
SAVEPOINT admin_reads;
${as(U.admin)}
${expect('admin reads the ledger', `(SELECT (count(*) >= 8)::text FROM public.team_note_due_reminders)`, 'true')}
${expect('workload: Bob open (before, after-note, ann-before, ann-today, ann-undated, tomorrow, undated, reopened done; not the expired announcement)',
  `(SELECT (w->>'open_tasks') FROM jsonb_array_elements(public.get_team_workload()) w WHERE w->>'id' = '${U.bob}')`, '8')}
${expect('workload: Bob overdue is only the dated note (expired announcement excluded)',
  `(SELECT (w->>'overdue_tasks') FROM jsonb_array_elements(public.get_team_workload()) w WHERE w->>'id' = '${U.bob}')`, '1')}
ROLLBACK TO SAVEPOINT admin_reads;
${asCron}
${asAuthor}
UPDATE public.team_notes SET is_pinned = true, priority = 'urgent', assigned_to = '${U.admin}' WHERE title IN ('P-ann-after', 'P-ann-today');
${as(U.admin)}
${expect('dashboard drops the expired pinned urgent announcement',
  `(SELECT count(*) FROM jsonb_array_elements(public.operational_dashboard_summary()->'team_action_items') i WHERE i->>'title' = 'P-ann-after')`, '0')}
${expect('dashboard keeps the current pinned announcement',
  `(SELECT count(*) FROM jsonb_array_elements(public.operational_dashboard_summary()->'team_action_items') i WHERE i->>'title' = 'P-ann-today')`, '1')}
ROLLBACK;
`);
const passes = out.split(/\r?\n/).filter(line => line.includes('PASS'));
console.log(passes.join('\n'));
assert.equal(passes.length, 21, 'Every #2715 proof case must report PASS');
console.log('ALL #2715 DATABASE PROOF CASES PASSED');
