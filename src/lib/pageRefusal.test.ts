import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./db', () => ({ supabase: { rpc }, assertRpcResult: <T,>(data: T) => data }));

import { attachmentRefusal, pageRefusal } from './pageRefusal';

const SAYS = 'You do not have access to this page. Ask an administrator if you need access';
const RLS = { message: 'new row violates row-level security policy' };

beforeEach(() => rpc.mockReset());

describe('pageRefusal', () => {
  it.each([
    [{ code: '42501', message: 'PAGE_ACCESS_DENIED: jobs' }],
    [{ code: '42501', message: 'PAGE_ACCESS_DENIED: jobs, field-invoices' }],
    [new Error('PAGE_ACCESS_DENIED: jobs')],
  ])('explains a page refusal', (error) => expect(pageRefusal(error)).toBe(SAYS));

  it.each([[null], [undefined], ['PAGE_ACCESS_DENIED: jobs'], [new Error('connection lost')], [RLS], [{ code: '42501' }]])(
    'leaves %s to the screen', (error) => expect(pageRefusal(error)).toBeNull());
});

describe('attachmentRefusal', () => {
  it('does not ask when the error already names the page, or is something else', async () => {
    expect(await attachmentRefusal({ message: 'PAGE_ACCESS_DENIED: jobs' })).toBe(SAYS);
    expect(await attachmentRefusal(new Error('The file is too large'))).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['the page is off', { data: false, error: null }, SAYS],
    ['the page is on, so another rule refused it', { data: true, error: null }, null],
    ['there is no answer', { data: null, error: { message: 'not found' } }, null],
  ])('file storage refused it and %s', async (_when, answer, says) => {
    rpc.mockResolvedValue(answer);
    expect(await attachmentRefusal(RLS)).toBe(says);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('my_page_is_on', { p_pages: ['jobs'] });
  });

  it('never throws when the question itself fails: the screen keeps its own message', async () => {
    rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(attachmentRefusal(RLS)).resolves.toBeNull();
    rpc.mockImplementationOnce(() => { throw new Error('no client'); });
    await expect(attachmentRefusal(RLS)).resolves.toBeNull();
  });

  it('gives up on a stalled connection after five seconds', async () => {
    vi.useFakeTimers();
    try {
      rpc.mockReturnValueOnce(new Promise(() => {}));
      const settled = vi.fn();
      const refusal = attachmentRefusal(RLS).then(settled);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await refusal;
      expect(settled).toHaveBeenCalledExactlyOnceWith(null);
      // An answer in time leaves no timer behind.
      rpc.mockResolvedValueOnce({ data: false, error: null });
      expect(await attachmentRefusal(RLS)).toBe(SAYS);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
