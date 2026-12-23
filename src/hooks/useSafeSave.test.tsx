import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRpc, auth } = vi.hoisted(() => ({ mockRpc: vi.fn(), auth: { user: '' } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ isSignedInAs: (id: string) => id === auth.user }) }));
vi.mock('../lib/db', () => ({
  supabase: { rpc: (...args: unknown[]) => ({ abortSignal: () => mockRpc(...args) }) },
  assertRpcResult: (data: unknown) => { if (data == null) throw new Error('returned no data'); return data; },
}));
// The real digest runs outside the fake clock, so on a busy computer a test could finish before it did.
vi.mock('../lib/idempotency', async () => ({
  ...await vi.importActual<typeof import('../lib/idempotency')>('../lib/idempotency'),
  digestIntentPayload: (value: unknown) => Promise.resolve(JSON.stringify(value)),
}));

import { refusalText, REMEMBER_MS, rememberedSaves, SAVE_LIMIT_MS, useSafeSave, type SafeSaveOutcome, type SafeSaveRequest } from './useSafeSave';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const REFUSAL = { code: 'P0001', message: 'QUANTITY_EXCEEDS_REMAINING' };
const LOST = { code: '', message: 'TypeError: Failed to fetch' };
type Reply = { data: unknown; error: unknown };
type Props = { user?: string; record: string | null; creates: boolean };

const saved = (id = 'd-1'): Reply => ({ data: { delivery_id: id, delivery_number: 'DEL-1' }, error: null });
const lost = (): Reply => ({ data: null, error: LOST });
const refused = (): Reply => ({ data: null, error: REFUSAL });
const answer = (state: string, record_id?: string): Reply => ({ data: { state, record_id }, error: null });

function form(props: Partial<Props> = {}) {
  return renderHook(({ user, record, creates }: Props) =>
    useSafeSave('create_delivery_with_items', user, record, { idField: 'delivery_id', creates }),
  { initialProps: { user: USER, record: 'order-1', creates: true, ...props } });
}
type Form = ReturnType<typeof form>;

/** Starts a save (or a retry) and lets every timer up to `ms` run. */
async function settle(start: () => Promise<SafeSaveOutcome>, ms = 60_000): Promise<SafeSaveOutcome | undefined> {
  let outcome: SafeSaveOutcome | undefined;
  await act(async () => {
    void start().then((value) => { outcome = value; });
    await vi.advanceTimersByTimeAsync(ms);
  });
  return outcome;
}
const run = (hook: Form, send: SafeSaveRequest['send'], content: unknown = { qty: 1 }, more: Partial<SafeSaveRequest> = {}) =>
  settle(() => hook.result.current.run({ content, send, ...more }));
const flush = (ms = 60_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Starts a save whose reply the test decides on later. */
async function hold(hook: Form, content: unknown = 1, more: Partial<SafeSaveRequest> = {}) {
  const held: { key: string; outcome?: SafeSaveOutcome; reply: (value: Reply) => Promise<void> } = { key: '', reply: async () => {} };
  await act(async () => {
    void hook.result.current.run({ content, ...more, send: (key) => new Promise<Reply>((resolve) => {
      held.key = key;
      held.reply = (value) => act(async () => { resolve(value); await vi.advanceTimersByTimeAsync(10); });
    }) }).then((value) => { held.outcome = value; });
    await vi.advanceTimersByTimeAsync(10);
  });
  return held;
}
const keyOf = (send: ReturnType<typeof vi.fn>, call = 0) => send.mock.calls[call][0] as string;

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  rememberedSaves.clear();
  auth.user = USER;
  mockRpc.mockReset().mockResolvedValue(answer('not_found'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useSafeSave', () => {
  it('returns the full reply, forgets the key, and the next save uses a new one', async () => {
    const hook = form();
    const send = vi.fn().mockResolvedValue(saved());
    expect(await run(hook, send)).toEqual({ status: 'saved', recordId: 'd-1', data: { delivery_id: 'd-1', delivery_number: 'DEL-1' }, firstNews: true });
    expect(keyOf(send)).toMatch(new RegExp(`^create_delivery_with_items:${USER}:[0-9a-f-]{36}$`));
    expect(hook.result.current.phase).toBe('idle');
    expect(window.sessionStorage.length).toBe(0);
    expect(mockRpc).not.toHaveBeenCalled();
    await run(hook, send);
    expect(keyOf(send, 1)).not.toBe(keyOf(send));
  });

  it.each([
    ['a lost reply', lost],
    ['an empty reply', (): Reply => ({ data: null, error: null })],
    ['a reply without the record id', (): Reply => ({ data: { ok: true }, error: null })],
  ])('%s: the lookup confirms the save by itself', async (_label, reply) => {
    const hook = form();
    mockRpc.mockResolvedValueOnce(answer('in_progress')).mockResolvedValueOnce(answer('saved', 'd-9'));
    const send = vi.fn().mockResolvedValue(reply());
    expect(await run(hook, send)).toEqual({ status: 'saved', recordId: 'd-9', data: null, firstNews: true });
    expect(mockRpc).toHaveBeenCalledWith('get_request_status', { p_request_key: keyOf(send) });
    expect(send).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.length).toBe(0);
  });

  it.each(['not_found', 'in_progress', 'retired', 'unclear'])('%s never counts as saved or as refused', async (state) => {
    const hook = form();
    mockRpc.mockResolvedValue(answer(state));
    expect(await run(hook, vi.fn().mockResolvedValue(lost()))).toEqual({ status: 'unknown' });
    expect(mockRpc).toHaveBeenCalledTimes(3);
    expect(hook.result.current.phase).toBe('unknown');
  });

  it('Try again sends the same content with the same key, and nothing else can be sent meanwhile', async () => {
    const hook = form();
    const send = vi.fn().mockResolvedValueOnce(lost()).mockResolvedValueOnce(saved());
    await run(hook, send);
    const other = vi.fn();
    expect(await run(hook, other, { qty: 2 })).toEqual({ status: 'stopped' });
    expect(other).not.toHaveBeenCalled();
    expect((await settle(() => hook.result.current.retry()))?.status).toBe('saved');
    expect(keyOf(send, 1)).toBe(keyOf(send));
  });

  it('two presses in one moment send one request', async () => {
    const hook = form();
    const send = vi.fn().mockResolvedValue(saved());
    await act(async () => {
      void hook.result.current.run({ content: 1, send });
      void hook.result.current.run({ content: 1, send });
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a refusal of the only send returns the reason, unlocks and forgets the key', async () => {
    const hook = form();
    expect(await run(hook, vi.fn().mockResolvedValue(refused()))).toEqual({ status: 'refused', error: REFUSAL, unsure: false });
    expect(hook.result.current).toMatchObject({ phase: 'idle', earlier: null });
    expect(window.sessionStorage.length).toBe(0);
  });

  it('a refused retry still reports the first send when that one saved', async () => {
    const hook = form();
    await run(hook, vi.fn().mockResolvedValueOnce(lost()).mockResolvedValueOnce(refused()));
    mockRpc.mockResolvedValue(answer('saved', 'd-1'));
    expect(await settle(() => hook.result.current.retry())).toEqual({ status: 'saved', recordId: 'd-1', data: null, firstNews: true });
  });

  it('a refused retry with no receipt says so, and different content then asks first', async () => {
    const hook = form();
    const send = vi.fn().mockResolvedValueOnce(lost()).mockResolvedValueOnce(refused()).mockResolvedValue(saved());
    await run(hook, send);
    expect(await settle(() => hook.result.current.retry())).toEqual({ status: 'refused', error: REFUSAL, unsure: true });
    expect(hook.result.current).toMatchObject({ phase: 'idle', earlier: { state: 'unsure' } });
    // However long the form then stays open.
    await flush(REMEMBER_MS + 1_000);
    expect(await run(hook, send, { qty: 2 })).toEqual({ status: 'ask_first' });
    expect(send).toHaveBeenCalledTimes(2);
    expect((await run(hook, send, { qty: 2 }, { confirmed: true }))?.status).toBe('saved');
    expect(keyOf(send, 2)).not.toBe(keyOf(send));
  });

  it('a key already used for other content is never reported as saved', async () => {
    const hook = form();
    mockRpc.mockResolvedValue(answer('saved', 'd-old'));
    const send = vi.fn().mockResolvedValue({ data: null, error: { code: 'P0001', message: 'IDEMPOTENCY_INTENT_MISMATCH' } });
    expect((await run(hook, send))?.status).toBe('refused');
    expect(mockRpc).not.toHaveBeenCalled();
    expect(await run(hook, send)).toEqual({ status: 'ask_first' });
  });

  it('two presses on Try again send one request', async () => {
    const hook = form();
    const send = vi.fn().mockResolvedValueOnce(lost()).mockResolvedValue(saved());
    await run(hook, send);
    await act(async () => {
      void hook.result.current.retry();
      void hook.result.current.retry();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('a save past the limit is unknown, never failed, even when the request never settles', async () => {
    const hook = form();
    const signals: AbortSignal[] = [];
    const send = vi.fn((_key: string, signal: AbortSignal) => { signals.push(signal); return new Promise<Reply>(() => {}); });
    let outcome: SafeSaveOutcome | undefined;
    await act(async () => {
      void hook.result.current.run({ content: 1, send }).then((value) => { outcome = value; });
      await vi.advanceTimersByTimeAsync(SAVE_LIMIT_MS - 1_000);
    });
    expect(hook.result.current.phase).toBe('saving');
    await flush();
    expect(outcome).toEqual({ status: 'unknown' });
    expect(signals[0].aborted).toBe(true);
  });

  it('stops when the check before the save says no, and skips that check for a repeat', async () => {
    const hook = form();
    const send = vi.fn().mockResolvedValue(lost());
    const before = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    expect(await run(hook, send, 1, { before })).toEqual({ status: 'stopped' });
    expect(send).not.toHaveBeenCalled();
    expect(hook.result.current.phase).toBe('idle');
    await run(hook, send, 1, { before });
    hook.unmount();
    await run(form(), send, 1, { before });
    expect(before).toHaveBeenCalledTimes(2);
    expect(keyOf(send, 1)).toBe(keyOf(send));
  });
});

describe('useSafeSave after leaving and coming back', () => {
  /** Loses a reply, then leaves the form. */
  async function leaveUnsure(props: Partial<Props> = {}) {
    const hook = form(props);
    const send = vi.fn().mockResolvedValue(lost());
    await run(hook, send);
    hook.unmount();
    mockRpc.mockClear();
    return keyOf(send);
  }

  it('says the earlier save may have gone through, never resends it, and repeats it with the same key', async () => {
    const key = await leaveUnsure();
    const hook = form();
    expect(hook.result.current.earlier).toEqual({ state: 'unsure' });
    await flush();
    expect(mockRpc.mock.calls.every(([name]) => name === 'get_request_status')).toBe(true);
    const send = vi.fn().mockResolvedValue(saved());
    await run(hook, send);
    expect(keyOf(send)).toBe(key);
  });

  it('a confirmed new record is announced, and the same content still makes no second one', async () => {
    const key = await leaveUnsure();
    mockRpc.mockResolvedValue(answer('saved', 'd-1'));
    const hook = form();
    await flush();
    expect(hook.result.current.earlier).toEqual({ state: 'saved', recordId: 'd-1' });
    const send = vi.fn().mockResolvedValue(saved());
    await run(hook, send);
    expect(keyOf(send)).toBe(key);
  });

  it.each(['saved', 'not_found'])('an existing record is saved afresh, never replayed, when its earlier save is %s', async (state) => {
    // Someone else may have changed it since: a replayed receipt would say "saved" and write nothing.
    const key = await leaveUnsure({ creates: false });
    mockRpc.mockResolvedValue(answer(state, 'd-1'));
    const hook = form({ creates: false });
    await flush();
    const send = vi.fn().mockResolvedValue(saved());
    expect((await run(hook, send))?.status).toBe('saved');
    expect(keyOf(send)).not.toBe(key);
  });

  it('a confirmed save of an existing record is dropped, so the next visit says nothing about it', async () => {
    await leaveUnsure({ creates: false });
    mockRpc.mockResolvedValue(answer('saved', 'd-1'));
    const hook = form({ creates: false });
    await flush();
    expect(hook.result.current.earlier).toEqual({ state: 'saved', recordId: 'd-1' });
    hook.unmount();
    expect(form({ creates: false }).result.current.earlier).toBeNull();
  });

  it('a refused "save anyway" still remembers the earlier save, so its content makes no second record', async () => {
    const key = await leaveUnsure();
    const hook = form();
    await flush();
    const send = vi.fn().mockResolvedValueOnce(refused()).mockResolvedValue(saved());
    expect((await run(hook, send, { qty: 2 }, { confirmed: true }))?.status).toBe('refused');
    expect(hook.result.current.earlier).toEqual({ state: 'unsure' });
    await run(hook, send);
    expect(keyOf(send, 1)).toBe(key);
  });

  it('a "save anyway" that saves still remembers the unconfirmed save before it', async () => {
    const key = await leaveUnsure();
    const hook = form();
    await flush();
    const send = vi.fn().mockResolvedValue(saved('d-2'));
    expect((await run(hook, send, { qty: 2 }, { confirmed: true }))?.status).toBe('saved');
    hook.unmount();
    const back = form();
    expect(back.result.current.earlier).toEqual({ state: 'unsure' });
    await run(back, send);
    expect(keyOf(send, 1)).toBe(key);
  });

  it('a save the server confirmed stays confirmed when its repeat or a different save is refused', async () => {
    await leaveUnsure();
    mockRpc.mockResolvedValue(answer('saved', 'd-1'));
    const hook = form();
    await flush();
    const earlier = { state: 'saved', recordId: 'd-1' };
    expect((await run(hook, vi.fn().mockResolvedValue(refused()), { qty: 2 }))?.status).toBe('refused');
    expect(hook.result.current.earlier).toEqual(earlier);
    mockRpc.mockResolvedValue(lost());
    expect((await run(hook, vi.fn().mockResolvedValue(refused())))?.status).toBe('refused');
    expect(hook.result.current.earlier).toEqual(earlier);
  });

  it('a form opened in time keeps the earlier save in mind however long it stays open', async () => {
    const key = await leaveUnsure();
    const hook = form();
    await flush(REMEMBER_MS + 1_000);
    const send = vi.fn().mockResolvedValue(saved());
    expect(await run(hook, send, { qty: 2 })).toEqual({ status: 'ask_first' });
    await run(hook, send);
    expect(keyOf(send)).toBe(key);
  });

  it('asks the server once more before it asks the person', async () => {
    await leaveUnsure();
    const hook = form();
    await flush();
    expect(hook.result.current.earlier).toEqual({ state: 'unsure' });
    mockRpc.mockResolvedValue(answer('saved', 'd-1'));
    expect(await run(hook, vi.fn(), { qty: 2 })).toEqual({ status: 'ask_first' });
    expect(hook.result.current).toMatchObject({ phase: 'idle', earlier: { state: 'saved', recordId: 'd-1' } });
  });

  it.each([
    ['saved', saved, { status: 'saved_after_leaving', recordId: 'd-1', data: saved().data, firstNews: true }, true],
    ['refused', refused, { status: 'refused_after_leaving', error: REFUSAL, unsure: false }, false],
    ['lost', lost, { status: 'stopped' }, true],
  ])('a reply that lands after leaving (%s) is handed over, and coming back tells the truth', async (_label, reply, expected, remembered) => {
    const hook = form();
    let finish: (value: Reply) => void = () => {};
    let outcome: SafeSaveOutcome | undefined;
    await act(async () => {
      void hook.result.current.run({ content: 1, send: () => new Promise<Reply>((r) => { finish = r; }) }).then((v) => { outcome = v; });
      await vi.advanceTimersByTimeAsync(10);
    });
    hook.unmount();
    await act(async () => { finish(reply()); await vi.advanceTimersByTimeAsync(10); });
    expect(outcome).toEqual(expected);
    expect(form().result.current.earlier).toEqual(remembered ? { state: 'unsure' } : null);
  });

  it('a first try refused late does not make a second try of the same content forgotten', async () => {
    const hook = form();
    let refuse: (value: Reply) => void = () => {};
    await act(async () => {
      void hook.result.current.run({ content: 1, send: () => new Promise<Reply>((r) => { refuse = r; }) });
      await vi.advanceTimersByTimeAsync(10);
    });
    hook.unmount();
    const back = form();
    await act(async () => {
      void back.result.current.run({ content: 1, send: () => new Promise<Reply>(() => {}) });
      await vi.advanceTimersByTimeAsync(10);
    });
    await act(async () => { refuse(refused()); await vi.advanceTimersByTimeAsync(10); });
    back.unmount();
    expect(form().result.current.earlier).toEqual({ state: 'unsure' });
  });

  it('a late refusal is not reported once the same save went through on a second visit', async () => {
    const hook = form();
    const first = await hold(hook);
    hook.unmount();
    const back = form();
    const second = await hold(back);
    expect(second.key).toBe(first.key);
    await second.reply(saved());
    expect(second.outcome?.status).toBe('saved');
    back.unmount();
    await first.reply(refused());
    expect(first.outcome).toEqual({ status: 'stopped' });
    expect(form().result.current.earlier).toBeNull();
  });

  it('one save answered on two visits is news once', async () => {
    const hook = form();
    const first = await hold(hook);
    hook.unmount();
    await first.reply(saved());
    expect(first.outcome).toMatchObject({ status: 'saved_after_leaving', firstNews: true });
    expect(await run(form(), vi.fn().mockResolvedValue(saved()), 1)).toMatchObject({ status: 'saved', firstNews: false });
  });

  it('a second try refused after leaving is still reported, without claiming nothing was saved', async () => {
    await leaveUnsure();
    const back = form();
    const second = await hold(back, { qty: 1 });
    back.unmount();
    await second.reply(refused());
    expect(second.outcome).toEqual({ status: 'refused_after_leaving', error: REFUSAL, unsure: true });
    expect(refusalText(second.outcome as Parameters<typeof refusalText>[0], 'delivery')).toMatch(/^We couldn't confirm your delivery\. The last try was refused: /);
    expect(form().result.current.earlier).toEqual({ state: 'unsure' });
  });

  it('a save reported after leaving is not news again after a reload', async () => {
    const hook = form();
    const first = await hold(hook);
    hook.unmount();
    await first.reply(saved());
    expect(first.outcome).toMatchObject({ status: 'saved_after_leaving', firstNews: true });
    vi.resetModules();
    const reloaded = await import('./useSafeSave');
    const back = renderHook(() => reloaded.useSafeSave('create_delivery_with_items', USER, 'order-1', { idField: 'delivery_id', creates: true }));
    const send = vi.fn().mockResolvedValue(saved());
    const outcome = await settle(() => back.result.current.run({ content: 1, send }));
    expect(keyOf(send)).toBe(first.key);
    expect(outcome).toMatchObject({ status: 'saved', firstNews: false });
  });

  it.each([['saved', saved], ['refused', refused]])('a reply (%s) that lands after someone else signed in tells them nothing', async (_label, reply) => {
    const hook = form();
    const first = await hold(hook);
    hook.unmount();
    auth.user = OTHER_USER;
    await first.reply(reply());
    expect(first.outcome).toEqual({ status: 'stopped' });
  });

  it('works when React mounts every effect twice', async () => {
    const hook = renderHook(() => useSafeSave('create_delivery_with_items', USER, 'order-1', { idField: 'delivery_id', creates: true }), { wrapper: StrictMode });
    const send = vi.fn().mockResolvedValue(saved());
    let outcome: SafeSaveOutcome | undefined;
    await act(async () => {
      void hook.result.current.run({ content: 1, send }).then((v) => { outcome = v; });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(outcome?.status).toBe('saved');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('another person, another record, or ten minutes later: no notice and a new key', async () => {
    const key = await leaveUnsure();
    for (const props of [{ user: OTHER_USER }, { record: 'order-2' }]) {
      const hook = form(props);
      expect(hook.result.current.earlier).toBeNull();
      hook.unmount();
    }
    await flush(REMEMBER_MS);
    const hook = form();
    expect(hook.result.current.earlier).toBeNull();
    const send = vi.fn().mockResolvedValue(saved());
    await run(hook, send);
    expect(keyOf(send)).not.toBe(key);
  });

  it('a reply that lands after opening another record changes nothing there', async () => {
    const hook = form();
    let finish: (value: Reply) => void = () => {};
    let outcome: SafeSaveOutcome | undefined;
    await act(async () => {
      void hook.result.current.run({ content: 1, send: () => new Promise<Reply>((r) => { finish = r; }) }).then((v) => { outcome = v; });
      await vi.advanceTimersByTimeAsync(10);
    });
    hook.rerender({ user: USER, record: 'order-2', creates: true });
    expect(hook.result.current.phase).toBe('idle');
    await act(async () => { finish(saved()); await vi.advanceTimersByTimeAsync(10); });
    expect(outcome?.status).toBe('saved_after_leaving');
    expect(hook.result.current).toMatchObject({ phase: 'idle', earlier: null });
    // It saved, so going back still says so.
    hook.rerender({ user: USER, record: 'order-1', creates: true });
    expect(hook.result.current.earlier).toEqual({ state: 'unsure' });
  });

  it('signing in as someone else while the save is being prepared sends nothing', async () => {
    const hook = form();
    const send = vi.fn();
    await act(async () => {
      void hook.result.current.run({ content: 1, send, before: () => new Promise((r) => { setTimeout(() => r(true), 500); }) });
      await vi.advanceTimersByTimeAsync(100);
    });
    hook.rerender({ user: OTHER_USER, record: 'order-1', creates: true });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(hook.result.current.phase).toBe('idle');
  });

  it('stores only the key, a digest and the time', async () => {
    await leaveUnsure();
    expect(Object.keys(JSON.parse(window.sessionStorage.getItem(window.sessionStorage.key(0)!)!)).sort()).toEqual(['at', 'digest', 'key']);
  });

  it('works in memory when the browser refuses storage', async () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('blocked'); });
    }
    const hook = form();
    const send = vi.fn().mockResolvedValueOnce(lost()).mockResolvedValue(saved());
    await run(hook, send);
    hook.rerender({ user: USER, record: null, creates: true });
    hook.rerender({ user: USER, record: 'order-1', creates: true });
    expect(hook.result.current.earlier).toEqual({ state: 'unsure' });
    await run(hook, send);
    expect(keyOf(send, 1)).toBe(keyOf(send));
  });

  it('a newer save wins over the older copy the browser would not replace', async () => {
    await leaveUnsure();
    await flush(1_000);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    const hook = form();
    await flush();
    const newer = vi.fn().mockResolvedValue(lost());
    await run(hook, newer, { qty: 2 }, { confirmed: true });
    hook.unmount();
    const send = vi.fn().mockResolvedValue(saved());
    await run(form(), send, { qty: 2 });
    expect(keyOf(send)).toBe(keyOf(newer));
  });
});
