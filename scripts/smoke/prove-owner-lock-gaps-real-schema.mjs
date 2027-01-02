#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270510110000_owner_lock_gaps.sql.
 * Contract: docs/plans/2027-01-01-owner-lock-gaps-CONTRACT.md (G1 to G5).
 *
 *   node scripts/smoke/prove-owner-lock-gaps-real-schema.mjs
 *
 * In a container with no network: the production baseline and every migration before the owner lock (20270508180000), where the oldest
 * jobs are made; then up to this one, where each of the five cases is run and goes wrong; then this one, and each case again. All
 * through the real functions, and every expected farm and cent is written out here. Then the undo, and the apply again. Invented data only.
 *
 * Each run has its own container, removed at the end; KEEP_CONTAINER=1 keeps it. OWNER_GAPS_CONTAINER=<name> keeps one with a template,
 * so a later run with that name starts from it. OWNER_GAPS_BREAK=<file.sql> runs that file after the apply: a case must then fail.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

delete process.env.FIELDBILL_CONTAINER;
if (process.env.OWNER_GAPS_CONTAINER) process.env.FIELDBILL_CONTAINER = process.env.OWNER_GAPS_CONTAINER;
else process.env.UNDO_PATHS_CONTAINER = `crx-proof-owner-gaps-${process.pid}-${Date.now().toString(36)}`;
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { applyAsOneMessage, docker, NAME, psql, removeContainer, replay, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');
const { ownerLockWorld } = await import('./field-owner-lock-proof-world.mjs');

const LOCK_FILE = '20270508180000_field_owner_locks_at_start.sql';
const MINE = '20270510110000_owner_lock_gaps.sql';
const BREAK = process.env.OWNER_GAPS_BREAK;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const smokeFile = (name) => path.join(ROOT, 'scripts', 'smoke', name);
// Read once: what is hashed is what every apply runs, whatever happens to the file meanwhile.
const MINE_SQL = lf(path.join(ROOT, 'supabase', 'migrations', MINE));
const MINE_HASH = createHash('sha256').update(MINE_SQL, 'utf8').digest('hex');
const MINE_DIR = mkdtempSync(path.join(tmpdir(), 'ownergaps-'));
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', 'owner-gaps', NAME);

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/OWNER_GAPS_\w+: [^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 300)])[0].trim().replace(/^OWNER_GAPS_(PREFLIGHT|POSTFLIGHT|REVERSE): /, ''));
function applyText(sql) {
  const copy = path.join(MINE_DIR, MINE);
  writeFileSync(copy, sql);
  return errorOf(applyAsOneMessage(copy, { allowFailure: true }));
}

async function cases(x) {
  const { same, call, rpc, val, asFixture, nid, q, mkProduct, choose, attemptAnon, raceInOrder, preview, ADMIN, REP, APP, DENIED_REP, SMITH, JONES, WEST, EAST, FARMS, refusal, field, addSplit, quoted, pageShows, pageSave, whole, sell, startExpr, START, status, before, after, proof, invoices, finish, BILLS, bill, shares, lock, askPage, readers, runSql } = { ...x, ...ownerLockWorld(x, { H, say }) };
  assert.ok(BILLS, 'this proof needs the tank job invoices');
  const start = START['Start button'];
  const TODAY = 'public._field_split_today_20270303()';
  const trying = (work) => { try { return work(); } catch (e) { return String(e.message).match(/[A-Z]+(?:_[A-Z]+)+/)?.[0] ?? String(e.message).slice(0, 200); } };
  const pageVersion = (J) => JSON.stringify(call(ADMIN, `public.job_edit_version('${J.job}'::uuid)`, 'version'));
  /** What the page of this release sends for the rows it shows: `touched` are the fields somebody changed by hand. A split saved on the job is not filled in. */
  const marked = (J, rows = pageShows(J), touched = []) => { const own = val(`SELECT COALESCE(string_agg(DISTINCT field_id::text,','),'') FROM public.job_field_shares WHERE job_id='${J.job}';`);
    return rows.map((r) => ({ ...r, filled_in: !touched.includes(r.field_id) && !(own.includes(r.field_id) && status(J) !== 'scheduled') })); };
  /** A split saved earlier in Field Setup that begins today, a few minutes after midnight: the copy the page reads is still yesterday's. */
  function splitFromToday(f, split) {
    const v = nid(); const number = val(`SELECT COALESCE(max(version_number),0)+1 FROM public.field_billing_split_versions WHERE field_id='${f}';`);
    asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',${number},${TODAY}); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
      ${Object.entries(split).map(([c, pct]) => `('${v}','${c}',${pct * 1e6},${pct * 1e6})`).join(',')};`);
  }
  const nightly = () => psql('SELECT public._refresh_all_field_billing_copies_20270303();');
  const sendBack = (J) => { const { set } = call(ADMIN, `public.get_field_job_invoices('${J.job}'::uuid)`, 'look');
    call(ADMIN, `public.return_field_job_invoices('${J.job}'::uuid,'${set.invoice_group_id}'::uuid,${q(set.group_state)},'wrong amount','back-${nid()}')`, 'back'); };
  const OLD_SPLIT = { [JONES]: 70, [SMITH]: 30 }; const NEW_SPLIT = { [JONES]: 50, [SMITH]: 50 };

  // =========================================================================================================================
  // Before the owner lock
  // =========================================================================================================================
  /** A tank job sprayed, closed and billed then. */
  const billedTank = (fields) => { const J = quoted('tank', fields); START.load(J); finish(J); J.first = bill(J); return J; };
  const sentBackBefore = billedTank([field(JONES)]); const sentBackAfter = billedTank([field(JONES)]); const sentBackEarly = billedTank([field(JONES)]);
  const twoFields = billedTank([field(JONES), field(JONES, NEW_SPLIT)]); const stillBilled = billedTank([field(JONES)]);
  /** A tank job with a split of its own that the office chose to bill, closed. */
  const splitRows = (J, list) => list.map(([c, pct], k) => ({ field_id: J.fields[0], customer_id: c, split_pct: pct, is_primary: k === 0 }));
  const ownSplit = (list) => { const J = quoted('tank', [field(JONES)]); pageSave(J, splitRows(J, list)); START.load(J); finish(J); choose(J, 'split', J.fields[0], 'job_split'); return J; };
  const byOwnSplit = ownSplit([[SMITH, 60], [WEST, 40]]); byOwnSplit.first = bill(byOwnSplit); sell(byOwnSplit.fields[0], WEST);
  // Sent back and sold before the lock: 20270508180000 then locks it to the owner of that day.
  const sentBackFirst = billedTank([field(JONES)]); sell(sentBackFirst.fields[0], WEST); sendBack(sentBackFirst);
  const withGap = (fields, product) => { const J = quoted('ordinary', fields, product); start(J); return J; };
  const stale = [0, 1].map(() => { const J = withGap([field(JONES)]); J.opened = [whole(J, JONES)]; J.version = pageVersion(J); sell(J.fields[0], WEST); return J; });
  const unsold = withGap([field(JONES)]); unsold.opened = [whole(unsold, JONES)]; unsold.version = pageVersion(unsold);
  const keptOwner = withGap([field(JONES)]); const handPicked = withGap([field(JONES)]); const openedToday = withGap([field(JONES)]);
  const done = (fields, product) => finish(withGap(fields, product));
  const nobodyBefore = done([field(JONES)]); const P = {}; const OWN = mkProduct({ price: 10 }); asFixture(`UPDATE public.products SET tier2_price=9,tier3_price=8 WHERE id='${OWN}'; UPDATE public.customers SET assigned_tier=2 WHERE id='${JONES}';`);
  for (const name of ['two', 'again', 'race1', 'race2', 'race3', 'void', 'setup', 'roles', 'undo']) P[name] = done(name === 'two' ? [field(JONES), field(JONES)] : [field(JONES)], OWN);
  asFixture(`UPDATE public.customers SET assigned_tier=1 WHERE id='${JONES}';`);
  P.started = withGap([field(JONES)]);
  for (const J of [nobodyBefore, ...Object.values(P)]) J.fields.forEach((f) => sell(f, WEST));
  replay({ stopBefore: MINE });

  // =========================================================================================================================
  // The five cases, as they are without this file
  // =========================================================================================================================
  /** Planned with Field Setup's old split, another from today: opened and saved a few minutes after midnight, then the nightly refresh, the start and the bill. */
  function midnight(kind, { split = NEW_SPLIT, mark = true, touched = false } = {}) {
    const J = quoted(kind, [field(JONES, OLD_SPLIT)]); splitFromToday(J.fields[0], split);
    const rows = pageShows(J); pageSave(J, mark ? marked(J, rows, touched ? J.fields : []) : rows); const kept = shares(J);
    nightly(); START[kind === 'tank' ? 'load' : 'Start button'](J);
    return `${kept}; ${bill(finish(J))}`;
  }
  /** Two fields, $1,000 a gallon, 20 gallons each: one farm with a percent just short of 100 beside the other farm's field. */
  const BIG = mkProduct({ price: 1000 });
  const rows = (J, i, list) => list.map(([c, pct], k) => ({ field_id: J.fields[i], customer_id: c, split_pct: pct, is_primary: k === 0 }));
  const cents = (list) => { const J = quoted('ordinary', [field(JONES), field(SMITH)], BIG); pageSave(J, [...rows(J, 0, list), whole(J, SMITH, 1)]); const kept = shares(J); start(J); return `${kept}; ${shares(J)}; ${bill(finish(J))}`; };
  const LESS = [[JONES, 99.996]]; const LESS2 = [[JONES, 70], [SMITH, 29.996]];

  const B = (number, name, expected, observed) => same(number, `Without this file: ${name}`, expected, observed);
  B('G1a', 'Field Setup goes from 70/30 to 50/50 today, and the job is saved just after midnight: yesterday\'s split is billed', 'Jones 70+Smith 30; Jones 14000+Smith 6000', midnight('ordinary'));
  sell(sentBackBefore.fields[0], WEST); sendBack(sentBackBefore);
  B('G2a', 'A tank job billed to Jones before the lock, sold, sent back: the notice after spraying, the proof and the bill made again', 'Jones 20000 | none West Smith West 20000', `${sentBackBefore.first} | ${lock(sentBackBefore)} ${after(sentBackBefore)} ${proof(sentBackBefore)} ${bill(sentBackBefore)}`);
  B('G3a', 'The page of a started job from before the lock, sold since: the save stores the old owner beside a lock that names the other farm', 'saved Jones 100, lock West; Jones 20000',
    `${trying(() => { pageSave(stale[0], stale[0].opened, stale[0].fields, stale[0].version); return 'saved'; })} ${shares(stale[0])}, lock ${lock(stale[0])}; ${bill(finish(stale[0]))}`);
  B('G4a', 'One farm at 99.996%, and two farms at 70% and 29.996%: cents move', 'Jones 99.996; Jones 99.996; Jones 1999960+Smith 2000040 | Jones 70+Smith 29.996; Jones 70+Smith 29.996; Jones 1400028+Smith 2599972', `${cents(LESS)} | ${cents(LESS2)}`);
  B('G5a', 'An ordinary job from before the lock, completed with no split anywhere: no invoice can be made', 'completed none; JOB_FIELD_NO_BILLING_SPLIT; nobody', `${status(nobodyBefore)} ${shares(nobodyBefore)}; ${bill(nobodyBefore)}; ${invoices(nobodyBefore)}`);

  // Jobs that are there when this file is applied.
  const short = (list, how = () => {}) => { const J = quoted('ordinary', [field(JONES), field(SMITH)], BIG); pageSave(J, [...rows(J, 0, list), whole(J, SMITH, 1)]); how(J); return J; };
  const oldShort = { planned: short(LESS2), started: short(LESS, start), completed: short(LESS, (J) => { start(J); finish(J); }), invoiced: short(LESS, (J) => { start(J); finish(J); bill(J); }) };
  const fivePctOff = short([[JONES, 60], [SMITH, 40]]); asFixture(`UPDATE public.job_field_shares SET split_pct=35 WHERE job_id='${fivePctOff.job}' AND customer_id='${SMITH}' AND split_pct=40;`);
  // The office's choice of the job's own split counts only while its percents are the ones chosen.
  const chosen = [0, 1].map(() => ownSplit([[JONES, 70], [SMITH, 29.996]])); chosen[1].first = bill(chosen[1]); const chosenBefore = chosen.map((J) => JSON.stringify(preview(J).payers));
  const others = [quoted('ordinary', [field(JONES)]), quoted('tank', [field(JONES)]), withGap([field(JONES, OLD_SPLIT)]), finish(withGap([field(JONES)])), billedTank([field(JONES, OLD_SPLIT)])]; others[3].first = bill(others[3]);
  sell(twoFields.fields[0], WEST); sell(twoFields.fields[1], WEST); sell(sentBackAfter.fields[0], WEST); sell(stillBilled.fields[0], WEST); sell(sentBackEarly.fields[0], WEST); sendBack(sentBackEarly);

  // =========================================================================================================================
  // The apply
  // =========================================================================================================================
  const { answers, state, data } = readers();
  const bills = () => val("SELECT md5(concat_ws('|',(SELECT string_agg(md5(t::text),'' ORDER BY id) FROM public.field_job_billings t),(SELECT string_agg(md5(t::text),'' ORDER BY id) FROM public.invoices t),(SELECT string_agg(md5(t::text),'' ORDER BY id) FROM public.invoice_items t)));");
  const stateBefore = state(); const dataBefore = data(); const answersBefore = answers(); const billsBefore = bills(); const locksBefore = val('SELECT count(*) FROM public.job_field_owners;');
  const pins = [...MINE_SQL.slice(0, MINE_SQL.indexOf('$preflight$;')).matchAll(/\('(\w+)', '(public\.[^']+)', '([0-9a-f]{32})'/g)]; assert.equal(pins.length, 7);
  const drift = pins.map(([, , sig, md5]) => applyText(MINE_SQL.replace(md5, '0'.repeat(32))) === `not as reviewed (body, owner, settings or grants): ${sig}`);
  const post = MINE_SQL.lastIndexOf("'postgres=X/postgres')"); const wrongAfter = applyText(MINE_SQL.slice(0, post) + MINE_SQL.slice(post).replace('postgres=X/postgres', 'nobody'));
  const ruleAt = MINE_SQL.indexOf("''jobinvoiced''"); const loosened = applyText(`${MINE_SQL.slice(0, ruleAt)}''other''${MINE_SQL.slice(ruleAt + 15)}`);
  const opened = applyText(MINE_SQL.replace('DO $postflight$', () => 'GRANT SELECT ON public.job_payer_picks TO authenticated;\nDO $postflight$'));
  same('A1', 'Refused over any changed function it needs, another rule on the activity feed, a wrong result, an open table, or statement by statement; nothing changes',
    `${pins.map(() => 'true').join(' ')} | the activity feed's insert rule is not the one 20270507090000 wrote, or is off | a function has the wrong body, mode, owner, settings or grants | the table is open | true | same same`,
    `${drift.join(' ')} | ${loosened.split('.')[0]} | ${wrongAfter.split(':')[0]} | ${opened} | ${/ERROR/.test(runSql(MINE_SQL).stderr)} | ${state() === stateBefore ? 'same' : 'CHANGED'} ${data() === dataBefore ? 'same' : 'ROWS CHANGED'}`);
  // As if new functions and tables went to a reporting login by default: the migration takes those grants back.
  const byDefault = (verb, word) => psql(`ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public ${verb} EXECUTE ON FUNCTIONS ${word} metabase_ro; ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public ${verb} SELECT ON TABLES ${word} metabase_ro;`);
  byDefault('GRANT', 'TO');
  const leftOpen = ['strip_grants', 'new_function_grants'].map((block) => applyText(MINE_SQL.replace(new RegExp(`DO \\$${block}\\$[\\s\\S]*?\\n\\$${block}\\$;\\n`), () => '')).split(':')[0]);
  const applied = applyText(MINE_SQL); const again = applyText(MINE_SQL); byDefault('REVOKE', 'FROM');
  same('A2', 'Applies once, as one message, also where new functions and tables go to a reporting login by default; it refuses if that login kept one', 'the table is open, a function has the wrong body, mode, owner, settings or grants | applied | this migration was already applied | bills same',
    `${leftOpen.join(', ')} | ${applied} | ${again} | bills ${bills() === billsBefore ? 'same' : 'CHANGED'}`);
  const answersAfter = answers(); const NAMES = { [sentBackAfter.job]: 'billed, then sold', [stillBilled.job]: 'billed, then sold', [twoFields.job]: 'billed, then sold', [sentBackEarly.job]: 'sent back', [sentBackFirst.job]: 'sent back before the lock', [byOwnSplit.job]: 'billed by its own split', [sentBackBefore.job]: 'billed again to West' };
  const moved = [...new Set(Object.keys(answersBefore).filter((k) => answersBefore[k] !== answersAfter[k]).map((k) => `${NAMES[k.slice(0, 36)] ?? Object.entries(oldShort).find(([, J]) => J.job === k.slice(0, 36))?.[0] ?? k.slice(0, 36)}: ${k.slice(37)}`))].sort();
  same('A3', 'Every reader gives every other job the answer it gave before the apply. What moves: tank jobs billed before the lock whose field was sold since, all to the owner their first bill names (where the office chose the job\'s own split only the choice beside it), and the split that was 0.004% short',
    ['billed again to West', 'billed by its own split', 'billed, then sold', 'planned', 'sent back before the lock', 'sent back'].flatMap((j) => ({ planned: ['split billing'], 'billed by its own split': ['bill', 'stored under'] }[j] ?? ['after', 'bill', 'proof', 'split billing', 'stored under']).map((w) => `${j}: ${w}`)).join('; '), moved.join('; '));
  const stateAfter = state();
  if (BREAK) { const r = runSql(lf(BREAK)); assert.equal(r.status, 0, r.stderr); say(`PROTECTION_TAKEN_OUT ${path.basename(BREAK)}`); }

  // --- G1 -----------------------------------------------------------------------------------------------------------------------
  same('G1b', 'The same job with this file: Field Setup\'s split of today is saved and billed. A tank job saves it too, and still bills Field Setup\'s split of its spray day, here in November', 'Jones 50+Smith 50; Jones 10000+Smith 10000 | Jones 50+Smith 50; Jones 14000+Smith 6000', `${midnight('ordinary')} | ${midnight('tank')}`);
  same('G1c', 'Field Setup goes from 70/30 to West alone today', 'West 100; West 20000', midnight('ordinary', { split: { [WEST]: 100 } }));
  same('G1d', 'Yesterday\'s split typed by hand stays; so does the one from a page of before this release, which can not be told from it', 'Jones 70+Smith 30; Jones 14000+Smith 6000 | Jones 70+Smith 30; Jones 14000+Smith 6000', `${midnight('ordinary', { touched: true })} | ${midnight('ordinary', { mark: false })}`);
  const overnight = quoted('ordinary', [field(JONES, OLD_SPLIT)]); const shownDayBefore = marked(overnight); splitFromToday(overnight.fields[0], NEW_SPLIT); nightly(); pageSave(overnight, shownDayBefore);
  same('G1e', 'A page opened the day before and saved today', 'Jones 50+Smith 50', shares(overnight));
  const joined = quoted('ordinary', [field(JONES)]); start(joined); const extra = field(JONES, OLD_SPLIT); splitFromToday(extra, NEW_SPLIT); const both = [joined.fields[0], extra];
  const shown = pageShows(joined, both); pageSave(joined, marked(joined, shown), both);
  same('G1f', 'A field added to a started job a few minutes after midnight', 'Jones 100, Jones 50+Smith 50; Jones 30000+Smith 10000', `${shares(joined)}, ${shares(joined, 1)}; ${bill(finish(joined))}`);
  const thirds = quoted('ordinary', [field(JONES, { [JONES]: 33.33, [SMITH]: 33.33, [WEST]: 33.33 })]); pageSave(thirds, marked(thirds, pageShows(thirds).map((r) => ({ ...r, split_pct: r.customer_id === JONES ? 33.34 : 33.33 })))); // the page fills its own copy up
  same('G1g', 'Three farms at 33.33% in Field Setup: saved as a whole 100%, the main payer has the rest', 'Jones 33.34+Smith 33.33+West 33.33', shares(thirds));
  const retry = quoted('ordinary', [field(JONES, OLD_SPLIT)]); pageSave(retry, marked(retry), retry.fields, pageVersion(retry)); splitFromToday(retry.fields[0], NEW_SPLIT); nightly(); call(ADMIN, retry.sent, 'the same save again');
  same('G1h', 'The same save sent twice: the second writes nothing, also when Field Setup changed between', 'Jones 70+Smith 30', shares(retry));

  // --- G2 -----------------------------------------------------------------------------------------------------------------------
  const lockNow = lock(sentBackAfter); sendBack(sentBackAfter);
  same('G2b', 'The same job with this file: its first bill names the owner', 'Jones 20000 | Jones Jones Jones Jones 20000', `${sentBackAfter.first} | ${lockNow} ${after(sentBackAfter)} ${proof(sentBackAfter)} ${bill(sentBackAfter)}`);
  same('G2c', 'Sent back before this file, not billed again yet', 'Jones Jones Jones Jones 20000', `${lock(sentBackEarly)} ${after(sentBackEarly)} ${proof(sentBackEarly)} ${bill(sentBackEarly)}`);
  same('G2d', 'Already billed a second time, to West: the first bill is the nearer one to the start, and the second stays until somebody sends it back', 'Jones | West 20000 | Jones 20000', `${lock(sentBackBefore)} | ${invoices(sentBackBefore)} | ${(() => { sendBack(sentBackBefore); return bill(sentBackBefore); })()}`);
  same('G2f', 'Sent back and sold before the lock itself: the lock of that day named West, and now names the farm of the first bill', 'Jones 20000 | Jones Jones Jones Jones 20000', `${sentBackFirst.first} | ${lock(sentBackFirst)} ${after(sentBackFirst)} ${proof(sentBackFirst)} ${bill(sentBackFirst)}`);
  const lockOwn = lock(byOwnSplit); sendBack(byOwnSplit); const again2 = bill(byOwnSplit); sendBack(byOwnSplit); choose(byOwnSplit, 'split', byOwnSplit.fields[0], 'auto');
  same('G2g', 'First billed by the job\'s own split: that bill names the owner too. The choice still counts, and once it is taken back the owner at the start pays', 'Smith 12000+West 8000 | Jones | Smith 12000+West 8000 | Jones 20000', `${byOwnSplit.first} | ${lockOwn} | ${again2} | ${bill(byOwnSplit)}`);
  sendBack(twoFields);
  same('G2e', 'A field that the bill took from Field Setup gets no lock, its neighbour does; billed again as the first time', 'Jones 30000+Smith 10000 | Jones none | Jones 30000+Smith 10000', `${twoFields.first} | ${lock(twoFields)} ${lock(twoFields, twoFields.fields[1])} | ${bill(twoFields)}`);

  // --- G3 -----------------------------------------------------------------------------------------------------------------------
  const J3 = stale[1]; const old3 = trying(() => { pageSave(J3, J3.opened, J3.fields, J3.version); return 'saved'; }); const after3 = shares(J3);
  pageSave(J3, marked(J3, J3.opened)); const settled = shares(J3);
  same('G3b', 'The same page with this file: refused, nothing stored. Reloaded, it stores the farm that pays. This release\'s page does that also when it still shows the old owner', 'JOB_CHANGED_SINCE_LOADED none | West 100 | West 20000', `${old3} ${after3} | ${settled} | ${bill(finish(J3))}`);
  same('G3c', 'The field was not sold: the page from before this release saves as it did', 'saved Jones 100', `${trying(() => { pageSave(unsold, unsold.opened, unsold.fields, unsold.version); return 'saved'; })} ${shares(unsold)}`);
  pageSave(handPicked, marked(handPicked, [whole(handPicked, EAST)], handPicked.fields)); pageSave(openedToday, marked(openedToday)); sell(keptOwner.fields[0], WEST); pageSave(keptOwner, marked(keptOwner));
  same('G3d', 'On this release\'s page: another farm picked by hand is stored; the locked owner filled in is stored, also once the field is sold', 'East 100 | Jones 100 | Jones 100', `${shares(handPicked)} | ${shares(openedToday)} | ${shares(keptOwner)}`);

  // --- G4 -----------------------------------------------------------------------------------------------------------------------
  same('G4b', 'The same splits with this file: whole at the save, nothing moves', 'Jones 100; Jones 100; Jones 2000000+Smith 2000000 | Jones 70.004+Smith 29.996; Jones 70.004+Smith 29.996; Jones 1400080+Smith 2599920', `${cents(LESS)} | ${cents(LESS2)}`);
  same('G4c', 'Jobs that were there: planned, started and completed ones are whole now; an invoiced one and one that is 5% off are as they were', 'Jones 70.004+Smith 29.996 | Jones 100 | Jones 100 | Jones 99.996 | Jones 60+Smith 35; Jones 2000000+Smith 2000000',
    `${Object.values(oldShort).map((J) => shares(J)).join(' | ')} | ${shares(fivePctOff)}; ${bill(oldShort.completed)}`);
  const chosenAfter = chosen.map((J) => JSON.stringify(preview(J).payers)); sendBack(chosen[1]);
  same('G4e', 'A tank job whose own split of 70% and 29.996% the office chose to bill keeps that split and that choice: the same bill before and after, also sent back and made again', 'Jones 70+Smith 29.996 | same same | Jones 14000+Smith 6000 | Jones 14000+Smith 6000 Jones 14000+Smith 6000',
    `${shares(chosen[0])} | ${chosenAfter.map((a, i) => (a === chosenBefore[i] ? 'same' : 'CHANGED')).join(' ')} | ${bill(chosen[0])} | ${chosen[1].first} ${bill(chosen[1])}`);
  const atStart = quoted('ordinary', [field(JONES), field(SMITH)], BIG); asFixture(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct,is_primary) VALUES ('${atStart.job}','${atStart.fields[0]}','${JONES}',99.996,true);`); start(atStart);
  same('G4d', 'One farm at 99.996% that is there when the job starts', 'Jones 100', shares(atStart));

  // --- G5 -----------------------------------------------------------------------------------------------------------------------
  const pickExpr = (J, customer, { i = 0, f = J.fields[i], key: k = `pick-${nid()}` } = {}) => `public.pick_completed_job_payer('${J.job}'::uuid,'${f}'::uuid,'${customer}'::uuid,'${k}')`;
  const pick = (J, customer, how = {}) => { const r = rpc(how.by ?? ADMIN, pickExpr(J, customer, how)); return r.startsWith('ok|') ? 'picked' : refusal(r); };
  const feed = (J) => val(`SELECT COALESCE(string_agg(regexp_replace(description,'^Job \\S+: (\\S+) picked as the farm that pays for .*$','\\1'),'+' ORDER BY created_at,id),'nothing') FROM public.activity_feed WHERE event_type='job_payer_picked' AND related_entity_id='${J.job}';`);
  const pickedOn = (J) => `${(askPage(J).picked ?? []).length} picked`;
  const one = [pickedOn(P.two), pick(P.two, JONES), shares(P.two), shares(P.two, 1), bill(P.two), pick(P.two, SMITH, { i: 1, by: REP }), pickedOn(P.two)].join(', ');
  same('G5b', 'Two fields with nobody: one picked, still refused for the other, then both. Each farm pays its own price, $9 for Jones and $10 for Smith; each pick is one line in the feed', '0 picked, picked, Jones 100, none, JOB_FIELD_NO_BILLING_SPLIT, picked, 2 picked | Jones 18000+Smith 20000 | Jones+Smith | locks West West', (() => { asFixture(`UPDATE public.customers SET assigned_tier=2 WHERE id='${JONES}';`); const billed = bill(P.two); asFixture(`UPDATE public.customers SET assigned_tier=1 WHERE id='${JONES}';`); return `${one} | ${billed} | ${feed(P.two)} | locks ${lock(P.two)} ${lock(P.two, P.two.fields[1])}`; })());
  const k5 = `pick-${nid()}`; const first5 = pick(P.again, WEST, { key: k5 }); const twice5 = pick(P.again, WEST, { key: k5 }); const other5 = pick(P.again, JONES, { key: k5 }); const change5 = pick(P.again, JONES);
  same('G5c', 'The same key twice writes once, with another farm it is refused; picked again before the invoice; refused once invoiced', 'picked picked IDEMPOTENCY_INTENT_MISMATCH picked | West+Jones | Jones 20000 | JOB_PAYER_PICK_REFUSED Jones 100 West+Jones', `${first5} ${twice5} ${other5} ${change5} | ${feed(P.again)} | ${bill(P.again)} | ${pick(P.again, WEST)} ${shares(P.again)} ${feed(P.again)}`);
  pick(P.void, JONES); const billedV = bill(P.void); const invoice = val(`SELECT id FROM public.invoices WHERE job_id='${P.void.job}' AND deleted_at IS NULL AND status<>'cancelled';`); addSplit(P.void.fields[0], NEW_SPLIT, "'2026-11-01'");
  call(ADMIN, `public.transfer_invoice_to_job('${invoice}'::uuid,'${ADMIN}'::uuid,'back-${nid()}')`, 'back to the job');
  same('G5d', 'Invoiced to the wrong farm and sent back to the job: the pick can be changed, also when Field Setup got a split since, and the job bills the farm picked last', 'Jones 20000 | completed picked West 100 West 20000', `${billedV} | ${status(P.void)} ${pick(P.void, WEST)} ${shares(P.void)} ${bill(P.void)}`);
  // Opened again and started again, a pick of before is none any more.
  const reopened = quoted('ordinary', [field(JONES)]); asFixture(`INSERT INTO public.job_payer_picks(job_id,field_id,customer_id,picked_by) VALUES ('${reopened.job}','${reopened.fields[0]}','${JONES}','${ADMIN}');`); start(reopened); finish(reopened);
  same('G5f', 'A farm saved by a start is no pick, also when it is the farm of an earlier one', '0 picked JOB_PAYER_PICK_REFUSED Jones 100', `${pickedOn(reopened)} ${pick(reopened, WEST)} ${shares(reopened)}`);
  // Refused, and nothing written.
  const linked = done([field(JONES)]); asFixture(`DELETE FROM public.job_field_shares WHERE job_id='${linked.job}';`); pick(linked, JONES); asFixture(`INSERT INTO public.job_payer_program_links(job_id,field_id,payer_id,quote_id,section_id) VALUES ('${linked.job}','${linked.fields[0]}','${JONES}','${nid()}','${nid()}');`);
  const CLOSED = nid(); asFixture(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CLOSED}','Closed',false,1);`);
  const dataRefused = data(); const savedOne = others[3]; const handSplit = oldShort.completed; const tankDone = quoted('tank', [field(JONES)]); START.load(tankDone); finish(tankDone); const removed = finish(withGap([field(JONES)])); const savedByStart = finish(withGap([field(JONES)]));
  addSplit(P.setup.fields[0], NEW_SPLIT, "'2026-11-01'"); asFixture(`UPDATE public.jobs SET deleted_at=now() WHERE id='${removed.job}';`); void dataRefused;
  const dataNow = data();
  const refused = { 'a started job': pick(P.started, JONES), 'a tank job': pick(tankDone, JONES), 'an invoiced job': pick(savedOne, WEST), 'a deleted job': pick(removed, JONES), 'a field of another job': pick(P.roles, JONES, { f: P.again.fields[0] }), 'a split in Field Setup': pick(P.setup, JONES), 'a split saved by hand': pick(handSplit, SMITH), 'a farm saved at the start': pick(savedByStart, WEST),
    'no such farm': pick(P.roles, nid()), 'an inactive farm': pick(P.roles, CLOSED), 'a linked program': pick(linked, WEST), 'no key': refusal(rpc(ADMIN, `public.pick_completed_job_payer('${P.roles.job}'::uuid,'${P.roles.fields[0]}'::uuid,'${JONES}'::uuid,NULL)`)) };
  same('G5e', 'Refused, with nothing written', 'a started job: JOB_PAYER_PICK_REFUSED; a tank job: JOB_PAYER_PICK_REFUSED; an invoiced job: JOB_PAYER_PICK_REFUSED; a deleted job: JOB_NOT_FOUND; a field of another job: JOB_PAYER_PICK_REFUSED; a split in Field Setup: JOB_PAYER_PICK_REFUSED; a split saved by hand: JOB_PAYER_PICK_REFUSED; a farm saved at the start: JOB_PAYER_PICK_REFUSED; no such farm: JOB_PAYER_PICK_REFUSED; an inactive farm: JOB_PAYER_PICK_REFUSED; a linked program: JOB_PAYER_PICK_REFUSED; no key: IDEMPOTENCY_KEY_REQUIRED | same; Jones 10000+Smith 10000',
    `${Object.entries(refused).map(([k, v]) => `${k}: ${v}`).join('; ')} | ${data() === dataNow ? 'same' : 'ROWS CHANGED'}; ${bill(P.setup)}`);
  const TRIES = ['SELECT count(*) FROM public.job_payer_picks', `INSERT INTO public.job_payer_picks(job_id,field_id,customer_id) VALUES ('${P.roles.job}','${P.roles.fields[0]}','${JONES}')`, 'UPDATE public.job_payer_picks SET picked_at=now()', 'DELETE FROM public.job_payer_picks',
    `SELECT public._job_payer_is_picked('${P.roles.job}','${P.roles.fields[0]}')`, `SELECT public._field_payers_today('${P.roles.fields[0]}','${JONES}')`, `SELECT public._make_job_splits_whole('${P.roles.job}',NULL)`, `SELECT public._settle_saved_job_payers('${P.roles.job}','[]')`];
  const asRole = (role, uid, sql) => runSql(`BEGIN; ${uid ? H.claims(uid) : ''} SET LOCAL ROLE ${role}; ${sql}; ROLLBACK;`).stderr;
  const denied = [['authenticated', ADMIN], ['authenticated', REP], ['service_role', null]].flatMap(([role, uid]) => TRIES.map((sql) => asRole(role, uid, sql))).concat(TRIES.map((sql) => attemptAnon(sql).stderr)).map((e) => (/permission denied/.test(e) ? 'denied' : `NOT DENIED ${e.slice(0, 80)}`));
  same('W1', 'Crew, a rep without the Jobs page, nobody signed in and the service key can not pick; nobody reaches the table or the private functions', 'INSUFFICIENT_ROLE PAGE_ACCESS_DENIED denied denied none | denied x32',
    `${pick(P.roles, JONES, { by: APP })} ${pick(P.roles, JONES, { by: DENIED_REP })} ${/permission denied/.test(attemptAnon(`SELECT ${pickExpr(P.roles, JONES)}`).stderr) ? 'denied' : 'NOT DENIED'} ${/permission denied/.test(asRole('service_role', null, `SELECT ${pickExpr(P.roles, JONES)}`)) ? 'denied' : 'NOT DENIED'} ${shares(P.roles)} | ${[...new Set(denied)].join(', ')} x${denied.length}`);

  const feedLine = (kind) => { const e = asRole('authenticated', ADMIN, `INSERT INTO public.activity_feed(event_type,description,performed_by,related_entity_type,related_entity_id) VALUES ('${kind}','Job X: West picked as the farm that pays for North','${ADMIN}','job','${P.roles.job}')`); return /row-level security/.test(e) ? 'refused' : /ERROR/.test(e) ? e.slice(0, 120) : 'written'; };
  same('W2', 'Nobody signed in can write the feed line of a pick by themselves, however it is spelled; other lines are written as before, and those that were reserved still are', 'refused refused written refused', ['job_payer_picked', 'Job-Payer Picked', 'job_note_added', 'job_invoiced'].map(feedLine).join(' '));

  // --- At the same moment ---------------------------------------------------------------------------------------------------------
  const into = (expression) => `SELECT ${expression} INTO r;`; const invoicing = (J) => into(`public.transfer_job_to_invoice('${J.job}'::uuid,'${ADMIN}'::uuid,'bill-${nid()}')`);
  const said = (race) => `${race.waited ? 'waited' : 'DID NOT WAIT'} ${race.results.map((r) => { const m = r.stderr.match(/RACE_RESULT\|(ok|error)\|([^\r\n]*)/); return m ? (m[1] === 'ok' ? 'ok' : refusal(m[2])) : `exit ${r.code}`; }).join('/')}`;
  const r1 = await raceInOrder(into(pickExpr(P.race1, JONES)), ADMIN, invoicing(P.race1), ADMIN, 'pick-invoice');
  pick(P.race2, JONES); const r2 = await raceInOrder(invoicing(P.race2), ADMIN, into(pickExpr(P.race2, WEST)), REP, 'invoice-pick');
  const today = val(`SELECT ${TODAY};`); const f3 = P.race3.fields[0];
  const r3 = await raceInOrder(into(`public.set_field_billing_split('${f3}'::uuid,'${today}'::date,'[{"customer_id":"${JONES}","product_share_micro_pct":50000000,"application_share_micro_pct":50000000},{"customer_id":"${SMITH}","product_share_micro_pct":50000000,"application_share_micro_pct":50000000}]'::jsonb,NULL,'halves','split-${nid()}',NULL)`), ADMIN, into(pickExpr(P.race3, WEST)), REP, 'split-pick');
  same('R1', 'A pick beside Create Invoice, in both orders, and beside a split being saved in Field Setup: the second waits, and sees what the first did', 'waited ok/ok Jones 20000 | waited ok/JOB_PAYER_PICK_REFUSED Jones 20000 | waited ok/JOB_PAYER_PICK_REFUSED none',
    `${said(r1)} ${invoices(P.race1)} | ${said(r2)} ${invoices(P.race2)} | ${said(r3)} ${shares(P.race3)}`);

  // --- The smoke chain, the undo, and the apply again -----------------------------------------------------------------------------
  const smoke = (name) => /ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: lf(smokeFile(name)), allowFailure: true }).stderr)?.[1] ?? '(no error raised)';
  const dataSmoke = data();
  same('K1', 'The smoke chain passes and saves nothing; that of the owner lock still passes', 'SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK same', `${['smoke-owner-lock-gaps.sql', 'smoke-field-owner-locks-at-start.sql'].map(smoke).join(' ')} ${data() === dataSmoke ? 'same' : 'ROWS CHANGED'}`);
  pick(P.undo, JONES);
  const REVERSE_SQL = lf(smokeFile('owner-lock-gaps-reverse.sql')); const undo = () => errorOf(runSql(REVERSE_SQL)); const LEDGER = 'supabase_migrations.schema_migrations';
  psql(`INSERT INTO ${LEDGER}(version,name) VALUES ('20990101000000','20990101000000_later');`); const waits = undo(); psql(`DELETE FROM ${LEDGER} WHERE version='20990101000000';`);
  psql('GRANT EXECUTE ON FUNCTION public._make_job_splits_whole(uuid,uuid[]) TO authenticated;'); const changed = undo(); psql('REVOKE EXECUTE ON FUNCTION public._make_job_splits_whole(uuid,uuid[]) FROM authenticated;');
  const dataUndo = data(); const undone = undo();
  same('U1', 'The undo waits for a later migration, refuses a changed function, then puts every function back, drops the table and changes no other row; it does not run twice',
    'later migrations are applied: 20990101000000_later | not as 20270510110000 wrote it: public._make_job_splits_whole(uuid,uuid[]) | applied | same same gone | 20270510110000 is not in the ledger',
    `${waits.split('. ')[0]} | ${changed.split('. ')[0]} | ${undone} | ${state() === stateBefore ? 'same' : 'CHANGED'} ${data() === dataUndo ? 'same' : 'ROWS CHANGED'} ${val("SELECT COALESCE(to_regclass('public.job_payer_picks')::text,'gone');")} | ${undo().split(',')[0]}`);
  same('U2', 'After the undo: a farm that was picked is billed, a lock taken from a bill stays, and jobs save and start', 'Jones 20000 | Jones | in_progress Jones 100', `${bill(P.undo)} | ${lock(stillBilled)} | ${(() => { const J = quoted('ordinary', [field(JONES)]); pageSave(J); start(J); return `${status(J)} ${shares(J)}`; })()}`);
  same('U3', 'It applies again', 'applied same', `${applyText(MINE_SQL)} ${state() === stateAfter ? 'same' : 'CHANGED'}`);
  void before; void FARMS; void startExpr; void locksBefore;
  return 'stop';
}

try {
  prepareDatabase();
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true, afterApply: () => replay({ stopBefore: LOCK_FILE }), extra: cases });
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length || CASES.length === 0 ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
  if (!BREAK) {
    mkdirSync(PROOF_DIR, { recursive: true });
    writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
    writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
    say(`PROOF_OUTPUT ${PROOF_DIR}`);
  }
  process.exitCode = failed.length || CASES.length === 0 ? 1 : 0;
} finally {
  rmSync(MINE_DIR, { recursive: true, force: true });
  // Only this run's own container: removeContainer does nothing unless this process created it.
  if (process.env.KEEP_CONTAINER !== '1' && !process.env.OWNER_GAPS_CONTAINER) removeContainer();
  else say(`CONTAINER_KEPT ${NAME}`);
}
