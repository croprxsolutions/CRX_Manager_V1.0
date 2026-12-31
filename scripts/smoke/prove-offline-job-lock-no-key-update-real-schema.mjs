#!/usr/bin/env node
/**
 * Real-schema race test: a field job finished through offline sync at the same moment as other work (#2257).
 *
 * Tests today's behaviour; it applies no candidate migration. It was written for a lock change that was parked and must
 * not ship: docs/plans/2026-12-23-offline-job-lock-parked-NOTE.md says why.
 *
 * Builds the production baseline plus every migration on this checkout in a container with no network
 * (scripts/smoke/undo-paths/harness.mjs), then with real concurrent sessions checks:
 *   1. two jobs on one booking finish at once, one offline and one direct, in the order that can deadlock. Either both
 *      finish, or PostgreSQL cancels exactly one with nothing of it saved, and a retry finishes it. Never a double
 *      stock move, a second application record or a half-saved job;
 *   2. one job finished offline and directly at once (another key, then the same key) completes once;
 *   3. an office edit in progress: the offline call waits, then goes to office review without completing the job.
 * Each step waits until the database shows the session blocked by the session it should be blocked by, not a fixed delay.
 *
 * Run: node scripts/smoke/prove-offline-job-lock-no-key-update-real-schema.mjs   (needs Docker; never touches live)
 * Prints OFFLINE_JOB_RACE_PROOF_PASS. To iterate on a container already built by the harness (disposable; the test
 * leaves its rows in it): UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  ROOT, NAME, buildContainer, seedUsers, psql, scalar, removeContainer, USERS,
} from './undo-paths/harness.mjs';

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const ADMIN = USERS.admin;
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];

const open = new Set();
/** A real concurrent session. `hold` keeps its transaction open until release(). */
function session(label, sql, { hold = false } = {}) {
  const c = spawn('docker', [...PSQL, '-A', '-t'], { cwd: ROOT });
  open.add(c);
  let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.stdin.on('error', () => {}); // psql stops at the first error; its output says why
  const s = { label, ended: false, output: () => out, release: () => c.stdin.end('COMMIT;\n') };
  s.done = new Promise((resolve) => { c.on('close', (code) => { open.delete(c); s.ended = true; resolve({ code, out }); }); });
  c.stdin.write(`\\set VERBOSITY verbose\nSET application_name = '${label}';\nBEGIN;\n${sql}\n${hold ? `SELECT 'HELD ${label}';\n` : ''}`);
  if (!hold) s.release();
  s.held = async () => { await until(() => out.includes(`HELD ${label}`), `${label} never took its lock:\n`, () => out); };
  return s;
}
async function until(check, message, detail = () => '') {
  for (const t0 = Date.now(); Date.now() - t0 < 15000; await new Promise((r) => setTimeout(r, 100))) if (check()) return;
  throw new Error(`${message}${detail()}`);
}
/** Waits until `waiter` is blocked by exactly `holder`. */
const blockedBy = (waiter, holder) => until(() => {
  assert.ok(!waiter.ended, `${waiter.label} ended before it was blocked:\n${waiter.output()}`);
  return scalar(`SELECT count(*) FROM pg_stat_activity a, unnest(pg_blocking_pids(a.pid)) p JOIN pg_stat_activity b ON b.pid = p
    WHERE a.application_name = '${waiter.label}' AND b.application_name = '${holder.label}';`) !== '0';
}, `${waiter.label} was never blocked by ${holder.label}`);
const signedIn = `SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', false);
  SELECT set_config('request.jwt.claim.sub', '${ADMIN}', false); SET ROLE authenticated;`;
const made = {};
const ids = (n) => (made[n] ??= randomUUID()); // fresh each run, so a reused container works
const CUST = ids('c1');
const P = ids('b1');
const RUN = CUST.slice(0, 8);

function seedBooking(tag, quote, jobs) {
  // Fixture rows only, in replica mode: the quote send and price guards are not what this proves. The draws below
  // come from the real booking sync, and the completions run every normal trigger.
  psql(`SET session_replication_role = replica;
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, status, is_planned)
      VALUES ('${quote}', '${RUN}-${tag}', '${CUST}', '${ADMIN}', 'sent', true);
    INSERT INTO public.quote_sections (id, quote_id) VALUES ('${ids(`5${tag}`)}', '${quote}');
    INSERT INTO public.quote_items (quote_id, section_id, product_id, total_units_needed)
      VALUES ('${quote}', '${ids(`5${tag}`)}', '${P}', 10);
    ${jobs.map((j, i) => `INSERT INTO public.jobs (id, job_number, customer_id, job_date, quote_id, status, created_by)
      VALUES ('${j}', '${RUN}-${tag}-${i}', '${CUST}', current_date, '${quote}', 'in_progress', '${ADMIN}');
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, sort_order, customer_supplied)
      VALUES ('${j}', '${P}', 1, 'Gal', 1, false);`).join('\n')}
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  // Build the booking's draws through the real sync, signed in.
  psql(`SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', false); SELECT public._sync_quote_job_reservations('${quote}', NULL);`);
  for (const j of jobs) {
    assert.equal(scalar(`SELECT count(*) FROM public.job_product_draws WHERE job_id = '${j}';`), '1', `${tag}: every active job on the booking draws`);
  }
}
/** Saves the offline completion the way the app does, so its receipt carries what today's processor expects. */
function receipt(action, job, key) {
  psql(`${signedIn} SELECT public.stage_offline_action('${action}', 'complete_job', '${job}', 1, now(), '{}'::jsonb, '${key}',
    (SELECT updated_at FROM public.jobs WHERE id = '${job}'));`);
  assert.equal(receiptState(action), 'received/0/-', 'the saved offline completion waits to be processed');
}
const offlineCall = (action, key) => `SELECT 'O ' || public.process_offline_action('${action}', '${key}')::text;`;
const directCall = (job, key) => `SELECT 'D ' || public.complete_job('${job}', '{}'::jsonb, '${ADMIN}', '${key}')::text;`;
const receiptState = (action) => scalar(`SELECT status || '/' || attempt_count || '/' || coalesce(failure_code, '-') FROM public.offline_action_receipts WHERE client_action_id = '${action}';`);
const sideEffects = (job) => scalar(`SELECT (SELECT status FROM public.jobs WHERE id = '${job}')
  || '/' || (SELECT count(*) FROM public.inventory_transactions WHERE job_id = '${job}' AND transaction_type = 'job_applied')
  || '/' || (SELECT coalesce(sum(quantity), 0)::numeric(12,2) FROM public.inventory_transactions WHERE job_id = '${job}' AND transaction_type = 'job_applied')
  || '/' || (SELECT count(*) FROM public.application_records WHERE source_id = '${job}')
  || '/' || (SELECT count(*) FROM public.job_product_draws WHERE job_id = '${job}');`);

const onHand = () => Number(scalar(`SELECT quantity_available FROM public.inventory WHERE product_id = '${P}' AND location = 'Main Warehouse';`));
const deadlock = (r) => /ERROR:\s+40P01:/.test(r.out);

async function main() {
  if (!REUSE) { buildContainer(); seedUsers(); }
  psql(`INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] ${RUN} Farm', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, is_active)
      VALUES ('${P}', '[PROVER] ${RUN} Product', '${RUN}-P', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 16, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${P}', 'Main Warehouse', 'Gal', 100, 0, 0);`);

  // A job completed alone sets the expected side effects (status / stock moves / quantity moved / application records / draws).
  const [QC, JC] = [ids('qc'), ids('c9')];
  seedBooking('c', QC, [JC]);
  psql(`${signedIn} ${directCall(JC, `control-${JC}`)}`);
  const DONE = sideEffects(JC);
  assert.match(DONE, /^completed\/1\/-?1\.00\/1\/1$/, `a job completed alone: ${DONE}`);
  assert.equal(onHand(), 99, 'a job completed alone takes 1 out of stock');
  console.log(`[control] a job completed alone: status/stock moves/quantity moved/application records/draws = ${DONE}`);

  // 1. Two jobs on one booking. The office holds the booking, so the direct completion of J2 stops on it already holding
  // the record-number lock; the offline completion of J1 takes its job and waits for that number lock; the booking is
  // released and J2's booking sync then needs J1's row.
  const [Q1, J1, J2, A1] = [ids('q1'), ids('11'), ids('12'), ids('e1')];
  const [offKey, dirKey] = [`off-${A1}`, `direct-${J2}`];
  seedBooking('1', Q1, [J1, J2]);
  receipt(A1, J1, offKey);
  const untouched = [sideEffects(J1), sideEffects(J2)];
  const booking = session('booking', `SELECT 1 FROM public.quotes WHERE id = '${Q1}' FOR UPDATE;`, { hold: true });
  await booking.held();
  const direct = session('direct', `${signedIn} ${directCall(J2, dirKey)}`);
  await blockedBy(direct, booking);
  const offline = session('offline', `${signedIn} ${offlineCall(A1, offKey)}`);
  await blockedBy(offline, direct);
  booking.release();
  const [d, o] = await Promise.all([direct.done, offline.done]);
  assert.equal((await booking.done).code, 0);
  const lost = [[d, 'direct', J2, untouched[1]], [o, 'offline', J1, untouched[0]]].filter(([r]) => r.code !== 0);
  assert.ok(lost.length <= 1, `at most one side may be cancelled:\n${d.out}\n${o.out}`);
  for (const [r, side, job, before] of lost) {
    assert.ok(deadlock(r), `the ${side} call may only fail as the deadlock victim:\n${r.out}`);
    assert.equal(sideEffects(job), before, `nothing of the cancelled ${side} completion may be saved`);
    if (side === 'offline') assert.equal(receiptState(A1), 'received/0/-', 'its receipt stays received with the attempt rolled back, so the phone retries');
    assert.equal(onHand(), 98, 'only the finished job took stock');
    psql(`${signedIn} ${side === 'offline' ? offlineCall(A1, offKey) : directCall(J2, dirKey)}`);
  }
  assert.equal(receiptState(A1), 'succeeded/1/-');
  assert.deepEqual([sideEffects(J1), sideEffects(J2)], [DONE, DONE]);
  assert.equal(onHand(), 97, 'each job took 1 out of stock, once');
  console.log(`[case 1] two jobs on one booking: ${lost.length ? `the ${lost[0][1]} call was cancelled by a deadlock, nothing of it was saved, and a retry finished it` : 'both finished, no deadlock'}; one stock move, one draw and one set of records each`);

  // 2. The same job, offline first, then the direct call with another key and with the receipt's own key.
  for (const [n, sameKey] of [['31', false], ['32', true]]) {
    const [Q, J, A] = [ids(`q${n}`), ids(n), ids(`e${n}`)];
    seedBooking(n, Q, [J]);
    receipt(A, J, `off-${A}`);
    const stock = onHand();
    const first = session(`first${n}`, `${signedIn} ${offlineCall(A, `off-${A}`)}`, { hold: true });
    await first.held();
    const second = session(`second${n}`, `${signedIn} ${directCall(J, sameKey ? `off-${A}` : `direct-${J}`)}`);
    await blockedBy(second, first);
    first.release();
    const [f, x] = await Promise.all([first.done, second.done]);
    assert.equal(f.code, 0, f.out);
    assert.ok(!deadlock(x), x.out);
    if (sameKey) {
      const number = (r) => /"record_number": "([^"]+)"/.exec(r.out)?.[1];
      assert.equal(x.code, 0, `the same request repeated gets the saved answer:\n${x.out}`);
      assert.ok(number(f) && number(x) === number(f), `both answers name one record:\n${f.out}\n${x.out}`);
    } else assert.ok(x.code === 0 || /completed/.test(x.out), `the direct call may only be refused because the job is already completed:\n${x.out}`);
    assert.equal(receiptState(A), 'succeeded/1/-');
    assert.equal(sideEffects(J), DONE, x.out);
    assert.equal(onHand(), stock - 1, 'the job took stock once');
    console.log(`[case 2] same job, ${sameKey ? 'same key' : 'another key'}: the direct call waited, the job completed once (direct call ${x.code === 0 ? 'returned' : 'refused'})`);
  }

  // 3. An office edit in progress: the offline call waits for it, then goes to office review.
  const [Q6, J6, A6] = [ids('q6'), ids('61'), ids('e6')];
  seedBooking('6', Q6, [J6]);
  receipt(A6, J6, `off-${A6}`);
  const [before6, stock6] = [sideEffects(J6), onHand()];
  const edit = session('edit', `UPDATE public.jobs SET notes = '[PROVER] office edit', updated_at = clock_timestamp() WHERE id = '${J6}';`, { hold: true });
  await edit.held();
  const late = session('late', `${signedIn} ${offlineCall(A6, `off-${A6}`)}`);
  await blockedBy(late, edit);
  edit.release();
  assert.equal((await edit.done).code, 0);
  const l = await late.done;
  assert.equal(l.code, 0, l.out);
  assert.match(l.out, /TARGET_STATE_CONFLICT/);
  assert.equal(receiptState(A6), 'needs_review/0/TARGET_STATE_CONFLICT');
  assert.equal(sideEffects(J6), before6);
  assert.equal(onHand(), stock6);
  console.log('[case 3] an office edit in progress: the offline call waited, then went to office review without completing the job');

  console.log('OFFLINE_JOB_RACE_PROOF_PASS');
}

try { await main(); } finally { for (const c of open) c.stdin.end(); /* closing input drops any held lock */ if (!REUSE) removeContainer(); }
