// The order of the notice after spraying: look, ask, refuse or look again, send. Invented data only.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const template = vi.hoisted(() => ({ subject: 'S', body: 'B' }));
const m = vi.hoisted(() => ({ toast: vi.fn(), send: vi.fn(), farms: vi.fn(), template: vi.fn(), mark: vi.fn() }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'rep-1' } }) }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/jobPostNotice', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendJobPostNotice: m.send, markSent: m.mark,
  readNoticeFarms: m.farms, readNoticeTemplate: m.template }));

import { NoticeUnread } from '../lib/jobPostNotice';
import { useJobPostNotice } from './useJobPostNotice';

const read = vi.fn();
const readGround = vi.fn();
const log = { rows: [], loading: false, loaded: true, failed: false, read };
const farm = (n: string, day = '2026-12-28') => ({ customerId: `c-${n}`, name: `Farm ${n}`, day, account: null, dayOnRecord: true, hasEmail: true, fieldIds: null });
const outcome = (over: { sent?: number; already?: number; unmarked?: unknown[]; [more: string]: unknown } = {}) => ({ reached: new Set((over.sent ?? 1) + (over.already ?? 0) + (over.unmarked?.length ?? 0) > 0 ? ['c-A'] : []), sent: 1, already: 0, unmarked: [], failed: [], unconfirmed: [], untried: [], stopped: null, withEmail: 1, noEmail: 0, pageOff: null, ...over });
let refuse: string | null;
let lastCheck: (() => Promise<(() => void) | null>) | undefined;
const start = () => renderHook(({ place }) => useJobPostNotice({ jobId: 'job-1', place, log, readGround, refusal: () => refuse, lastCheck }), { initialProps: { place: 'a' } });

beforeEach(() => {
  vi.clearAllMocks();
  refuse = null;
  lastCheck = undefined;
  read.mockResolvedValue([]);
  readGround.mockResolvedValue({ stamp: 's', jobNumber: 'J-1' });
  m.farms.mockResolvedValue([farm('A')]);
  m.template.mockImplementation(async () => ({ ...template }));
  m.send.mockResolvedValue(outcome());
  m.mark.mockResolvedValue(undefined);
});

describe('useJobPostNotice', () => {
  it('a page that may not send now says why at Send, and nothing goes out', async () => {
    const { result } = start();
    await act(() => result.current.press());
    expect(result.current.asking).not.toBeNull();
    refuse = 'Save the job first.';
    await act(() => result.current.confirm());
    expect(m.toast).toHaveBeenCalledWith('error', 'Save the job first.');
    expect(m.send).not.toHaveBeenCalled();
    refuse = null;
    await act(() => result.current.press());
    await act(() => result.current.confirm());
    expect(m.send).toHaveBeenCalledTimes(1);
  });

  it('a page that closed is no longer told that its record changed', async () => {
    const { result, unmount } = start();
    const gone = vi.fn();
    let answer!: (ground: unknown) => void;
    readGround.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    let done!: Promise<void>;
    act(() => { done = result.current.press(); });
    unmount();
    await act(async () => { answer(gone); await done; });
    expect(gone).not.toHaveBeenCalled();
    expect(m.toast).not.toHaveBeenCalled();
  });

  it('a check that never answers gives the page back', async () => {
    vi.useFakeTimers();
    try {
      readGround.mockReturnValueOnce(new Promise(() => {}));
      const { result } = start();
      act(() => { void result.current.press(); });
      expect(result.current).toMatchObject({ windowOpen: true, working: 'Checking previous notices…' });
      await act(() => vi.advanceTimersByTimeAsync(21_000));
      expect(result.current).toMatchObject({ windowOpen: false, working: null });
      expect(m.toast).toHaveBeenCalledWith('error', "We couldn't check previous notices. Try again before sending.");
    } finally { vi.useRealTimers(); }
  });

  it('after a failed marking the next press is told to mark only, with the text that was emailed', async () => {
    const left = [{ notificationId: 'n-A', customerId: 'c-A', farm: 'Farm A', text: { subject: 'S', body: 'B' } }];
    m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: left }));
    const { result } = start();
    await act(() => result.current.press());
    await act(() => result.current.confirm());
    expect(result.current.open).toMatchObject({ onlyMark: true });
    m.farms.mockRejectedValue(new Error('a correction is open')); // who would be told now does not matter: the email is out
    read.mockResolvedValue(null); // nor do the log and the wording
    m.template.mockRejectedValue(new Error('down'));
    readGround.mockRejectedValue(new Error('down'));
    lastCheck = () => Promise.reject(new Error('down'));
    await act(() => result.current.press());
    await act(() => result.current.confirm());
    expect(m.send.mock.calls[0][0]).toMatchObject({ unmarked: [], onlyMark: false });
    expect(m.send.mock.calls[1][0]).toMatchObject({ unmarked: left, onlyMark: true, key: m.send.mock.calls[0][0].key });
    expect(result.current.open).toBeNull();
  });

  it('two presses in the same moment look once and send once', async () => {
    const { result } = start();
    await act(async () => { await Promise.all([result.current.press(), result.current.press()]); });
    expect(readGround).toHaveBeenCalledTimes(1);
    await act(async () => { await Promise.all([result.current.confirm(), result.current.confirm()]); });
    expect(m.send).toHaveBeenCalledTimes(1);
  });

  it('leaving while Send is still checking sends nothing, and says so', async () => {
    const { result, rerender } = start();
    await act(() => result.current.press());
    let answer!: (ground: unknown) => void;
    readGround.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    let done!: Promise<void>;
    act(() => { done = result.current.confirm(); });
    rerender({ place: 'b' });
    await act(async () => { answer({ stamp: 's', jobNumber: 'J-1' }); await done; });
    expect(m.send).not.toHaveBeenCalled();
    expect(m.toast).toHaveBeenCalledWith('error', 'Job J-1: the notice was not sent, because you left the page while it was being checked.');
  });

  it('leaving during the last check sends nothing, also when that check is fine', async () => {
    let answer!: (gone: null) => void;
    lastCheck = () => new Promise((resolve) => { answer = resolve; });
    const { result, rerender } = start();
    await act(() => result.current.press());
    let done!: Promise<void>;
    await act(async () => { done = result.current.confirm(); await Promise.resolve(); });
    await vi.waitFor(() => expect(answer).toBeDefined());
    rerender({ place: 'b' });
    await act(async () => { answer(null); await done; });
    expect(m.send).not.toHaveBeenCalled();
    expect(m.toast).toHaveBeenCalledWith('error', 'Job J-1: the notice was not sent, because you left the page while it was being checked.');
  });

  it('after leaving, the result does not speak of "this page"', async () => {
    let answer!: (o: unknown) => void;
    m.send.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { result, rerender } = start();
    await act(() => result.current.press());
    let done!: Promise<void>;
    act(() => { done = result.current.confirm(); });
    await vi.waitFor(() => expect(m.send).toHaveBeenCalled());
    expect(result.current).toMatchObject({ windowOpen: true, busy: true });
    rerender({ place: 'b' });
    // Another invoice of the same job: its button waits, and no window of the first one covers it.
    expect(result.current).toMatchObject({ windowOpen: false, working: null, busy: true });
    await act(async () => { answer(outcome({ failed: ['Farm B'] })); await done; });
    expect(result.current.busy).toBe(false);
    expect(m.toast).toHaveBeenCalledWith('error', 'Job J-1: 1 sent. The email service would not send to Farm B. Call them. Open the job or its invoice and check the notice list before sending again.');
  });

  it('nobody to tell: a message and no window', async () => {
    m.farms.mockResolvedValue([]);
    const { result } = start();
    await act(() => result.current.press());
    expect(result.current.windowOpen).toBe(false);
    expect(m.toast).toHaveBeenCalledWith('error', 'No customer on this job had acres sprayed on its spray record. Nothing was sent.');
  });

  const sendOnce = async (result: { current: ReturnType<typeof useJobPostNotice> }) => {
    await act(() => result.current.press());
    await act(() => result.current.confirm());
  };
  it('a list that changed during the send comes back in the window, with a new key when farms or days changed', async () => {
    m.send.mockImplementationOnce(async () => { m.farms.mockResolvedValue([farm('A', '2026-12-29')]); return outcome({ untried: ['Farm B'], stopped: 'changed' }); });
    const { result } = start();
    await sendOnce(result);
    expect(result.current.asking).toMatchObject({ farms: [farm('A', '2026-12-29')], open: null, changed: 'The list changed while the notice was being sent, so the rest was not tried. Check the new list. ' });
    await act(() => result.current.confirm());
    expect(m.send.mock.calls[1][0].key).not.toBe(m.send.mock.calls[0][0].key);
  });
  it('the same farms after a stop by somebody else\'s notice: the same try is finished', async () => {
    m.send.mockResolvedValueOnce(outcome({ sent: 0, untried: ['Farm A'], stopped: 'changed' }));
    const { result } = start();
    await sendOnce(result);
    expect(result.current.asking).toMatchObject({ changed: 'Nothing was sent yet: something changed while this window was open. ' });
    await act(() => result.current.confirm());
    expect(m.send.mock.calls[1][0].key).toBe(m.send.mock.calls[0][0].key);
  });
  it('a try whose saved list is not the confirmed one is dropped, so it cannot stand in the way for ever', async () => {
    m.send.mockResolvedValueOnce(outcome({ sent: 0, untried: ['Farm A'], stopped: 'recorded' }));
    const { result } = start();
    await sendOnce(result);
    expect(result.current.asking).toMatchObject({ open: null });
    await act(() => result.current.confirm());
    expect(m.send.mock.calls[1][0].key).not.toBe(m.send.mock.calls[0][0].key);
  });
  const owedA = [{ notificationId: 'n-A', customerId: 'c-A', farm: 'Farm A', text: { subject: 'S', body: 'B' } }];
  it('an email taken along is judged again when the farm is renamed before Send', async () => {
    m.farms.mockResolvedValue([farm('A'), farm('B')]);
    const said = { subject: 'S', body: 'Hi Farm A' };
    template.body = 'Hi {{customer}}';
    try {
      m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: [{ ...owedA[0], text: said }], failed: ['Farm B'] }));
      const { result } = start();
      await sendOnce(result);
      m.farms.mockResolvedValue([farm('A'), farm('B', '2026-12-29')]);
      await act(() => result.current.press());
      expect(result.current.asking?.open?.unmarked).toMatchObject([{ outdated: false }]);
      m.farms.mockResolvedValue([{ ...farm('A'), name: 'Farm Z' }, farm('B', '2026-12-29')]);
      await act(() => result.current.confirm()); // asks again with the new name
      expect(result.current.asking?.open?.unmarked).toMatchObject([{ outdated: true }]);
      await act(() => result.current.confirm());
      expect(inputs(1)).toMatchObject({ unmarked: [{ outdated: true }] });
    } finally { template.body = 'B'; }
  });
  it('the list cannot be read: an email that is out is marked all the same, and the next press finishes the same try', async () => {
    m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: owedA, failed: ['Farm B'] }));
    const { result } = start();
    await sendOnce(result);
    m.farms.mockRejectedValueOnce(new NoticeUnread('Nothing was sent. This spray record is being corrected.'));
    m.mark.mockRejectedValueOnce(new Error('down'));
    await act(() => result.current.press());
    expect(m.toast).toHaveBeenLastCalledWith('error', 'The email that went out is still not recorded: Farm A. Try again.');
    m.farms.mockRejectedValueOnce(new NoticeUnread('Nothing was sent. This spray record is being corrected.'));
    await act(() => result.current.press());
    expect(m.mark).toHaveBeenLastCalledWith('n-A', owedA[0].text, 'rep-1');
    expect(m.toast).toHaveBeenLastCalledWith('success', 'The email that went out is recorded: Farm A.');
    expect(result.current.owes).toBe(false);
    await sendOnce(result);
    expect(inputs(1)).toMatchObject({ key: inputs(0).key, unmarked: owedA, onlyMark: false });
  });
  it('the same try is finished whatever its farm is called now: that email is only marked', async () => {
    m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: [{ ...owedA[0], text: null }], failed: ['Farm B'] }));
    const { result } = start();
    await sendOnce(result);
    m.farms.mockResolvedValue([{ ...farm('A'), name: 'Farm Z' }]);
    await sendOnce(result);
    expect(inputs(1).key).toBe(inputs(0).key);
    expect(inputs(1).unmarked[0].outdated).toBeUndefined();
  });
  it('the list was empty for a while: an unfinished try with nothing to mark is let go', async () => {
    m.send.mockResolvedValueOnce(outcome({ failed: ['Farm B'] }));
    const { result } = start();
    await sendOnce(result);
    m.farms.mockResolvedValueOnce([]);
    await act(() => result.current.press());
    expect(m.toast).toHaveBeenLastCalledWith('error', 'No customer on this job had acres sprayed on its spray record. Nothing was sent.');
    expect(result.current.open).toBeNull();
    await sendOnce(result);
    expect(inputs(1).key).not.toBe(inputs(0).key);
  });
  it('the only farm lost its email while the list was saved: the new list opens, and nothing says nobody was sprayed', async () => {
    m.send.mockImplementationOnce(async () => { m.farms.mockResolvedValue([{ ...farm('A'), hasEmail: false }]); return outcome({ sent: 0, stopped: 'recorded', withEmail: 0, noEmail: 1 }); });
    const { result } = start();
    await sendOnce(result);
    expect(result.current.asking).toMatchObject({ open: null, farms: [{ hasEmail: false }], changed: 'Nothing was sent yet: the farms or their spray days changed. Check the new list. ' });
    expect(m.toast.mock.calls.map(([, text]) => text)).toEqual(['No email sent — 1 billed customer(s) have no email on file. Add an email and try again.']);
  });
  it('another saved list opens the new one, also when only a marking is left', async () => {
    m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: owedA, stopped: 'recorded' }));
    const { result } = start();
    await sendOnce(result);
    expect(result.current.asking).toMatchObject({ farms: [farm('A')], open: { onlyMark: false, unmarked: [{ notificationId: 'n-A', outdated: false }] } });
  });
  const inputs = (n: number) => m.send.mock.calls[n][0];
  it('the list changed while an email was still to be marked: the new try takes it along', async () => {
    m.farms.mockResolvedValue([farm('A'), farm('B')]);
    m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: owedA, failed: ['Farm B'] })).mockResolvedValueOnce(outcome({ sent: 0, already: 1, failed: ['Farm B'] }));
    const { result } = start();
    await sendOnce(result);
    m.farms.mockResolvedValue([farm('A'), farm('B', '2026-12-29')]);
    await act(() => result.current.press());
    await act(() => result.current.close()); // the press alone does not lose it
    await sendOnce(result);
    expect(inputs(1)).toMatchObject({ unmarked: owedA, onlyMark: false });
    expect(inputs(1).key).not.toBe(inputs(0).key);
    await sendOnce(result);
    expect(inputs(2)).toMatchObject({ unmarked: [], key: inputs(1).key });
  });
  it('an email still to be marked is also kept when the server saved another list, and when it refuses the new try', async () => {
    m.send.mockResolvedValueOnce(outcome({ sent: 0, unmarked: owedA, untried: ['Farm B'], stopped: 'recorded' }))
      .mockRejectedValueOnce(Object.assign(new Error('NO_RECIPIENTS: Nobody.'), { code: 'P0001' }));
    const { result } = start();
    await sendOnce(result);
    expect(result.current.asking?.open).toMatchObject({ unmarked: owedA, onlyMark: false });
    await act(() => result.current.confirm());
    expect(inputs(1).key).not.toBe(inputs(0).key);
    m.farms.mockResolvedValue([]); // nobody is on the list any more: the next press only marks
    await sendOnce(result);
    expect(inputs(2)).toMatchObject({ unmarked: owedA, onlyMark: true });
  });

  it.each<[string, () => void]>([
    ['a correction is open', () => m.farms.mockRejectedValue(new NoticeUnread("Nothing was sent. This job's spray record is being corrected."))],
    ['nobody is on the list any more', () => m.farms.mockResolvedValue([])],
    ['the record changed', () => readGround.mockResolvedValue((quiet?: boolean) => { if (!quiet) m.toast('error', 'Nothing was sent. It changed.'); })],
    ['the job cannot be read', () => readGround.mockRejectedValue(new Error('down'))],
  ])('stopped after an email went out, and %s: no "Nothing was sent", and the log is read again', async (_what, change) => {
    const { result } = start();
    for (const sent of [1, 0]) {
      vi.clearAllMocks();
      readGround.mockResolvedValue({ stamp: 's', jobNumber: 'J-1' });
      m.farms.mockResolvedValue([farm('A'), farm('B')]);
      m.send.mockImplementationOnce(async () => { change(); read.mockClear(); return outcome({ sent, untried: ['Farm B'], stopped: 'changed' }); });
      await sendOnce(result);
      expect(m.toast.mock.calls.map(([, text]) => text)[0]).toBe(`${sent} sent. Not tried: Farm B, because the list changed.`);
      expect(m.toast).toHaveBeenCalledTimes(sent ? 1 : 2); // when nothing went out, the reason is said too
      expect(result.current.windowOpen).toBe(false);
      expect(read).toHaveBeenCalled();
    }
  });
  it('an open try is finished for 20 hours, and only for the same list', async () => {
    m.send.mockResolvedValue(outcome({ failed: ['Farm B'] }));
    const { result } = start();
    await sendOnce(result);
    const clock = vi.spyOn(Date, 'now');
    try {
      const at = result.current.open as unknown as { since: number };
      clock.mockReturnValue(at.since + 19.9 * 3600_000);
      await sendOnce(result);
      expect(m.send.mock.calls[1][0].key).toBe(m.send.mock.calls[0][0].key);
      clock.mockReturnValue(at.since + 20 * 3600_000);
      await sendOnce(result);
      expect(m.send.mock.calls[2][0].key).not.toBe(m.send.mock.calls[0][0].key);
      m.farms.mockResolvedValue([farm('A'), farm('B')]);
      await sendOnce(result);
      expect(m.send.mock.calls[3][0].key).not.toBe(m.send.mock.calls[2][0].key);
    } finally { clock.mockRestore(); }
  });
});
