/**
 * CycleCounts.completionRace.test.tsx
 *
 * The COMPLETION path had the same stale-write hole the open path did, and the
 * fix for the open path did not cover it. (CodeRabbit on 7e98858cb, PR #535.)
 *
 * `handleComplete` -> `waitForAuthoritativeCountItems` -> `refreshCountItems`
 * ends in `setCountItems(rows)` after two awaits. The detail modal's close
 * handler only hid the modal — it did not end the session or cancel the
 * in-flight completion — so:
 *
 *   open count A -> click Complete -> close the modal while it loads ->
 *   open count B -> A's refresh resolves LAST -> A's rows paint under B
 *
 * `updateCountedQty` derives `p_item_id` from exactly that state, so the
 * operator's next edit adjusts inventory for a product they are not looking at.
 * This is the same defect the open-path test covers, reached through a function
 * that token never guarded — the guard pinned one half of a pairing.
 *
 * Drives the real page. Both halves are asserted: the stale rows must not paint,
 * AND the superseded completion must not commit an inventory adjustment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, cleanup, waitFor, fireEvent, act, within } from '@testing-library/react';

const COUNT_A = '11111111-1111-4111-8111-111111111111';
const COUNT_B = '22222222-2222-4222-8222-222222222222';

const H = vi.hoisted(() => ({ toast: vi.fn(), rpc: vi.fn() }));

const counts = [
  {
    id: COUNT_A,
    count_number: 'CC-1001',
    warehouse: 'Main Warehouse',
    status: 'in_progress',
    item_revision: 1,
    initiated_by: null,
    completed_by: null,
    created_at: '2026-09-01T00:00:00Z',
    items: [],
  },
  {
    id: COUNT_B,
    count_number: 'CC-2002',
    warehouse: 'Main Warehouse',
    status: 'in_progress',
    item_revision: 1,
    initiated_by: null,
    completed_by: null,
    created_at: '2026-09-02T00:00:00Z',
    items: [],
  },
];

// Every item is already counted so the completion runs straight through instead
// of stopping at the "complete anyway?" confirmation.
const baseItems: Record<string, Array<Record<string, unknown>>> = {
  [COUNT_A]: [{
    id: 'item-a', cycle_count_id: COUNT_A, product_id: 'p-a', expected_qty: 10,
    counted_qty: 10, variance: 0, is_counted: true,
    product: { product_name: 'ALPHA PRODUCT' },
  }, {
    id: 'item-a2', cycle_count_id: COUNT_A, product_id: 'p-a2', expected_qty: 20,
    counted_qty: 20, variance: 0, is_counted: true,
    product: { product_name: 'SECOND PRODUCT' },
  }],
  [COUNT_B]: [{
    id: 'item-b', cycle_count_id: COUNT_B, product_id: 'p-b', expected_qty: 20,
    counted_qty: 20, variance: 0, is_counted: true,
    product: { product_name: 'BRAVO PRODUCT' },
  }],
};
let itemsFor = structuredClone(baseItems);
let countARevision = 1;

// Item queries are held open IN ORDER so the test controls resolution. A single
// count is loaded more than once here (open, then the completion refresh), so
// these cannot be keyed by count id alone the way the open-path test does.
type HeldQuery = { countId: string; release: (value: unknown) => void };
let heldItemQueries: HeldQuery[] = [];

vi.mock('../lib/db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const builder = (table: string) => {
    let scopedId: string | null = null;
    const result = () => {
      if (table === 'cycle_counts') return Promise.resolve({ data: counts, error: null });
      return Promise.resolve({ data: [], error: null });
    };
    const proxy: unknown = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then') {
          if (table === 'cycle_count_items' && scopedId) {
            const id = scopedId;
            return (resolve: (v: unknown) => void) => {
              const pending = new Promise((r) => {
                heldItemQueries.push({ countId: id, release: r });
              });
              // The count tells the paged read (fetchAllRows) that one page holds every row.
              return pending.then(() => resolve({ data: itemsFor[id], error: null, count: itemsFor[id].length }));
            };
          }
          return (resolve: (v: unknown) => void) => result().then(resolve);
        }
        if (prop === 'single' || prop === 'maybeSingle') {
          return () => {
            if (table === 'cycle_counts' && scopedId) {
              // Serves both the openDetail revision seed and the completion's
              // authoritative revision read; status must be in_progress or
              // completion stops before it ever reaches refreshCountItems.
              return Promise.resolve({
                data: { item_revision: scopedId === COUNT_A ? countARevision : 1, status: 'in_progress' },
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: null });
          };
        }
        return (...args: unknown[]) => {
          if (typeof args[1] === 'string' && (args[0] === 'cycle_count_id' || args[0] === 'id')) {
            scopedId = args[1] as string;
          }
          return proxy;
        };
      },
      apply() { return proxy; },
    });
    return proxy;
  };
  return {
    ...actual,
    supabase: { from: (table: string) => builder(table), rpc: H.rpc },
  };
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

// jsdom loads no CSS, so "draws on top" is read off the real class names. Two fixed layers
// paint by CSS rules: they must share one stacking context (no ancestor between them creates
// one), the top one needs an equal-or-higher z-index, and on a tie the later one in the page wins.
const CREATES_STACKING_CONTEXT = /(?:^|\s|:)(?:z-|isolate|opacity-|transform|translate-|scale-|rotate-|skew-|blur|filter|drop-shadow|backdrop-|will-change|contain-|mix-blend-)/;
const zIndexOf = (el: Element) => Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(el.getAttribute('class') ?? '')?.[1]);
function stackingContextsBetween(el: Element, sharedAncestor: Node): Element[] {
  const found: Element[] = [];
  for (let node = el.parentElement; node && node !== sharedAncestor; node = node.parentElement) {
    if (CREATES_STACKING_CONTEXT.test(node.getAttribute('class') ?? '')) found.push(node);
  }
  return found;
}
function expectDrawsOnTop(top: Element, under: Element) {
  let shared: Node | null = top.parentNode;
  while (shared && !shared.contains(under)) shared = shared.parentNode;
  expect(shared, 'the two layers share an ancestor').toBeTruthy();
  for (const layer of [top, under]) {
    expect(layer.getAttribute('class')).toMatch(/(?:^|\s)fixed(?:\s|$)/);
    expect(stackingContextsBetween(layer, shared as Node), 'no ancestor traps this layer in its own stacking context').toEqual([]);
  }
  expect(Number.isFinite(zIndexOf(top)) && Number.isFinite(zIndexOf(under))).toBe(true);
  expect(zIndexOf(top)).toBeGreaterThanOrEqual(zIndexOf(under));
  if (zIndexOf(top) === zIndexOf(under)) {
    expect(under.compareDocumentPosition(top) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

async function openCount(number: string, product: string, heldIndex: number) {
  fireEvent.click(await screen.findByText(number));
  await waitFor(() => expect(heldItemQueries.length).toBe(heldIndex + 1));
  await release(heldIndex);
  await waitFor(() => expect(screen.getByText(product)).toBeTruthy());
}

/** Release the Nth held item query (0-based) and let React flush. */
async function release(index: number) {
  const held = heldItemQueries[index];
  expect(held, `expected a held item query at index ${index}`).toBeTruthy();
  await act(async () => { held.release(null); });
}

function quantityInput(product: string) {
  return screen.getByRole('textbox', { name: `Counted quantity for ${product}` });
}

function changeQuantity(product: string, value: string) {
  const input = quantityInput(product);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function storedQuantity(index: number, quantity: number) {
  itemsFor[COUNT_A][index] = { ...itemsFor[COUNT_A][index], counted_qty: quantity };
}

async function clickCompleteAndRefresh(heldIndex: number) {
  fireEvent.click(screen.getByRole('button', { name: /Complete & Apply Adjustments/ }));
  await waitFor(() => expect(heldItemQueries.length).toBe(heldIndex + 1));
  await release(heldIndex);
}

function completionCalls() {
  return H.rpc.mock.calls.filter(([name]) => name === 'complete_cycle_count');
}

describe('CycleCounts completion race', () => {
  beforeEach(() => {
    heldItemQueries = [];
    itemsFor = structuredClone(baseItems);
    countARevision = 1;
    H.toast.mockReset();
    H.rpc.mockReset();
    H.rpc.mockResolvedValue({ data: null, error: null });
  });
  afterEach(() => cleanup());

  it('refreshes an unseen edit to another line before allowing completion', async () => {
    render(<CycleCounts />);
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    storedQuantity(0, 100); // Another tab owns revision 2.
    countARevision = 2;
    expect(quantityInput('ALPHA PRODUCT')).toHaveDisplayValue('10');

    H.rpc.mockImplementationOnce(async () => {
      storedQuantity(1, 25);
      return { data: { item_revision: ++countARevision, variance: 5 }, error: null };
    });
    await act(async () => { changeQuantity('SECOND PRODUCT', '25'); });
    expect(H.rpc).toHaveBeenCalledWith('update_cycle_count_item', expect.objectContaining({ p_item_id: 'item-a2' }));
    expect(quantityInput('ALPHA PRODUCT')).toHaveDisplayValue('10');

    await clickCompleteAndRefresh(1);
    expect(completionCalls()).toHaveLength(0);
    expect(quantityInput('ALPHA PRODUCT')).toHaveDisplayValue('100');
    expect(H.toast).toHaveBeenCalledWith('error', expect.stringContaining('review the updated quantities'));

    H.rpc.mockReturnValueOnce({ throwOnError: async () => undefined });
    await clickCompleteAndRefresh(2);
    expect(completionCalls()).toEqual([['complete_cycle_count', expect.objectContaining({ p_expected_item_revision: 3 })]]);
  });

  it.each([
    { scenario: 'one save', writes: [2], replyOrder: [0], revision: 2 },
    { scenario: 'a save without a revision bump', writes: [1], replyOrder: [0], revision: 1 },
    { scenario: 'two in-order acknowledgements', writes: [2, 3], replyOrder: [0, 1], revision: 3 },
    { scenario: 'two out-of-order acknowledgements', writes: [2, 3], replyOrder: [1, 0], revision: 3 },
  ])('completes on the first click after $scenario', async ({ writes, replyOrder, revision }) => {
    render(<CycleCounts />);
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    const acknowledge: Array<() => void> = [];
    writes.forEach((itemRevision, index) => {
      H.rpc.mockImplementationOnce(() => new Promise((resolve) => {
        const quantity = itemRevision === 1 ? 10 : 25 + index;
        const variance = quantity - (index === 0 ? 10 : 20);
        countARevision = itemRevision;
        storedQuantity(index, quantity);
        acknowledge.push(() => resolve({ data: { item_revision: itemRevision, variance }, error: null }));
      }));
    });
    await act(async () => {
      changeQuantity('ALPHA PRODUCT', revision === 1 ? '10.0' : '25');
      if (writes.length === 2) changeQuantity('SECOND PRODUCT', '26');
    });
    await waitFor(() => expect(acknowledge).toHaveLength(writes.length));

    H.rpc.mockReturnValueOnce({ throwOnError: async () => undefined });
    fireEvent.click(screen.getByRole('button', { name: /Complete & Apply Adjustments/ }));
    expect(heldItemQueries).toHaveLength(1);
    for (const index of replyOrder) await act(async () => { acknowledge[index](); });
    await waitFor(() => expect(heldItemQueries).toHaveLength(2));
    await release(1);
    expect(completionCalls()).toEqual([['complete_cycle_count', expect.objectContaining({ p_expected_item_revision: revision })]]);
  });

  it('ignores a save reply from before the same count was reopened', async () => {
    render(<CycleCounts />);
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    let acknowledge!: () => void;
    H.rpc.mockImplementationOnce(() => new Promise((resolve) => {
      storedQuantity(0, 25);
      countARevision = 2;
      acknowledge = () => resolve({ data: { item_revision: 2, variance: 15 }, error: null });
    }));
    await act(async () => { changeQuantity('ALPHA PRODUCT', '25'); });

    fireEvent.click(screen.getByLabelText('Close'));
    storedQuantity(0, 100);
    countARevision = 3;
    await openCount('CC-1001', 'ALPHA PRODUCT', 1);
    await act(async () => { acknowledge(); });
    expect(quantityInput('ALPHA PRODUCT')).toHaveDisplayValue('100');

    H.rpc.mockReturnValueOnce({ throwOnError: async () => undefined });
    await clickCompleteAndRefresh(2);
    expect(completionCalls()).toEqual([['complete_cycle_count', expect.objectContaining({ p_expected_item_revision: 3 })]]);
  });

  it('refuses a replayed older save instead of treating the re-entered value as saved', async () => {
    countARevision = 6; // Another admin changed the line after this operator's lost-reply save (revision 5).
    storedQuantity(0, 100);
    render(<CycleCounts />);
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    H.rpc.mockResolvedValueOnce({ data: { item_revision: 5, variance: 15 }, error: null }); // The old receipt replays.
    await act(async () => { changeQuantity('ALPHA PRODUCT', '25'); });
    expect(H.toast).toHaveBeenCalledWith('error', expect.stringContaining('could not confirm your entry was saved'));

    fireEvent.click(screen.getByRole('button', { name: /Complete & Apply Adjustments/ }));
    expect(completionCalls()).toHaveLength(0);
  });

  it('shows the refreshed quantity even if Complete is clicked before a saved draft blurs', async () => {
    render(<CycleCounts />);
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    H.rpc.mockImplementationOnce(async () => {
      storedQuantity(0, 25);
      return { data: { item_revision: ++countARevision, variance: 15 }, error: null };
    });
    vi.useFakeTimers();
    try {
      fireEvent.change(quantityInput('ALPHA PRODUCT'), { target: { value: '25' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    } finally {
      vi.useRealTimers();
    }
    storedQuantity(0, 100);
    countARevision = 3;

    await clickCompleteAndRefresh(1);
    expect(completionCalls()).toHaveLength(0);
    expect(quantityInput('ALPHA PRODUCT')).toHaveDisplayValue('100');
  });

  it('does not paint a closed count rows when its completion refresh resolves last', async () => {
    render(<CycleCounts />);

    // Open count A and let it finish, so the operator is genuinely looking at it.
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    fireEvent.click(screen.getByText('CC-1001'));
    await waitFor(() => expect(heldItemQueries.length).toBe(1));
    await release(0);
    await waitFor(() => expect(screen.getByText('ALPHA PRODUCT')).toBeTruthy());

    // Start completing A. Its authoritative refresh is held open.
    fireEvent.click(screen.getByText(/Complete & Apply Adjustments/));
    await waitFor(() => expect(heldItemQueries.length).toBe(2));
    expect(heldItemQueries[1].countId).toBe(COUNT_A);

    // The operator closes the modal mid-completion and opens count B. Closing is
    // the step the old code treated as cosmetic: it hid the modal but left A's
    // completion running and its session current.
    fireEvent.click(screen.getByLabelText('Close'));
    fireEvent.click(screen.getByText('CC-2002'));
    await waitFor(() => expect(heldItemQueries.length).toBe(3));
    await release(2);
    await waitFor(() => expect(screen.getByText('BRAVO PRODUCT')).toBeTruthy());

    // Now A's completion refresh finally answers, with B on screen.
    await release(1);

    // B's rows must stay. ALPHA appearing here is the defect: the screen says
    // CC-2002 while updateCountedQty would send ALPHA's item id.
    await waitFor(() => expect(screen.getByText('BRAVO PRODUCT')).toBeTruthy());
    expect(screen.queryByText('ALPHA PRODUCT')).toBeNull();

    // And the superseded completion must not have moved inventory for a count the
    // operator walked away from.
    const completionCalls = H.rpc.mock.calls.filter((call) => call[0] === 'complete_cycle_count');
    expect(completionCalls).toEqual([]);
  });
  // Both dialogs share z-50, so whichever comes later in the page draws on top. The
  // Cancel Count confirm once rendered BEFORE the detail window and opened hidden behind it.
  it('opens the Cancel Count confirmation on top of the open count', async () => {
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    fireEvent.click(screen.getByText('CC-1001'));
    await waitFor(() => expect(heldItemQueries.length).toBe(1));
    await release(0);
    await waitFor(() => expect(screen.getByText('ALPHA PRODUCT')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Cancel Count/ }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Cancel Cycle Count' });
    expectDrawsOnTop(confirm, screen.getByRole('dialog'));

    // The count window's inventory actions are unreachable while the confirm is open.
    expect(screen.getByText(/Complete & Apply Adjustments/).closest('[inert]')).not.toBeNull();

    // Escape closes only the confirm; the count window stays open and usable again.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText(/Complete & Apply Adjustments/).closest('[inert]')).toBeNull();
  });

  // Sol HIGH (#1982): a completion still loading could open "Complete Anyway" hidden
  // under the Cancel confirm, where Enter would complete the count.
  it('blocks Cancel Count while a completion is still loading', async () => {
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    fireEvent.click(screen.getByText('CC-1001'));
    await waitFor(() => expect(heldItemQueries.length).toBe(1));
    await release(0);
    await waitFor(() => expect(screen.getByText('ALPHA PRODUCT')).toBeTruthy());

    fireEvent.click(screen.getByText(/Complete & Apply Adjustments/));
    await waitFor(() => expect(heldItemQueries.length).toBe(2));
    const cancel = screen.getByRole('button', { name: /Cancel Count/ });
    expect((cancel as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog', { name: 'Cancel Cycle Count' })).toBeNull();
  });

  // Sol r3 (#1982): a confirm opened for count A must never act on count B, however
  // focus reaches the list behind it. Switching counts closes the stale confirm.
  it('closes the Cancel confirmation when the count behind it changes', async () => {
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    fireEvent.click(screen.getByText('CC-1001'));
    await waitFor(() => expect(heldItemQueries.length).toBe(1));
    await release(0);
    await waitFor(() => expect(screen.getByText('ALPHA PRODUCT')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Cancel Count/ }));
    await screen.findByRole('alertdialog', { name: 'Cancel Cycle Count' });

    // Count B is opened behind the still-open confirm (jsdom does not enforce inert).
    fireEvent.click(screen.getByText('CC-2002'));
    await waitFor(() => expect(heldItemQueries.length).toBe(2));
    await release(1);
    await waitFor(() => expect(screen.getByText('BRAVO PRODUCT')).toBeTruthy());

    expect(screen.queryByRole('alertdialog', { name: 'Cancel Cycle Count' })).toBeNull();
    expect(H.rpc.mock.calls.filter((call) => call[0] === 'cancel_cycle_count')).toEqual([]);
  });

  // Sol r4 (#1982): a confirm must not survive reopening the SAME count, and nothing on the
  // page (the count list included) can take focus behind an open confirm.
  it('locks the whole page behind a confirm and closes it when the same count is reopened', async () => {
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    fireEvent.click(screen.getByText('CC-1001'));
    await waitFor(() => expect(heldItemQueries.length).toBe(1));
    await release(0);
    await waitFor(() => expect(screen.getByText('ALPHA PRODUCT')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Cancel Count/ }));
    await screen.findByRole('alertdialog', { name: 'Cancel Cycle Count' });
    expect(screen.getByText('CC-2002').closest('[inert]')).toBeTruthy();

    // jsdom does not enforce inert, so reach the list anyway and reopen the same count.
    fireEvent.click(screen.getAllByText('CC-1001')[0]);
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Cancel Cycle Count' })).toBeNull());
    expect(screen.getByText('CC-2002').closest('[inert]')).toBeNull();
    expect(H.rpc.mock.calls.filter((call) => call[0] === 'cancel_cycle_count')).toEqual([]);
  });

  // Sol r2 (#1987): the lock while a completion loads belongs to that count, not the page.
  it('locks Cancel only on the count being completed, not on another count', async () => {
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    // Completing A stalls on its refresh; the operator closes A and opens B.
    fireEvent.click(screen.getByText(/Complete & Apply Adjustments/));
    await waitFor(() => expect(heldItemQueries.length).toBe(2));
    fireEvent.click(screen.getByLabelText('Close'));
    await openCount('CC-2002', 'BRAVO PRODUCT', 2);

    const cancelB = screen.getByRole('button', { name: /Cancel Count/ }) as HTMLButtonElement;
    expect(cancelB.disabled).toBe(false);
    expect(screen.getByRole('button', { name: /Complete & Apply Adjustments/ }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(cancelB);
    await screen.findByRole('alertdialog', { name: 'Cancel Cycle Count' });
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    // Back on A while its completion is still in flight: A stays locked.
    fireEvent.click(screen.getByLabelText('Close'));
    await openCount('CC-1001', 'ALPHA PRODUCT', 3);
    expect((screen.getByRole('button', { name: /Cancel Count/ }) as HTMLButtonElement).disabled).toBe(true);

    // A's stale completion settles: it does not complete, and A unlocks.
    await release(1);
    await waitFor(() => expect((screen.getByRole('button', { name: /Cancel Count/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(H.rpc.mock.calls.filter((call) => call[0] === 'complete_cycle_count')).toEqual([]);
  });

  // Sol r4 (#1987): closing the window while completion prepares must not drop the
  // "Complete Anyway?" question without a word.
  it('says why nothing happened when the window closed before the uncounted-items question', async () => {
    itemsFor[COUNT_A][0] = { ...itemsFor[COUNT_A][0], counted_qty: null, variance: null, is_counted: false };
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    fireEvent.click(screen.getByText(/Complete & Apply Adjustments/));
    await waitFor(() => expect(heldItemQueries.length).toBe(2));
    fireEvent.click(screen.getByLabelText('Close'));
    await release(1);

    await waitFor(() => expect(H.toast).toHaveBeenCalledWith(
      'warning',
      'Cycle count CC-1001 was not completed: 1 products have not been counted yet. Open it to complete.',
    ));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(H.rpc.mock.calls.filter((call) => call[0] === 'complete_cycle_count')).toEqual([]);
  });

  // Sol r5 (#1987): a late Cancel reply for A must not close the window or the confirm
  // the operator has since opened on B.
  it('a late cancel reply for one count leaves another count and its confirm open', async () => {
    let finishCancel: () => void = () => undefined;
    H.rpc.mockImplementation((name: string) => name === 'cancel_cycle_count'
      ? new Promise((resolve) => { finishCancel = () => resolve({ data: { cancelled: true }, error: null }); })
      : Promise.resolve({ data: null, error: null }));
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    fireEvent.click(screen.getByRole('button', { name: /Cancel Count/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel Count' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('cancel_cycle_count', expect.objectContaining({ p_cycle_count_id: COUNT_A })));

    fireEvent.click(screen.getByLabelText('Close'));
    await openCount('CC-2002', 'BRAVO PRODUCT', 1);
    fireEvent.click(screen.getByRole('button', { name: /Cancel Count/ }));
    await screen.findByRole('alertdialog', { name: 'Cancel Cycle Count' });

    await act(async () => { finishCancel(); });
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Cycle count CC-1001 cancelled'));
    expect(screen.getByRole('alertdialog', { name: 'Cancel Cycle Count' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: /CC-2002/ })).toBeTruthy();
  });

  // The same late reply DOES close a window reopened on the cancelled count: leaving it
  // open would show a cancelled count as still in progress.
  it('a late cancel reply closes the window when it shows the cancelled count again', async () => {
    let finishCancel: () => void = () => undefined;
    H.rpc.mockImplementation((name: string) => name === 'cancel_cycle_count'
      ? new Promise((resolve) => { finishCancel = () => resolve({ data: { cancelled: true }, error: null }); })
      : Promise.resolve({ data: null, error: null }));
    render(<CycleCounts />);
    await waitFor(() => expect(screen.getByText('CC-1001')).toBeTruthy());
    await openCount('CC-1001', 'ALPHA PRODUCT', 0);

    fireEvent.click(screen.getByRole('button', { name: /Cancel Count/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel Count' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('cancel_cycle_count', expect.objectContaining({ p_cycle_count_id: COUNT_A })));

    fireEvent.click(screen.getByLabelText('Close'));
    await openCount('CC-1001', 'ALPHA PRODUCT', 1);
    await act(async () => { finishCancel(); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
