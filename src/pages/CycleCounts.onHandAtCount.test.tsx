/**
 * KI-134: a saved count is compared with on hand at the moment it was saved, by the server.
 * The screen must show the server's on hand and variance, not its own arithmetic against
 * the on hand read when the count was started, and must not show a saved count with no
 * variance as a clean line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';

const COUNT = '33333333-3333-4333-8333-333333333333';
const H = vi.hoisted(() => ({ toast: vi.fn(), rpc: vi.fn() }));

const counts = [{
  id: COUNT, count_number: 'CC-3003', warehouse: 'Main Warehouse', status: 'in_progress', item_revision: 1,
  initiated_by: null, completed_by: null, created_at: '2026-11-10T00:00:00Z', items: [],
}];
// Started when 100 were on hand; 10 were received before the shelf was counted.
const items = [{
  id: 'item-1', cycle_count_id: COUNT, product_id: 'p-1', expected_qty: 100,
  counted_qty: null as number | null, variance: null, variance_pct: null, is_counted: false,
  product: { product_name: 'CHARLIE PRODUCT' },
}];

vi.mock('../lib/db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const builder = (table: string) => {
    let scoped = false;
    const proxy: unknown = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then') {
          const value = table === 'cycle_counts'
            ? { data: counts, error: null }
            : table === 'cycle_count_items' && scoped
              ? { data: items, error: null, count: items.length }
              : { data: [], error: null };
          return (resolve: (v: unknown) => void) => Promise.resolve(value).then(resolve);
        }
        if (prop === 'single' || prop === 'maybeSingle') {
          return () => Promise.resolve({ data: table === 'cycle_counts' && scoped ? { item_revision: 1 } : null, error: null });
        }
        return (...args: unknown[]) => {
          if (typeof args[1] === 'string' && (args[0] === 'cycle_count_id' || args[0] === 'id')) scoped = true;
          return proxy;
        };
      },
      apply() { return proxy; },
    });
    return proxy;
  };
  return { ...actual, supabase: { from: (table: string) => builder(table), rpc: H.rpc } };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ role: 'admin', profile: { id: 'admin-1', full_name: 'Admin' } }),
  AuthProvider: ({ children }: { children: ReactNode }) => children,
}));
const STABLE_TOAST = { toast: H.toast };
vi.mock('../components/ui/Toast', () => ({
  useToast: () => STABLE_TOAST,
  ToastProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../lib/sentry', () => ({ Sentry: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

const { default: CycleCounts } = await import('./CycleCounts');

async function openCount(countedQty: number | null = null) {
  items[0].counted_qty = countedQty;
  items[0].is_counted = countedQty !== null;
  render(<CycleCounts />);
  await waitFor(() => expect(screen.getByText('CC-3003')).toBeTruthy());
  fireEvent.click(screen.getByText('CC-3003'));
  return screen.findByRole('textbox', { name: 'Counted quantity for CHARLIE PRODUCT' });
}

async function openAndCount(value: string) {
  const input = await openCount();
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
  await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: Number(value) })));
  return screen.getByText('CHARLIE PRODUCT').closest('tr') as HTMLElement;
}

async function advanceSaveTime(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe('CycleCounts quantity autosave', () => {
  beforeEach(() => {
    H.toast.mockReset();
    H.rpc.mockReset();
    H.rpc.mockResolvedValue({ data: { item_revision: 2, expected_qty: 100, variance: -99.5 }, error: null });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows every keystroke and saves only 0.5 after the final pause', async () => {
    const input = await openCount(10);
    vi.useFakeTimers();
    expect(input).toHaveAttribute('autocomplete', 'off');

    for (const value of ['0', '0.']) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveDisplayValue(value);
      await advanceSaveTime(250);
      expect(H.rpc).not.toHaveBeenCalled();
    }
    fireEvent.change(input, { target: { value: '0.5' } });
    expect(input).toHaveDisplayValue('0.5');
    await advanceSaveTime(599);
    expect(H.rpc).not.toHaveBeenCalled();

    await advanceSaveTime(1);
    await act(async () => { fireEvent.blur(input); });
    expect(H.rpc).toHaveBeenCalledExactlyOnceWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: 0.5 }));
  });

  it('keeps the new draft when an earlier save returns and stores the final text on the next save', async () => {
    const input = await openCount(10);
    vi.useFakeTimers();
    let stored = 10;
    let acknowledgeFirst!: () => void;
    H.rpc.mockImplementationOnce((_name, { p_counted_qty }) => new Promise((resolve) => {
      acknowledgeFirst = () => {
        stored = p_counted_qty;
        resolve({ data: { item_revision: 2, variance: stored - 100 }, error: null });
      };
    }));
    H.rpc.mockImplementation(async (_name, { p_counted_qty }) => {
      stored = p_counted_qty;
      return { data: { item_revision: 3, variance: stored - 100 }, error: null };
    });

    fireEvent.change(input, { target: { value: '9' } });
    await advanceSaveTime(600);
    expect(H.rpc).toHaveBeenCalledExactlyOnceWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: 9 }));
    expect(stored).toBe(10);

    for (const value of ['0', '0.']) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveDisplayValue(value);
      await advanceSaveTime(100);
    }
    await act(async () => { acknowledgeFirst(); });
    expect(stored).toBe(9);
    expect(input).toHaveDisplayValue('0.');

    fireEvent.change(input, { target: { value: '0.5' } });
    await advanceSaveTime(600);
    expect(H.rpc.mock.calls.map(([, args]) => args.p_counted_qty)).toEqual([9, 0.5]);
    expect(input).toHaveDisplayValue('0.5');
    expect(stored).toBe(0.5);
  });

  it.each([['7.', 7], [' 1000 ', 1000], ['.5', 0.5]])('saves %j as %s on blur', async (text, quantity) => {
    const input = await openCount(10);
    fireEvent.change(input, { target: { value: text } });
    expect(input).toHaveDisplayValue(text);
    expect(H.rpc).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(input).toHaveDisplayValue(String(quantity));
    expect(H.rpc).toHaveBeenCalledExactlyOnceWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: quantity }));
  });

  it.each(['.', '1e3', '1e-400', '1,2', ' 1,000 ', '2,250', '0,500', '   '])('keeps invalid text %j and explains the error', async (value) => {
    const input = await openCount(10);
    fireEvent.change(input, { target: { value } });
    await act(async () => { fireEvent.blur(input); });

    expect(H.rpc).not.toHaveBeenCalled();
    expect(input).toHaveDisplayValue(value);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a number');
  });

  it('waits for a pause or blur before showing an entry error', async () => {
    const input = await openCount(10);
    vi.useFakeTimers();
    for (const value of ['-', '.', '1']) {
      fireEvent.change(input, { target: { value } });
      await advanceSaveTime(200);
      expect(input).not.toHaveAttribute('aria-invalid');
      expect(screen.queryByText('Enter a number')).toBeNull();
    }
    expect(H.rpc).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '-' } });
    await advanceSaveTime(599);
    expect(input).not.toHaveAttribute('aria-invalid');
    await advanceSaveTime(1);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a number');

    fireEvent.change(input, { target: { value: '.' } });
    expect(input).not.toHaveAttribute('aria-invalid');
    await act(async () => { fireEvent.blur(input); });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a number');
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('marks a failed draft invalid, blocks completion, and retries the same text on blur', async () => {
    const input = await openCount(10);
    H.rpc.mockRejectedValueOnce(new Error('Network unavailable'));
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: '0.5' } });
    await advanceSaveTime(600);
    expect(input).toHaveDisplayValue('0.5');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Not saved — re-enter');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Complete & Apply Adjustments' })); });
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(H.toast).toHaveBeenCalledWith('error', 'Fix the failed count update before completing this cycle count.');

    await act(async () => { fireEvent.focus(input); fireEvent.blur(input); });
    expect(H.rpc).toHaveBeenCalledTimes(2);
    expect(H.rpc.mock.calls[1]).toEqual(H.rpc.mock.calls[0]);
    expect(input).toHaveDisplayValue('0.5');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it.each(['pagehide', 'visibilitychange'])('flushes a valid draft exactly once on %s', async (eventName) => {
    const input = await openCount(10);
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: '7.' } });
    expect(H.rpc).not.toHaveBeenCalled();

    if (eventName === 'pagehide') {
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    } else {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      try {
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(H.rpc).not.toHaveBeenCalled();
        visibility.mockReturnValue('hidden');
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      } finally {
        visibility.mockRestore();
      }
    }
    expect(H.rpc).toHaveBeenCalledExactlyOnceWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: 7 }));
    await advanceSaveTime(600);
    await act(async () => { fireEvent.blur(input); });
    expect(H.rpc).toHaveBeenCalledTimes(1);
  });

  it('names the product when closing a row whose save failed', async () => {
    const input = await openCount(10);
    H.rpc.mockRejectedValueOnce(new Error('Network unavailable'));
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: '0.5' } });
    await advanceSaveTime(600);
    expect(input).toHaveAccessibleDescription('Not saved — re-enter');

    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' })); });
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(H.toast).toHaveBeenCalledWith('error', 'Count for CHARLIE PRODUCT was not saved: re-enter it');
  });

  it('names the product when closing a row with an invalid draft', async () => {
    const input = await openCount(10);
    fireEvent.change(input, { target: { value: '2,250' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));

    expect(input).not.toBeInTheDocument();
    expect(H.rpc).not.toHaveBeenCalled();
    expect(H.toast).toHaveBeenCalledExactlyOnceWith('error', 'Count for CHARLIE PRODUCT was not saved: not a number');
  });

  it('flushes a deliberate clear on unmount without waiting for the pause', async () => {
    const input = await openCount(10);
    fireEvent.change(input, { target: { value: '' } });
    expect(H.rpc).not.toHaveBeenCalled();

    await act(async () => { cleanup(); });
    expect(H.rpc).toHaveBeenCalledExactlyOnceWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: undefined }));
  });

  it('queues a valid draft before the completion check even without blur', async () => {
    const input = await openCount(10);
    fireEvent.change(input, { target: { value: '7.' } });
    expect(H.rpc).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Complete & Apply Adjustments' })); });
    expect(H.rpc).toHaveBeenCalledWith('update_cycle_count_item', expect.objectContaining({ p_counted_qty: 7 }));
  });

  it('blocks completion while a quantity draft is invalid', async () => {
    const input = await openCount(10);
    fireEvent.change(input, { target: { value: '1e3' } });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Complete & Apply Adjustments' })); });
    expect(H.rpc).not.toHaveBeenCalled();
    expect(H.toast).toHaveBeenCalledWith('error', 'Enter a number for each count with an error.');
    expect(input).toHaveDisplayValue('1e3');
  });
});

describe('CycleCounts shows the server on hand at count (KI-134)', () => {
  beforeEach(() => { H.toast.mockReset(); H.rpc.mockReset(); });
  afterEach(() => cleanup());

  it('shows the on hand and variance the server compared the count with', async () => {
    H.rpc.mockResolvedValue({ data: { item_revision: 2, expected_qty: 110, variance: 0, variance_pct: 0 }, error: null });
    const row = await openAndCount('110');
    // Its own arithmetic would have shown 100 and +10.
    await waitFor(() => expect(within(row).getByText('110', { selector: 'td' })).toBeTruthy());
    expect(within(row).queryByText('+10')).toBeNull();
    expect(within(row).getByText('(0%)')).toBeTruthy();
    expect(H.toast).not.toHaveBeenCalled();
  });

  it('treats a saved count with no variance as a failed save', async () => {
    H.rpc.mockResolvedValue({ data: { item_revision: 2 }, error: null });
    const row = await openAndCount('110');
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.stringMatching(/Failed to save this count/)));
    expect(within(row).getByText('100', { selector: 'td' })).toBeTruthy();
  });
});
