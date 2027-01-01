#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270507080000_field_billing_list_and_double_bill.sql.
 * Contract: docs/plans/field-application/CONTRACT-field-billing.md, "After PR 2: the list and the double-bill check".
 *
 * It needs 20270504070000 (Watchdog label units) and 20270507023000 (field job invoices). Every migration between the billing preview and this one is applied first, in order.
 *   FIELDBILL_CONTAINER=fbill-proof node scripts/smoke/prove-field-billing-list-and-double-bill-real-schema.mjs
 * Every flag is read before and after the apply. Invented data only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

if (!process.env.FIELDBILL_CONTAINER) throw new Error('Set FIELDBILL_CONTAINER: this proof keeps its container and resets it from a template.');
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { applyAsOneMessage, docker, NAME, psql, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const migration = (name) => path.join(ROOT, 'supabase', 'migrations', name);
const smokeFile = (name) => path.join(ROOT, 'scripts', 'smoke', name);
const MINE = '20270507080000_field_billing_list_and_double_bill.sql';
const INVOICES = '20270507023000_field_job_invoices.sql';
// The migrations between the preview, which prove() applies, and this one, in order.
const BETWEEN = readdirSync(migration('')).filter((x) => x.endsWith('.sql') && x > path.basename(CANDIDATE) && x < MINE).sort();
const MINE_REVERSE = smokeFile('field-billing-list-and-double-bill-reverse.sql');
const MINE_HASH = createHash('sha256').update(readFileSync(migration(MINE), 'utf8').replaceAll('\r\n', '\n'), 'utf8').digest('hex');
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', '3.4-list-and-double-bill');

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/FIELD_\w+: [^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 200)])[0].trim());
const applyMine = () => errorOf(applyAsOneMessage(migration(MINE), { allowFailure: true }));
const runFile = (file) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), allowFailure: true });
function applyFirst(file) {
  const r = applyAsOneMessage(file, { allowFailure: true });
  assert.equal(r.status, 0, `${path.basename(file)} failed:\n${r.stderr}`);
}

async function cases(x) {
  const { same, call, rpc, code, val, asFixture, nid, SOLE, HALF, THIRDS, mkProduct, mkJob, tank, pass, close, spray, preview, attemptAnon, TUE, WED, ADMIN, REP, APP, DENIED_REP, INACTIVE_ADMIN } = x;
  const refusedEarly = applyMine();
  for (const file of BETWEEN.filter((x) => x >= INVOICES)) applyFirst(migration(file));
  const SWEEP = 'refresh_watchdog_flags(uuid,numeric,numeric,text)';
  psql(`ALTER FUNCTION public.${SWEEP} RENAME TO set_aside;`); const refusedUnits = applyMine(); psql(`ALTER FUNCTION public.${SWEEP.replace('refresh_watchdog_flags', 'set_aside')} RENAME TO refresh_watchdog_flags;`);
  same('W1', 'The apply is refused, and changes nothing, before the invoice step and without the Watchdog units change it starts from',
    'apply 20270507023000 (field job invoices) first | apply 20270504070000 (Watchdog label units) first',
    [refusedEarly, refusedUnits].map((r) => r.replace('FIELD_BILLING_LIST_PREFLIGHT: ', '')).join(' | '));

  const startDate = (day) => asFixture(`UPDATE public.app_settings SET setting_value='${day}' WHERE setting_key='field_billing_start_date';`);
  startDate('2026-01-01');
  const job = (split) => { const J = mkJob({ fields: [{ acres: 12, split }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }] }); return J; };
  const sprayed = (split = SOLE, day = TUE) => { const J = job(split); spray(J, [12], { day }); return J; };
  const make = (J) => { call(ADMIN, `public.invoice_field_job('${J.job}'::uuid,'${preview(J).state}',NULL,'make-${nid()}')`, `make ${J.job}`); return J; };
  const sendBack = (J) => { const { set } = call(ADMIN, `public.get_field_job_invoices('${J.job}'::uuid)`, 'look'); call(ADMIN, `public.return_field_job_invoices('${J.job}'::uuid,'${set.invoice_group_id}'::uuid,'${set.group_state}','wrong amount','back-${nid()}')`, 'back'); return J; };
  const columns = val("SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) FROM pg_attribute WHERE attrelid='public.invoices'::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='';");
  // A copy of one of a job's live invoices, on that job or another, as another writer would have left it.
  const copyInvoice = (from, onto, changes = {}) => { const id = nid();
    asFixture(`INSERT INTO public.invoices(${columns}) SELECT ${columns} FROM (SELECT (jsonb_populate_record(i, jsonb_build_object('id','${id}','invoice_number','COPY-${id.slice(-8)}','job_id','${onto.job}','invoice_group_id',NULL) || '${JSON.stringify(changes)}'::jsonb)).*
      FROM public.invoices i WHERE i.job_id='${from.job}' AND i.status NOT IN ('voided','cancelled') ORDER BY i.id LIMIT 1) copy;`);
    return id; };
  const ordinary = () => { const J = job(SOLE); asFixture(`UPDATE public.jobs SET status='invoiced',stock_path='at_completion' WHERE id='${J.job}';`); return J; };

  const two = make(sprayed(HALF)); const three = make(sprayed(THIRDS)); const one = make(sprayed());
  const again = make(sendBack(make(sprayed(HALF))));
  const beside = make(sprayed(HALF)); copyInvoice(one, beside);
  const ticket = make(sprayed()); copyInvoice(one, ticket, { blend_ticket_id: nid() });
  // As create_invoice_from_blend_ticket leaves it: the ticket names the job, its invoice only the ticket. Two owners, two invoices, one bill.
  const blend = (J, share = 1) => { const t = nid(); asFixture(`INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,job_id,payment_status) VALUES ('${t}','FB-${t.slice(-6)}','${ADMIN}','${J.job}','billed');`);
    for (let n = 0; n < share; n += 1) asFixture(`UPDATE public.invoices SET job_id=NULL WHERE id='${copyInvoice(one, J, { blend_ticket_id: t })}';`); };
  const real = make(sprayed(HALF)); blend(real, 2);
  const twice = make(sprayed(HALF)); const other = make(sprayed(HALF));
  asFixture(`UPDATE public.invoices SET job_id='${twice.job}' WHERE job_id='${other.job}'; UPDATE public.field_job_billings SET job_id='${twice.job}' WHERE job_id='${other.job}';`);
  const plain = ordinary(); copyInvoice(one, plain); copyInvoice(one, plain);
  const group = nid(); const split = ordinary(); copyInvoice(one, split, { invoice_group_id: group }); copyInvoice(one, split, { invoice_group_id: group });
  const plainTicket = ordinary(); copyInvoice(one, plainTicket); blend(plainTicket);
  const voided = make(sprayed(HALF)); asFixture(`UPDATE public.invoices SET status='voided',posted_at=now() WHERE id=(SELECT id FROM public.invoices WHERE job_id='${voided.job}' ORDER BY id LIMIT 1);`);
  // Every invoice of the set voided, then an ordinary invoice and a ticket's: an ordinary job again.
  const retired = make(sprayed(HALF)); asFixture(`UPDATE public.invoices SET status='voided',posted_at=now() WHERE job_id='${retired.job}';`); copyInvoice(one, retired); blend(retired);
  const looked = { 'one set, two payers': two, 'one set, three payers': three, 'one set, one payer': one, 'sent back and billed again': again, 'a set and an ordinary invoice': beside,
    'a set and an invoice naming ticket and job': ticket, 'a set and its blend ticket\'s bill': real, 'two sets': twice, 'ordinary job billed twice': plain, 'ordinary split bill': split, 'ordinary job and its ticket\'s bill': plainTicket, 'one of a set voided': voided, 'all of a set voided, an ordinary invoice and a ticket\'s bill': retired };
  const sweep = (J = null) => code(rpc(ADMIN, `public.refresh_watchdog_flags(p_job_id => ${J ? `'${J.job}'::uuid` : 'NULL'})`));
  const flagsOf = (J) => val(`SELECT count(*) FROM public.watchdog_flags w JOIN public.invoices i ON i.id=w.invoice_id WHERE w.flag_type='double_bill' AND i.job_id='${J.job}' AND NOT EXISTS (SELECT 1 FROM public.watchdog_flag_dismissals d WHERE d.flag_id=w.id);`);
  const counts = () => Object.entries(looked).map(([name, J]) => `${name} ${flagsOf(J)}`).join(', ');
  // Every other flag in the database, in its own words.
  const others = () => val(`SELECT count(*)||' '||COALESCE(md5(string_agg(concat_ws('|',w.natural_key,w.severity,w.message,w.detail::text),',' ORDER BY w.natural_key)),'') FROM public.watchdog_flags w
    WHERE NOT (w.flag_type='double_bill' AND w.invoice_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id IN ('${two.job}','${three.job}','${again.job}','${real.job}')));`);
  const flagRows = (J) => val(`SELECT string_agg(w.message,' / ' ORDER BY w.message) FROM public.watchdog_flags w JOIN public.invoices i ON i.id=w.invoice_id WHERE w.flag_type='double_bill' AND i.job_id='${J.job}';`);
  sweep(); const before = counts(); const othersBefore = others(); const besideBefore = flagRows(beside);
  // One of the false flags was looked at and put away before the fix.
  const seen = val(`SELECT w.id FROM public.watchdog_flags w JOIN public.invoices i ON i.id=w.invoice_id WHERE w.flag_type='double_bill' AND i.job_id='${three.job}' ORDER BY w.id LIMIT 1;`);
  const put = code(rpc(ADMIN, `public.dismiss_watchdog_flag('${seen}'::uuid,'looks_fine','one bill','${ADMIN}'::uuid,'dismiss-${nid()}')`));
  const body = (from, to) => psql(`DO $$BEGIN EXECUTE replace(pg_get_functiondef('public.refresh_watchdog_flags(uuid,numeric,numeric,text)'::regprocedure),'${from}','${to}'); END$$;`);
  body('must be > 0', 'must be over 0'); const drifted = applyMine().replace('FIELD_BILLING_LIST_PREFLIGHT: ', ''); body('must be over 0', 'must be > 0');
  psql('REVOKE EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) FROM service_role;'); const regrant = applyMine().replace('FIELD_BILLING_LIST_PREFLIGHT: ', ''); psql('GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) TO service_role;');
  psql('REVOKE EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) FROM authenticated; GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) TO PUBLIC;'); const everyone = applyMine().replace('FIELD_BILLING_LIST_PREFLIGHT: ', ''); psql('REVOKE EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) TO authenticated;');
  const feedRule = val("SELECT pg_get_expr(polwithcheck,polrelid) FROM pg_policy WHERE polrelid='public.activity_feed'::regclass AND polname='activity_insert';");
  const overwritten = [feedRule.replace("'fieldbillingstartdateset'::text, ", ''), `${feedRule} OR event_type = 'job_invoices_sent_back'`].map((rule) => { asFixture(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${rule});`);
    const r = applyMine().replace('FIELD_BILLING_LIST_PREFLIGHT: ', ''); asFixture(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${feedRule});`); return r; });
  same('W8', 'It is refused while the activity feed\'s insert rule is not the one the invoice step wrote: a name gone from it, or every name there and more let in', Array(2).fill('the activity feed\'s insert rule is not the one 20270507023000 wrote. Find out what changed it first.').join(' | '), overwritten.join(' | '));
  const applied = applyMine();
  same('W2', 'It is refused over any other body or grant of the sweep, and applies once, over those flags', 'refresh_watchdog_flags is not the body, setting or grants 20270504070000 wrote | same | same | applied | this migration was already applied', `${drifted} | ${regrant === drifted ? 'same' : regrant} | ${everyone === drifted ? 'same' : everyone} | ${applied} | ${applyMine().replace('FIELD_BILLING_LIST_PREFLIGHT: ', '')}`);
  const untouched = flagsOf(two); const oneJob = `${sweep(two)} ${flagsOf(two)}`; sweep();
  same('W3', 'Before: each payer\'s invoice of one billing is flagged as a double of the others. After: not. A second set, an ordinary invoice beside a set, an ordinary job billed twice and an ordinary split bill are flagged as before; so is a set beside the bill of its job\'s blend ticket, for that reason only, while the set has a live invoice',
    'one set, two payers 2, one set, three payers 3, one set, one payer 0, sent back and billed again 2, a set and an ordinary invoice 3, a set and an invoice naming ticket and job 2, a set and its blend ticket\'s bill 2, two sets 4, ordinary job billed twice 2, ordinary split bill 2, ordinary job and its ticket\'s bill 0, one of a set voided 0, all of a set voided, an ordinary invoice and a ticket\'s bill 0 | '
    + 'one set, two payers 0, one set, three payers 0, one set, one payer 0, sent back and billed again 0, a set and an ordinary invoice 3, a set and an invoice naming ticket and job 2, a set and its blend ticket\'s bill 2 (4 active), two sets 4, ordinary job billed twice 2, ordinary split bill 2, ordinary job and its ticket\'s bill 0, one of a set voided 0, all of a set voided, an ordinary invoice and a ticket\'s bill 0', `${before} | ${counts().replace('ticket\'s bill 2, two', `ticket's bill 2 (${flagRows(real).match(/(\d+) active/)?.[1]} active), two`)}`);
  same('W4', 'Every other flag is there word for word; the flags left on a set and an ordinary invoice say the same', 'same same', `${others() === othersBefore ? 'same' : `${othersBefore} => ${others()}`} ${flagRows(beside) === besideBefore ? 'same' : flagRows(beside)}`);
  same('W5', 'A false flag stays until the next sweep, of its job or of all, then goes; one already put away stays put away', '2 then ok 0 | ok, 1 kept',
    `${untouched} then ${oneJob} | ${put}, ${val(`SELECT count(*) FROM public.watchdog_flags w JOIN public.watchdog_flag_dismissals d ON d.flag_id=w.id WHERE w.id='${seen}';`)} kept`);
  same('W6', 'Who may run the sweep is unchanged: an applicator, an inactive admin and a signed-out caller are refused', 'WATCHDOG_ACCESS_DENIED WATCHDOG_ACCESS_DENIED permission denied | rep ok',
    `${code(rpc(APP, 'public.refresh_watchdog_flags()'))} ${code(rpc(INACTIVE_ADMIN, 'public.refresh_watchdog_flags()'))} ${attemptAnon('SELECT public.refresh_watchdog_flags()').stderr.match(/permission denied/)?.[0]} | rep ${code(rpc(REP, 'public.refresh_watchdog_flags()'))}`);

  // The set's invoices voided one after the other, beside its ticket's bill; then the same with an ordinary invoice on the job as well.
  const shrinking = (extra) => { const J = make(sprayed(HALF)); if (extra) copyInvoice(one, J); blend(J);
    const said = () => { sweep(J); return `${flagsOf(J)}${flagRows(J) ? ` (${flagRows(J).match(/(\d+) active/)?.[1]} active)` : ''}`; };
    const next = () => asFixture(`UPDATE public.invoices SET status='voided',posted_at=now() WHERE id=(SELECT i.id FROM public.invoices i JOIN public.field_job_billings b ON b.job_id=i.job_id AND i.id=ANY(b.invoice_ids) WHERE i.job_id='${J.job}' AND i.status<>'voided' ORDER BY i.id LIMIT 1);`);
    const full = said(); next(); const half = said(); next(); return `${full}, ${half}, ${said()}`; };
  same('W7', 'A set beside its ticket\'s bill stays flagged while one of its invoices is live. With the last one voided the ticket no longer counts, so an ordinary invoice left on the job is not flagged',
    '2 (3 active), 1 (2 active), 0 | 3 (4 active), 2 (3 active), 0', `${shrinking(false)} | ${shrinking(true)}`);

  // The list's jobs on hold. The start date is the 18th; TUE is the 17th.
  const early = sprayed(); const late = sprayed(SOLE, WED); const rebill = make(sprayed()); sendBack(rebill);
  const bothDays = mkJob({ fields: [{ acres: 6, split: SOLE }, { acres: 6, split: SOLE }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }] });
  const load = tank(bothDays, [{ product: bothDays.recipe[0].product, amount: 12, line: bothDays.lines[0] }], { acres: 12 }); pass(bothDays, bothDays.fields[0], [[load, 6]], { day: TUE }); pass(bothDays, bothDays.fields[1], [[load, 6]], { day: WED }); close(bothDays);
  const dry = sprayed(); asFixture(`UPDATE public.job_applied_record_fields SET applied_acres=0 WHERE application_record_id IN (SELECT id FROM public.job_applied_records WHERE job_id='${dry.job}');`);
  const open = job(SOLE); const gone = sprayed(); asFixture(`UPDATE public.jobs SET deleted_at=now() WHERE id='${gone.job}';`);
  const oldPath = job(SOLE); asFixture(`UPDATE public.jobs SET status='completed',stock_path='at_completion' WHERE id='${oldPath.job}';`);
  const names = { [early.job]: 'early', [late.job]: 'late', [rebill.job]: 'billed before', [bothDays.job]: 'both days', [dry.job]: 'dry', [open.job]: 'open', [gone.job]: 'deleted', [oldPath.job]: 'ordinary', [two.job]: 'invoiced' };
  const HOLD = 'public.get_field_jobs_on_hold()';
  const held = (actor = ADMIN) => { const r = call(actor, HOLD, 'hold'); return `${r.start_date} ${r.jobs.filter((j) => names[j.job_id]).map((j) => `${names[j.job_id]} ${j.first_spray_day} ${j.hold}`).sort().join(', ')}`; };
  startDate('2026-11-18');
  const dated = held(); const asRep = held(REP); const answer = call(ADMIN, HOLD, 'hold');
  startDate(''); const undated = held();
  startDate('2026-11-18');
  same('H1', 'On hold: first sprayed before the start date (its first day counts), or nothing sprayed. Not: sprayed on or after it, billed by CRX once already, invoiced, unfinished, deleted, or an ordinary job',
    `2026-11-18 both days 2026-11-17 BEFORE_START_DATE, dry null NOTHING_SPRAYED, early 2026-11-17 BEFORE_START_DATE | same for a rep`, `${dated} | ${asRep === dated ? 'same for a rep' : asRep}`);
  same('H2', 'With no start date only a job with nothing sprayed is named; the screen already says that billing has not started', 'null dry null NOTHING_SPRAYED', undated);
  const listed = new Set(val("SELECT string_agg(id::text,',') FROM public.jobs WHERE status='completed' AND invoice_id IS NULL AND deleted_at IS NULL;").split(','));
  same('H3', 'It names no job the Unbilled list does not show, and gives a job\'s id, first day and hold only', 'all on the list | jobs,start_date | first_spray_day,hold,job_id',
    `${answer.jobs.every((j) => listed.has(j.job_id)) ? 'all on the list' : 'A JOB THAT IS NOT'} | ${Object.keys(answer).sort().join()} | ${[...new Set(answer.jobs.flatMap((j) => Object.keys(j)))].sort().join()}`);
  const blocked = [early, late, rebill, bothDays].map((J) => call(ADMIN, `public.get_field_job_invoices('${J.job}'::uuid)`, 'look').blocked_by === 'BEFORE_START_DATE'); const onHold = [early, late, rebill, bothDays].map((J) => answer.jobs.some((j) => j.job_id === J.job && j.hold === 'BEFORE_START_DATE'));
  same('H4', 'It holds exactly the jobs whose own billing screen says they were sprayed before the start date', 'true,false,false,true', `${blocked}` === `${onHold}` ? `${onHold}` : `${blocked} / ${onHold}`);
  same('H5', 'The people who may read a job\'s invoices may read it, and nobody else: an applicator, a rep whose Jobs page is off, an inactive admin and a signed-out caller are refused; it is read only',
    'FIELD_WORK_OFFICE_ONLY FIELD_WORK_OFFICE_ONLY FIELD_WORK_OFFICE_ONLY permission denied | stable',
    `${[APP, DENIED_REP, INACTIVE_ADMIN].map((a) => code(rpc(a, HOLD))).join(' ')} ${attemptAnon(`SELECT ${HOLD}`).stderr.match(/permission denied/)?.[0]} | ${val("SELECT CASE provolatile WHEN 's' THEN 'stable' ELSE 'NOT STABLE' END FROM pg_proc WHERE proname='get_field_jobs_on_hold';")}`);

  const smoke = runFile(smokeFile('smoke-field-billing-list-and-double-bill.sql'));
  same('S1', 'The smoke chain passes and saves nothing', 'SMOKE_PASS_ROLLBACK', (`${smoke.stdout}${smoke.stderr}`.match(/SMOKE_\w+[^\n]*/g) ?? [smoke.stderr.slice(0, 300)]).at(-1));

  // The undo.
  const undo = () => errorOf(runFile(MINE_REVERSE)).replace('FIELD_BILLING_LIST_REVERSE: ', '');
  const ledger = 'supabase_migrations.schema_migrations';
  psql(`INSERT INTO ${ledger}(version,name) VALUES ('20990101000000','20990101000000_later');`); const later = undo(); psql(`DELETE FROM ${ledger} WHERE version='20990101000000';`);
  psql("CREATE FUNCTION public.by_hand() RETURNS jsonb LANGUAGE sql AS 'SELECT public.get_field_jobs_on_hold()';"); const used = undo(); psql('DROP FUNCTION public.by_hand();');
  const first = errorOf(runFile(smokeFile('field-job-invoices-reverse.sql')));
  same('U1', 'The undo waits for a later migration and for a function that uses what it takes away; the invoice step\'s own undo waits for this one',
    'later migrations are applied: 20990101000000_later. Undo them first, newest first. | other functions use what this takes away: by_hand(). Take them out first. | waits for this one',
    `${later} | ${used} | ${/later migrations are applied: [^.]*20270507080000_field_billing_list_and_double_bill/.test(first) ? 'waits for this one' : first}`);
  const undone = undo(); sweep(); const undoneCounts = counts();
  same('U2', 'Undone, the flags and the function are as they were, the list function is gone, it runs once, and the migration can be applied again', 'applied | as before | gone | 20270507080000 is not in the ledger, so what came later is unknown | applied',
    `${undone} | ${undoneCounts.replace('three payers 2', 'three payers 3') === before ? 'as before' : undoneCounts} | ${val("SELECT CASE WHEN to_regprocedure('public.get_field_jobs_on_hold()') IS NULL THEN 'gone' ELSE 'STILL THERE' END;")} | ${undo()} | ${applyMine()}`);
  psql('GRANT EXECUTE ON FUNCTION public.get_field_jobs_on_hold() TO service_role;'); const granted = undo(); psql('REVOKE EXECUTE ON FUNCTION public.get_field_jobs_on_hold() FROM service_role;');
  body('must be > 0', 'must be over 0'); const changed = undo();
  const notMine = 'a function is not the body, or has not the grants, 20270507080000 wrote. Find out what changed it first.';
  same('U3', 'The undo is refused when the sweep is not the body this migration wrote, or when somebody else may run the list', `${notMine} | ${notMine}`, `${changed} | ${granted}`);
  return 'stop';
}

prepareDatabase();
await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true,
  afterApply: () => { for (const file of BETWEEN.filter((x) => x < INVOICES)) applyFirst(migration(file)); },
  extra: cases });
const failed = CASES.filter((c) => !c.pass);
say(failed.length || CASES.length === 0 ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
mkdirSync(PROOF_DIR, { recursive: true });
writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
process.exitCode = failed.length || CASES.length === 0 ? 1 : 0;
