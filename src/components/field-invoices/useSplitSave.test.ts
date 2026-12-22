import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

/** A fake server with the real save function's retry rules: a used key answers the same request with its receipt and refuses a changed one. */
const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('../../lib/db', async () => ({ ...(await vi.importActual<typeof import('../../lib/db')>('../../lib/db')), supabaseUntyped: { rpc, from } }));

import { SplitSaveStop, useSplitSave, type SplitSaveArgs } from './useSplitSave';

type Reply = { data: unknown; error: unknown };
type Sent = SplitSaveArgs & { p_idempotency_key: string };
interface Draft { line: string; savedAt: string; updatedAt: string; deletedAt: string | null }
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
      : [{ id: `inv-${set}`, customer_id: 'c', invoice_number: `INV-${set}`, status: 'draft', deleted_at: d.deletedAt, updated_at: d.updatedAt }] };
  }));
});

function open() {
  const { result } = renderHook(() => useSplitSave('user-1'));
  /** Saves one line and answers with the set it went to, or with why it stopped. */
  const save = (line: string, job: string | null = null) => result.current.save({
    p_billing_set_id: null, p_source_job_id: job, p_invoice: {}, p_fields: [], p_lines: [{ description: line }], p_performed_by: 'user-1', p_application_service_id: null,
  }, job ?? '', () => left).then((r) => r.billing_set_id, (e: Error) => (e instanceof SplitSaveStop ? e.message : `refused: ${e.message}`));
  return { save, hasUnanswered: () => result.current.hasUnanswered() };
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

it('an unchanged retry never calls a cancelled or unreadable draft saved', async () => {
  const { save, hasUnanswered } = open();
  steps = [lost];
  await save('First');
  readsFail = true;
  expect(await save('First')).toMatch(/could not be checked/);
  expect(hasUnanswered()).toBe(true);
  readsFail = false;
  drafts.get('set-1')!.deletedAt = 'now';
  expect(await save('First')).toMatch(/has been cancelled since.*start a new split/);
  expect(await save('First')).toBe('set-2');
});

it('a refusal does not make the page forget the unanswered save', async () => {
  const { save, hasUnanswered } = open();
  steps = [lost, refused('SPLIT_BILLING_DISABLED')];
  await save('First', 'J1');
  expect(await save('First', 'J1')).toBe('refused: SPLIT_BILLING_DISABLED');
  expect(hasUnanswered()).toBe(true);
  expect(await save('Corrected', 'J1')).toBe('set-1');
  expect(lines()).toEqual(['set-1:Corrected']);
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
