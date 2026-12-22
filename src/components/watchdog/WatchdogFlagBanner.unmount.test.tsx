/**
 * Regression test for the CI flake on PR #592 head 0eb710369, where the
 * "Lint, Type Check, Test, Build" job exited non-zero while all 359 files and
 * 5,123 tests PASSED. The exact failure, from that job's log:
 *
 *   ReferenceError: window is not defined
 *    ❯ getCurrentEventPriority node_modules/react-dom/cjs/react-dom.development.js:10993:22
 *    ❯ requestUpdateLane        react-dom.development.js:25495:19
 *    ❯ dispatchSetState         react-dom.development.js:16648:14
 *    ❯ src/components/watchdog/WatchdogFlagBanner.tsx:108:36   <- setLoading(false)
 *    ❯ src/components/watchdog/WatchdogFlagBanner.tsx:141:5    <- await fetchFlags(seq)
 *   This error originated in "src/components/JobDetailRoute.test.tsx"
 *
 * WHY IT HAPPENS: the finally-block asked only `seq === loadSeq.current`, i.e. "has a
 * NEWER load started?". Unmounting with nothing newer behind it leaves that true, so the
 * component calls setLoading on a torn-down tree. React 18's dispatchSetState reaches
 * requestUpdateLane -> getCurrentEventPriority BEFORE it discovers the fiber is gone, and
 * that function reads a bare `window`. Once Vitest has torn the jsdom environment down,
 * that bare reference throws — which is why the symptom is an unhandled rejection with
 * every test green, and why it only shows up under a full-suite run.
 *
 * WHAT THIS TEST DOES: reproduces that frame chain deterministically instead of waiting
 * for the race. It holds the RPC pending, unmounts, removes the global `window` binding
 * the way teardown does, and only then resolves. Against the unguarded component this
 * fails with the identical ReferenceError from dispatchSetState; against the guarded one
 * the setState never runs, so there is nothing to throw.
 */
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '../ui/Toast';

const rpc = vi.fn();

vi.mock('../../lib/db', () => ({
  supabaseUntyped: { rpc: (...a: unknown[]) => rpc(...a) },
  assertRpcResult: (data: unknown) => data,
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'p1', role: 'admin' } }),
}));
vi.mock('../../lib/sentry', () => ({
  Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() },
}));
const logActivity = vi.fn();
vi.mock('../../lib/activityLogger', () => ({ logActivity: (...a: unknown[]) => logActivity(...a) }));
vi.mock('../../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'k', resetKey: vi.fn() }),
}));

import WatchdogFlagBanner from './WatchdogFlagBanner';

it.each([{ jobId: 'job-1' }, { invoiceId: 'invoice-1' }])('shows a failed dismissal and permits retry for %j', async (scope) => {
  const dismiss = vi.fn()
    .mockResolvedValueOnce({ data: null, error: new Error('Offline') })
    .mockResolvedValueOnce({ data: { success: true }, error: null });
  const read = vi.fn()
    .mockResolvedValueOnce({ data: [{ id: 'flag-1', flag_type: 'acre_divergence', message: 'Check acres' }], error: null })
    .mockResolvedValueOnce({ data: [], error: null });
  rpc.mockImplementation((name: string) => name === 'dismiss_watchdog_flag' ? dismiss() : read());
  render(<ToastProvider><WatchdogFlagBanner {...scope} /></ToastProvider>);

  fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  const retry = screen.getByRole('button', { name: 'Looks fine' });
  fireEvent.click(retry);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the flag was dismissed. Try again.');
  expect(screen.getByText('Check acres')).toBeInTheDocument();
  expect(retry).toBeEnabled();
  expect(read).toHaveBeenCalledTimes(1);

  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByText('Check acres')).not.toBeInTheDocument());
  expect(dismiss).toHaveBeenCalledTimes(2);
});

it('keeps a flag available for retry after a failed dismissal outside ToastProvider', async () => {
  const dismiss = vi.fn().mockResolvedValue({ data: null, error: new Error('Offline') });
  rpc.mockImplementation((name: string) => name === 'dismiss_watchdog_flag'
    ? dismiss()
    : Promise.resolve({ data: [{ id: 'flag-1', flag_type: 'acre_divergence', message: 'Check acres' }], error: null }));
  render(<WatchdogFlagBanner jobId="job-1" />);

  fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  const retry = screen.getByRole('button', { name: 'Looks fine' });
  fireEvent.click(retry);

  await waitFor(() => expect(retry).toBeEnabled());
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Check acres')).toBeInTheDocument();
});

describe('WatchdogFlagBanner — a dismissal that does not go to plan (#2717)', () => {
  const flagRow = (id: string, message: string) => ({ id, flag_type: 'acre_divergence', message });
  const reply = (data: unknown) => Promise.resolve({ data, error: null });
  const refusal = (message: string, details?: string) =>
    Promise.resolve({ data: null, error: { code: details ? '22023' : 'P0001', message, details } });
  const ui = (jobId: string) => <ToastProvider><WatchdogFlagBanner jobId={jobId} /></ToastProvider>;
  const openChoices = async () => fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  type Rpc = (args: { p_job_id: string }) => Promise<unknown>;
  let reads: ReturnType<typeof vi.fn<Rpc>>;
  let dismiss: ReturnType<typeof vi.fn<Rpc>>;
  beforeEach(() => {
    rpc.mockReset();
    logActivity.mockClear();
    reads = vi.fn<Rpc>(() => reply([flagRow('flag-1', 'Check acres')]));
    dismiss = vi.fn<Rpc>(() => reply({}));
    rpc.mockImplementation((name: string, args: { p_job_id: string }) => name === 'dismiss_watchdog_flag' ? dismiss(args) : reads(args));
  });

  it('keeps the message on the flag and focus on the pressed button after a lost reply', async () => {
    dismiss.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    render(ui('job-1'));
    await openChoices();
    const button = screen.getByRole('button', { name: 'Looks fine' });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button); // a second press while the first is still out sends nothing
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the flag was dismissed. Try again.');
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'false');
    expect(screen.getByText('Check acres')).toBeInTheDocument();
    expect(logActivity).not.toHaveBeenCalled();
  });

  it('says the flag was not dismissed when the server refused it', async () => {
    dismiss.mockImplementationOnce(() => refusal('WATCHDOG_ACCESS_DENIED: admin or sales_rep role required'));
    render(ui('job-1'));
    await openChoices();
    press('Looks fine');
    expect(await screen.findByRole('alert')).toHaveTextContent('The flag was not dismissed. Try again.');
  });

  it('keeps saying it could not confirm when a later try is refused after a lost reply', async () => {
    dismiss
      .mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')))
      .mockImplementationOnce(() => refusal('JWT expired'))
      .mockImplementationOnce(() => refusal('canceling statement due to statement timeout'));
    render(ui('job-1'));
    await openChoices();
    for (let tries = 1; tries <= 3; tries += 1) {
      press('Looks fine');
      await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(tries));
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the flag was dismissed. Try again.');
    }
    press('Looks fine');
    await waitFor(() => expect(screen.queryByText('Check acres')).not.toBeInTheDocument());
  });

  it.each(['saved', 'lost'])('closes the choices during a hung save, sends no second one, and is honest when it is %s', async (outcome) => {
    let settle!: () => void;
    dismiss.mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = () => outcome === 'saved' ? resolve({ data: {}, error: null }) : reject(new TypeError('Failed to fetch'));
    }));
    render(ui('job-1'));
    await openChoices();
    press('Looks fine');
    press('Cancel');
    expect(screen.queryByRole('button', { name: 'Looks fine' })).not.toBeInTheDocument();
    expect(screen.getByText('Your choice is still being saved…')).toBeInTheDocument();
    await openChoices();
    press('Needs fix');
    expect(dismiss).toHaveBeenCalledTimes(1);
    press('Cancel');
    await act(async () => { settle(); });
    if (outcome === 'saved') {
      expect(await screen.findByText('The flag you closed was dismissed. Closing the choices did not undo it.')).toBeInTheDocument();
      expect(screen.queryByText('Check acres')).not.toBeInTheDocument();
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the flag was dismissed. Try again.');
      expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    }
  });

  it('settles on the first choice when the other one is pressed after a lost reply', async () => {
    dismiss
      .mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')))
      .mockImplementationOnce(() => refusal('IDEMPOTENCY_INTENT_MISMATCH',
        JSON.stringify({ operation: 'dismiss_watchdog_flag', result: { flag_id: 'flag-1', resolution: 'looks_fine' } })));
    render(ui('job-1'));
    await openChoices();
    press('Looks fine');
    await screen.findByRole('alert');
    press('Needs fix');
    expect(await screen.findByText('Your first choice, "Looks fine", was already saved for this flag.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Check acres')).not.toBeInTheDocument());
    expect(logActivity).toHaveBeenCalledTimes(1);
    expect(logActivity.mock.calls[0][0].description).toContain('"looks_fine"');
  });

  it('never guesses the saved choice when the server details cannot be read', async () => {
    dismiss
      .mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')))
      .mockImplementationOnce(() => refusal('IDEMPOTENCY_INTENT_MISMATCH', 'not json'));
    render(ui('job-1'));
    await openChoices();
    press('Looks fine');
    await screen.findByRole('alert');
    press('Needs fix');
    expect(await screen.findByText(/^An earlier choice was already saved for this flag\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Check acres')).not.toBeInTheDocument());
    expect(logActivity.mock.calls.map(([entry]) => entry.description))
      .toEqual(['Watchdog flag dismissed (choice not confirmed): Check acres']);
  });

  it('shows the replacement when a recheck re-created the flag', async () => {
    reads.mockImplementationOnce(() => reply([flagRow('flag-1', 'Check acres')]))
      .mockImplementationOnce(() => reply([flagRow('flag-2', 'Check acres again')]));
    dismiss.mockImplementationOnce(() => refusal('WATCHDOG_FLAG_NOT_FOUND: flag flag-1 does not exist'));
    render(ui('job-1'));
    await openChoices();
    press('Looks fine');
    expect(await screen.findByText('Check acres again')).toBeInTheDocument();
    expect(screen.getByText(/so it was not dismissed/)).toBeInTheDocument();
    expect(screen.queryByText('Check acres')).not.toBeInTheDocument();
  });

  it.each(['saved', 'replaced', 'lost'])('a %s reply after switching jobs leaves the new job alone', async (outcome) => {
    reads.mockImplementation((args) =>
      reply([args.p_job_id === 'job-1' ? flagRow('flag-1', 'Check acres') : flagRow('flag-9', 'Other job')]));
    let settle!: () => void;
    dismiss.mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = () => outcome === 'lost' ? reject(new TypeError('Failed to fetch'))
        : resolve(outcome === 'saved' ? { data: {}, error: null } : { data: null, error: { code: 'P0001', message: 'WATCHDOG_FLAG_NOT_FOUND: gone' } });
    }));
    const { rerender } = render(ui('job-1'));
    await openChoices();
    press('Looks fine');
    rerender(ui('job-2'));
    expect(await screen.findByText('Other job')).toBeInTheDocument();
    await act(async () => { settle(); await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.getByText('Other job')).toBeInTheDocument();
    expect(screen.queryByText('Check acres')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/not dismissed/)).not.toBeInTheDocument();
    expect(reads).toHaveBeenCalledTimes(2);

    // Back on the first job, a read that still lists the dismissed flag does not bring it back.
    rerender(ui('job-1'));
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByText('Other job')).not.toBeInTheDocument());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryAllByText('Check acres')).toHaveLength(outcome === 'saved' ? 0 : 1);
  });

  it('a replaced reply landing before the old row is gone does not load the old job over the new one', async () => {
    // No act() here: it would clear the old row before the reply could arrive.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      let settle!: () => void;
      dismiss.mockImplementationOnce(() => new Promise((resolve) => {
        settle = () => resolve({ data: null, error: { code: 'P0001', message: 'WATCHDOG_FLAG_NOT_FOUND: gone' } });
      }));
      reads.mockImplementation((args) => {
        if (args.p_job_id === 'job-2') settle();
        return reply([args.p_job_id === 'job-1' ? flagRow('flag-1', 'Check acres') : flagRow('flag-9', 'Other job')]);
      });
      const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
      root.render(ui('job-1'));
      await vi.waitFor(() => expect(button('Dismiss')).toBeTruthy());
      button('Dismiss')!.click();
      await vi.waitFor(() => expect(button('Looks fine')).toBeTruthy());
      button('Looks fine')!.click();
      expect(dismiss).toHaveBeenCalledTimes(1);
      root.render(ui('job-2'));
      await vi.waitFor(() => expect(host.textContent).toContain('Other job'));
      await new Promise((r) => setTimeout(r, 50));
      expect(reads.mock.calls.map(([args]) => args.p_job_id)).toEqual(['job-1', 'job-2']);
      expect(host.textContent).toContain('Other job');
      expect(host.textContent).not.toContain('Check acres');
      expect(host.textContent).not.toContain('not dismissed');
    } finally {
      root.unmount();
      host.remove();
      env.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });
});

describe('WatchdogFlagBanner — a load that outlives the component', () => {
  let windowDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    rpc.mockReset();
    windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  });

  afterEach(() => {
    if (windowDescriptor && !Object.getOwnPropertyDescriptor(globalThis, 'window')) {
      Object.defineProperty(globalThis, 'window', windowDescriptor);
    }
  });

  it('does not write state after unmount once the environment is gone', async () => {
    // Hold the read open so the component is still mid-load when it unmounts.
    let releaseRead!: (rows: unknown) => void;
    rpc.mockImplementation((fn: string) => {
      if (fn === 'refresh_watchdog_flags') return Promise.resolve({ data: {}, error: null });
      return new Promise((resolve) => {
        releaseRead = (rows) => resolve({ data: rows, error: null });
      });
    });

    const { unmount } = render(<WatchdogFlagBanner jobId="job-1" autoRefresh />);
    // Let the effect run and the refresh settle so the read is genuinely in flight.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(rpc).toHaveBeenCalled();

    // Unmount with NO newer load behind it — loadSeq still matches the in-flight seq,
    // which is exactly the state the old guard could not distinguish.
    unmount();

    // Reproduce Vitest's environment teardown: the global `window` binding disappears,
    // so any bare reference to it (as in getCurrentEventPriority) throws ReferenceError.
    const rejections: unknown[] = [];
    const onRejection = (err: unknown) => { rejections.push(err); };
    process.on('unhandledRejection', onRejection);
    // @ts-expect-error deliberately removing the global to mimic teardown
    delete globalThis.window;

    try {
      releaseRead([]);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
      process.off('unhandledRejection', onRejection);
    }

    expect(rejections.map(String).join('\n')).not.toMatch(/window is not defined/);
    expect(rejections).toHaveLength(0);
  });
});
