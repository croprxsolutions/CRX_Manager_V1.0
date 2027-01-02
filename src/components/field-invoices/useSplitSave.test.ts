import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

/** A fake server with the real save function's retry rules: a used key answers the same request with its receipt and refuses a changed one, then a closed split is not saved again. */
const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('../../lib/db', async () => ({ ...(await vi.importActual<typeof import('../../lib/db')>('../../lib/db')), supabaseUntyped: { rpc, from } }));

import { SplitSaveStop, useSplitSave, type SplitSaveArgs } from './useSplitSave';

type Reply = { data: unknown; error: unknown };
type Sent = SplitSaveArgs & { p_idempotency_key: string };
interface Draft { line: string; savedAt: string; updatedAt: string; deletedAt: string | null; status?: string; /** More invoices in the split. */ others?: object[]; /** The invoices can't be seen: the read answers with none. */ emptyRead?: boolean }
let drafts: Map<string, Draft>;
let receipts: Map<string, { request: string; id: string }>;
let steps: Array<(run: () => Reply) => Reply>;
let sent: Sent[];
let readsFail: boolean;
let left: boolean;

const noAnswer: Reply = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
const lost = (run: () => Reply) => { run(); return noAnswer; };
const neverArrived = () => noAnswer;
const normal = (run: () => Reply) => run();
const refused = (message: string) => (): Reply => ({ data: null, error: { message, code: 'P0001' } });

function store({ p_idempotency_key: key, ...rest }: Sent): Reply {
  const request = JSON.stringify(rest);
  const used = receipts.get(key);
  if (used && used.request !== request) return refused('IDEMPOTENCY_PAYLOAD_CONFLICT')();
  const target = rest.p_billing_set_id ? drafts.get(rest.p_billing_set_id) : undefined;
  if (!used && target && (target.deletedAt || !['draft', 'unposted'].includes(target.status ?? 'draft'))) return refused('SPLIT_DRAFT_CLOSED: closed')();
  const id = used?.id ?? rest.p_billing_set_id ?? `set-${drafts.size + 1}`;
  if (!used) {
    const now = `t${receipts.size + 1}`;
    drafts.set(id, { line: String(rest.p_lines[0].description), savedAt: now, updatedAt: now, deletedAt: null });
    receipts.set(key, { request, id });
  }
  return { data: { billing_set_id: id, invoice_group_id: `group-${id}` }, error: null };
}
function query(answer: (set: string) => Reply) {
  let set = '';
  const q: Record<string, unknown> = { then: (ok: (r: Reply) => unknown) => Promise.resolve(answer(set)).then(ok) };
  for (const name of ['select', 'not', 'order', 'abortSignal']) q[name] = () => q;
  q.eq = (_column: string, value: string) => { set = value; return q; };
  return q;
}
beforeEach(() => {
  drafts = new Map(); receipts = new Map(); steps = []; sent = []; readsFail = false; left = false;
  rpc.mockImplementation((_name: string, args: Sent) => ({
    abortSignal: () => { sent.push(args); return Promise.resolve((steps.shift() ?? normal)(() => store(args))); },
  }));
  from.mockImplementation((table: string) => query((set) => {
    if (readsFail) return noAnswer;
    const d = drafts.get(set)!;
    return { error: null, data: table === 'field_app_billing_lines' ? [{ created_at: d.savedAt }]
      : d.emptyRead ? [] : [{ id: `inv-${set}`, customer_id: 'c', invoice_number: `INV-${set}`, status: d.status ?? 'draft', deleted_at: d.deletedAt, updated_at: d.updatedAt }, ...(d.others ?? [])] };
  }));
});

function open(isAdmin = false) {
  const { result } = renderHook(() => useSplitSave('user-1', isAdmin));
  /** Saves one line and answers with the set it went to, or with why it stopped. */
  const save = (line: string, job: string | null = null, onPage: string | null = null) => result.current.save({
    p_billing_set_id: onPage, p_source_job_id: job, p_invoice: {}, p_fields: [], p_lines: [{ description: line }], p_performed_by: 'user-1', p_application_service_id: null,
  }, job ?? '', () => left).then((r) => r.billing_set_id, (e: Error) => (e instanceof SplitSaveStop ? e.message : `refused: ${e.message}`));
  return { save, note: () => result.current.openNote()?.message ?? null, leaveNote: () => result.current.leaveNote(null) };
}
const lines = () => [...drafts].map(([id, d]) => `${id}:${d.line}`);

it('finds the draft whichever of several unanswered saves the server kept', async () => {
  const { save } = open();
  steps = [neverArrived, lost, lost];
  await save('First', 'J1');
  await save('Second', 'J1');
  await save('Third', 'J1');
  expect(lines()).toEqual(['set-1:Second']);
  expect(await save('Fourth', 'J1')).toBe('set-1');
  expect(lines()).toEqual(['set-1:Fourth']);
});

it('a draft without a job is never saved over, even with its own lines back on the page; once cancelled, Save starts a new split under a new key', async () => {
  const { save } = open();
  steps = [lost];
  await save('First');
  expect(await save('Corrected')).toMatch(/INV-set-1.*Do not post it.*Cancel draft/);
  expect(await save('First')).toMatch(/Do not post it/);
  expect(await save('Corrected', 'J1')).toMatch(/Do not post it/);
  expect(lines()).toEqual(['set-1:First']);
  drafts.get('set-1')!.deletedAt = 'now';
  expect(await save('First')).toBe('set-2');
  expect(lines()).toEqual(['set-1:First', 'set-2:First']);
  expect(sent.at(-1)!.p_billing_set_id).toBeNull();
  expect(sent.at(-1)!.p_idempotency_key).not.toBe(sent[0].p_idempotency_key);
});

it('looks at the draft again when the corrected save never arrived and an admin cancelled meanwhile', async () => {
  const { save } = open();
  steps = [lost, normal, normal, neverArrived];
  await save('First', 'J1');
  expect(await save('Second', 'J1')).toMatch(/may have gone through/);
  drafts.get('set-1')!.deletedAt = 'now';
  expect(await save('Third', 'J1')).toMatch(/can’t go on a split again/);
  expect(lines()).toEqual(['set-1:First']);
});

it('an unchanged retry never calls an unreadable draft saved, and starts a new split once the draft is cancelled', async () => {
  const { save, note } = open();
  steps = [lost];
  await save('First');
  readsFail = true;
  expect(await save('First')).toMatch(/could not be checked/);
  expect(note()).toMatch(/may have gone through/);
  readsFail = false;
  drafts.get('set-1')!.deletedAt = 'now';
  expect(await save('First')).toBe('set-2');
  expect(sent.at(-1)!.p_idempotency_key).not.toBe(sent[0].p_idempotency_key);
});

/** A split saved and answered, then a re-save of it that got no answer, then an admin cancels it. */
async function cancelledAfterALostResave(resave: (run: () => Reply) => Reply, job: string | null) {
  const page = open();
  expect(await page.save('First', job)).toBe('set-1');
  steps = [resave];
  expect(await page.save('Second', job, 'set-1')).toMatch(/may have gone through/);
  drafts.get('set-1')!.deletedAt = 'now';
  return page;
}
it.each([
  ['arrived, nothing changed since', lost, 'Second'],
  ['arrived, a line changed since', lost, 'Third'],
  ['never arrived, nothing changed since', neverArrived, 'Second'],
  ['never arrived, a line changed since', neverArrived, 'Third'],
] as const)('no job, a lost re-save that %s: one press starts a new split once an admin has cancelled', async (_name, resave, line) => {
  const { save, note } = await cancelledAfterALostResave(resave, null);
  expect(await save(line, null, 'set-1')).toBe('set-2');
  expect(lines()).toEqual([`set-1:${resave === lost ? 'Second' : 'First'}`, `set-2:${line}`]);
  expect(note()).toBeNull();
});

it.each([['arrived', lost], ['never arrived', neverArrived]] as const)('with a job, a lost re-save that %s: nothing is written once an admin has cancelled, even with the job cleared', async (_name, resave) => {
  const { save } = await cancelledAfterALostResave(resave, 'J1');
  expect(await save('Second', 'J1', 'set-1')).toMatch(/J1 can’t go on a split again/);
  expect(lines()).toHaveLength(1);
});

it.each([['cleared', null], ['another one', 'J2']] as const)('the job of a lost re-save is the one the split was saved with, when the job box is %s before the first press after the cancel', async (_name, job) => {
  const { save } = await cancelledAfterALostResave(neverArrived, 'J1');
  expect(await save('Second', job, 'set-1')).toMatch(/J1 can’t go on a split again/);
  expect(await save('Second', job, 'set-1')).toMatch(/J1 can’t go on a split again/);
  expect(lines()).toEqual(['set-1:First']);
});

it('a re-save with nothing unanswered is refused as the server says', async () => {
  const { save } = open();
  await save('First');
  drafts.get('set-1')!.deletedAt = 'now';
  expect(await save('Second', null, 'set-1')).toMatch(/^refused: SPLIT_DRAFT_CLOSED/);
  expect(lines()).toEqual(['set-1:First']);
});

it('stops after a second refusal when the split looks open here but is closed on the server', async () => {
  const { save } = open();
  await save('First', 'J1');
  steps = [neverArrived];
  await save('Second', 'J1', 'set-1');
  sent = [];
  steps = [refused('SPLIT_DRAFT_CLOSED: closed'), refused('SPLIT_DRAFT_CLOSED: closed')];
  expect(await save('Second', 'J1', 'set-1')).toMatch(/^refused: SPLIT_DRAFT_CLOSED/);
  expect(sent).toHaveLength(2);
});

it('a refusal does not make the page forget the unanswered save', async () => {
  const { save, note } = open();
  steps = [lost, refused('SPLIT_BILLING_DISABLED')];
  await save('First', 'J1');
  expect(await save('First', 'J1')).toBe('refused: SPLIT_BILLING_DISABLED');
  expect(note()).toMatch(/may have gone through/);
  expect(await save('Corrected', 'J1')).toBe('set-1');
  expect(lines()).toEqual(['set-1:Corrected']);
});

it.each([
  ['no job, one of two invoices deleted', null, { others: [{ status: 'draft', deleted_at: 'now', updated_at: 'now' }] }, /Do not post it. It has been changed since/],
  ['the same job, one of two invoices deleted', 'J1', { others: [{ status: 'draft', deleted_at: 'now', updated_at: 'now' }] }, /changed since.*use Cancel draft, then bill J1 as a regular field invoice.*can’t go on a split again/],
  ['no job, posted and unposted', null, { status: 'unposted', updatedAt: 'later' }, /It has been changed since/],
  ['the same job, posted and unposted', 'J1', { status: 'unposted', updatedAt: 'later' }, /changed since/],
  ['no job, posted', null, { status: 'posted', updatedAt: 'later' }, /posted since. Do not bill this work again. Your latest changes may not be on it/],
  ['the same job, posted', 'J1', { status: 'posted', updatedAt: 'later' }, /posted since. Do not bill J1 again/],
  ['no job, read as empty', null, { emptyRead: true }, /invoices not shown/],
] as const)('an unchanged retry does not say saved, and nothing is saved over the draft after it: %s', async (_name, job, change, text) => {
  const { save } = open();
  steps = [lost];
  await save('First', job);
  Object.assign(drafts.get('set-1')!, change);
  expect(await save('First', job)).toMatch(text);
  expect(await save('Corrected', job)).toMatch(text);
  expect(lines()).toEqual(['set-1:First']);
});

it('an unchanged retry that finds the draft untouched is saved, and correcting it after that is an ordinary re-save', async () => {
  const { save, note } = open();
  steps = [lost];
  await save('First');
  expect(await save('First')).toBe('set-1');
  expect(note()).toBeNull();
});

it('another job writes nothing', async () => {
  const { save } = open();
  steps = [lost];
  await save('First', 'J1');
  expect(await save('Other', 'J2')).toMatch(/can’t change its job.*go back to J1/);
  expect(await save('Other')).toMatch(/To bill work without a job/);
  expect(lines()).toEqual(['set-1:First']);
});

it('keeps naming the found draft after the corrected save is refused or unanswered, and never says "not saved" meanwhile', async () => {
  const { save, note, leaveNote } = open();
  steps = [lost, normal, normal, refused('NO_PRICE')];
  await save('First', 'J1');
  expect(await save('Second', 'J1')).toBe('refused: NO_PRICE');
  expect(note()).toMatch(/went through for J1 \(INV-set-1\). What you changed since is not on it/);
  expect(leaveNote()).toMatch(/INV-set-1/);
  steps = [lost];
  expect(await save('Third', 'J1')).toMatch(/may have gone through.*INV-set-1/);
  readsFail = true;
  const unread = await save('Third', 'J1');
  expect(unread).toMatch(/could not be checked/);
  expect(unread).not.toMatch(/not saved/i);
});

it('tells an admin to cancel the draft, not to ask an admin', async () => {
  const { save } = open(true);
  steps = [lost];
  await save('First');
  const text = await save('Corrected');
  expect(text).toMatch(/Open that split and use Cancel draft/);
  expect(text).not.toMatch(/ask an admin/i);
});

it('writes nothing after the page was left while it was checking', async () => {
  const { save } = open();
  steps = [lost, normal, (run) => { left = true; return run(); }];
  await save('First', 'J1');
  await save('Corrected', 'J1');
  expect(lines()).toEqual(['set-1:First']);
  expect(sent).toHaveLength(3);
});

it.each([['the clock', Date], ['the page timer', performance]])('sends nothing once %s says the receipt may be gone', async (_name, source) => {
  const { save } = open();
  steps = [lost];
  await save('First');
  const now = vi.spyOn(source, 'now').mockReturnValue(source.now() + 21 * 60 * 60 * 1000);
  expect(await save('First')).toMatch(/can no longer check it/);
  now.mockRestore();
  expect(sent).toHaveLength(1);
});
