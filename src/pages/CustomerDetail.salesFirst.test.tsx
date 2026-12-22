import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

// The customer page puts selling first: Quotes and Orders open above the edit form, and the
// header carries full-label sales actions with "Repeat last quote" beside "New quote".

const { mockFrom, mockRpc, mockUntypedRpc, approvalOptions } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockUntypedRpc: vi.fn(),
  approvalOptions: [] as Array<{ isCurrent?: () => boolean } | undefined>,
}));

function query(data: unknown): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const name of ['eq', 'neq', 'is', 'in', 'gt', 'order', 'limit', 'single', 'maybeSingle', 'select', 'range']) chain[name] = () => chain;
  const promise = Promise.resolve({ data, error: null });
  chain.then = promise.then.bind(promise);
  chain.catch = promise.catch.bind(promise);
  chain.finally = promise.finally.bind(promise);
  return chain;
}

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return {
    supabase: { from: mockFrom, rpc: mockRpc },
    supabaseUntyped: { rpc: mockUntypedRpc },
    assertRpcResult: actual.assertRpcResult,
    checkMutationResult: vi.fn(),
    hasRpcCode: actual.hasRpcCode,
    RpcErrorCodes: actual.RpcErrorCodes,
    sanitizeError: actual.sanitizeError,
  };
});
const authProfile = vi.hoisted(() => ({ id: 'rep-1', role: 'sales_rep', full_name: 'Rep', denied_pages: [] as string[] }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: authProfile }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
// Same as the real runner when no price is below cost; records the options so a test can ask "still here?".
vi.mock('../contexts/BelowCostApprovalContext', () => ({
  useBelowCostApproval: () => ({
    runWithBelowCostApproval: (attempt: (reason: string | null, detail: null) => unknown, options?: { isCurrent?: () => boolean }) => {
      approvalOptions.push(options);
      return attempt(null, null);
    },
  }),
}));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn(async () => true) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/CommissionSplitEditor', () => ({ default: () => <div /> }));
vi.mock('../components/field-app/ApplicationServicePicker', () => ({ default: () => <div /> }));
vi.mock('../components/customers/CustomerSummaryBar', () => ({ default: () => <div /> }));
vi.mock('../components/customers/CustomerContacts', () => ({ default: () => <div />, CustomerInteractionsHistory: () => <div /> }));
vi.mock('../components/customers/CustomerFacts', () => ({ default: () => <div /> }));
vi.mock('../components/customers/CustomerPrepCard', () => ({ default: () => <div /> }));
vi.mock('../components/customers/CustomerDocuments', () => ({ default: () => <div /> }));
vi.mock('../components/team/QuickTaskModal', () => ({ default: () => null }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));
vi.mock('../components/ui/UnsavedChangesModal', () => ({ default: () => null }));

import CustomerDetail from './CustomerDetail';

const customer = {
  id: 'customer-1', farm_name: 'Sales Farm', contact_name: 'Pat', assigned_tier: 1,
  assigned_sales_rep: 'rep-1', is_active: true, default_commission_split: { splits: [] }, crops: [], row_version: 1,
};
const quotes = [
  { id: 'quote-new', quote_number: 'Q-200', status: 'sent', tier: 1, total_price: 500, created_at: '2026-11-01T12:00:00Z', is_planned: false },
  { id: 'quote-old', quote_number: 'Q-100', status: 'accepted', tier: 1, total_price: 300, created_at: '2026-03-01T12:00:00Z', is_planned: false },
];
const orders = [
  { id: 'order-1', order_number: 'ORD-7', status: 'confirmed', total_price: 300, order_date: '2026-03-02' },
];

function Where() {
  const location = useLocation();
  return <output aria-label="location">{location.pathname}{location.search}</output>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes><Route path="/customers/:id" element={<CustomerDetail />} /><Route path="*" element={null} /></Routes>
    </MemoryRouter>,
  );
}

describe('CustomerDetail puts sales first', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    mockFrom.mockImplementation((table: string) => {
      if (table === 'customers') return query(customer);
      if (table === 'quotes') return query(quotes);
      if (table === 'orders') return query(orders);
      return query([]);
    });
    mockRpc.mockResolvedValue({ data: [], error: null });
    mockUntypedRpc.mockResolvedValue({ data: { quote_id: 'quote-copy' }, error: null });
  });

  it('opens Quotes and Orders on load, above the edit form', async () => {
    renderAt('/customers/customer-1');
    const farmName = await screen.findByDisplayValue('Sales Farm');

    const quotesBand = screen.getByRole('button', { name: 'Quotes', expanded: true });
    const ordersBand = screen.getByRole('button', { name: 'Orders', expanded: true });
    expect(await screen.findByText('Q-200')).toBeInTheDocument();
    expect(await screen.findByText('ORD-7')).toBeInTheDocument();

    expect(quotesBand.compareDocumentPosition(ordersBand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ordersBand.compareDocumentPosition(farmName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows full-label sales actions and keeps the rarer ones under More', async () => {
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');

    for (const label of ['New quote', 'New order', 'Schedule delivery', 'Log call']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Sched. Delivery' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Schedule delivery' }));
    expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent('/deliveries/new?customer_id=customer-1');
  });

  it('lists Sell & deliver now, New job, Create task and Season summary in the More menu', async () => {
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    const menu = await screen.findByRole('menu');
    for (const label of ['Sell & deliver now', 'New job', 'Create task', 'Season summary']) {
      expect(within(menu).getByRole('menuitem', { name: label })).toBeInTheDocument();
    }
  });

  it('never repeats a hidden quote and names a cancelled source when revealed', async () => {
    const cancelled = { ...quotes[0], id: 'cancelled', quote_number: 'Q-300', status: 'cancelled' };
    mockFrom.mockImplementation((table: string) => {
      if (table === 'customers') return query(customer);
      return query(table === 'quotes' ? [cancelled, ...quotes] : []);
    });
    renderAt('/customers/customer-1');
    const reveal = await screen.findByRole('button', { name: 'Show cancelled (1)' });
    expect(screen.queryByRole('button', { name: /Repeat/ })).not.toBeInTheDocument();
    fireEvent.click(reveal);
    expect(screen.getByText('Q-300')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat cancelled quote Q-300' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledWith('duplicate_quote', expect.objectContaining({ p_source_quote_id: 'cancelled' })));
  });

  it('Repeat last quote sits next to New quote and copies the newest quote', async () => {
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');

    const repeat = await screen.findByRole('button', { name: 'Repeat last quote' });
    const newQuote = screen.getByRole('button', { name: 'New quote' });
    expect(newQuote.nextElementSibling).toBe(repeat);

    fireEvent.click(repeat);
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledWith('duplicate_quote', expect.objectContaining({ p_source_quote_id: 'quote-new' })));
    await waitFor(() => expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent('/quotes/quote-copy'));
  });

  const reopenWith = (newest: Record<string, unknown> | null) => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'customers') return query(customer);
      if (table === 'quotes') return query(newest ? [newest, ...quotes] : quotes);
      return query([]);
    });
    renderAt('/customers/customer-1');
  };
  const copyQuote = { ...quotes[0], id: 'quote-copy', quote_number: 'Q-201', status: 'draft', created_at: '2026-12-20T12:00:00Z' };

  it('after a lost reply with no newer quote, Repeat replays the same source and key (#4212)', async () => {
    mockUntypedRpc.mockRejectedValueOnce(new Error('network lost'));
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    const firstCall = mockUntypedRpc.mock.calls[0]?.[1] as { p_source_quote_id: string; p_idempotency_key: string };
    first.unmount();
    reopenWith(null);
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(2));
    expect(mockUntypedRpc.mock.calls[1]?.[1]).toEqual(expect.objectContaining({
      p_source_quote_id: firstCall.p_source_quote_id,
      p_idempotency_key: firstCall.p_idempotency_key,
    }));
    expect(firstCall.p_source_quote_id).toBe('quote-new');
  });

  it('after a lost reply and a newer quote, asks the rep; Open goes to the newest quote without copying (#4212, #4244 review)', async () => {
    mockUntypedRpc.mockRejectedValueOnce(new Error('network lost'));
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    first.unmount();
    reopenWith(copyQuote); // the lost copy, or a quote the rep made since: the page cannot tell
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Q-201' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent('/quotes/quote-copy'));
    expect(mockUntypedRpc).toHaveBeenCalledTimes(1);
  });

  it('keeps asking after Open, since leaving can still be cancelled (#4244 Sol review)', async () => {
    mockUntypedRpc.mockRejectedValueOnce(new Error('network lost'));
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    first.unmount();
    reopenWith(copyQuote);
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Q-201' }));
    cleanup();
    reopenWith(copyQuote); // e.g. the rep chose Keep editing and stayed, then pressed Repeat again
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    expect(await screen.findByRole('button', { name: 'Copy Q-201' })).toBeInTheDocument();
    expect(mockUntypedRpc).toHaveBeenCalledTimes(1);
  });

  it('after a lost reply and a newer quote, Copy copies the newest quote with a fresh key (#4244 review)', async () => {
    mockUntypedRpc.mockRejectedValueOnce(new Error('network lost'));
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    const firstCall = mockUntypedRpc.mock.calls[0]?.[1] as { p_idempotency_key: string };
    first.unmount();
    reopenWith(copyQuote);
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy Q-201' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(2));
    const second = mockUntypedRpc.mock.calls[1]?.[1] as { p_source_quote_id: string; p_idempotency_key: string };
    expect(second.p_source_quote_id).toBe('quote-copy');
    expect(second.p_idempotency_key).not.toBe(firstCall.p_idempotency_key);
  });

  it('ignores the remembered source once that copy was confirmed elsewhere (#4212)', async () => {
    mockUntypedRpc.mockRejectedValueOnce(new Error('network lost'));
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    first.unmount();
    // Quotes' Duplicate confirmed the copy of quote-new, retiring its shared receipt code.
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = window.sessionStorage.key(i);
      if (k?.startsWith('crx:idem:v1:')) window.sessionStorage.removeItem(k);
    }
    reopenWith(copyQuote);
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(2));
    expect(mockUntypedRpc.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ p_source_quote_id: 'quote-copy' }));
    expect(screen.queryByRole('button', { name: 'Open Q-201' })).not.toBeInTheDocument();
  });

  it('after a plain server refusal saved nothing, a newer quote is copied without asking (#4244 review)', async () => {
    mockUntypedRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'refused' } });
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    first.unmount();
    reopenWith({ ...quotes[0], id: 'quote-b', quote_number: 'Q-202', status: 'draft', created_at: '2026-12-20T12:05:00Z' });
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(2));
    expect(mockUntypedRpc.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ p_source_quote_id: 'quote-b' }));
  });

  it('after a cut-off reply (no error code) and a newer quote, asks the rep instead of copying (#4244 review)', async () => {
    mockUntypedRpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'FetchError: Failed to fetch' } });
    const first = renderAt('/customers/customer-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledTimes(1));
    first.unmount();
    reopenWith({ ...quotes[0], id: 'quote-b', quote_number: 'Q-202', status: 'draft', created_at: '2026-12-20T12:05:00Z' });
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    expect(await screen.findByRole('button', { name: 'Copy Q-202' })).toBeInTheDocument();
    expect(mockUntypedRpc).toHaveBeenCalledTimes(1);
  });

  it('does not pull the rep back when the copy finishes after they left the customer (#4202)', async () => {
    let finish: (v: unknown) => void = () => {};
    mockUntypedRpc.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledWith('duplicate_quote', expect.anything()));

    fireEvent.click(screen.getByRole('button', { name: 'Schedule delivery' }));
    expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent('/deliveries/new?customer_id=customer-1');
    finish({ data: { quote_id: 'quote-copy' }, error: null });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent('/deliveries/new?customer_id=customer-1');
  });

  it('does not jump when the address already changed but the next page is still loading (#4202)', async () => {
    let finish: (v: unknown) => void = () => {};
    mockUntypedRpc.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(mockUntypedRpc).toHaveBeenCalledWith('duplicate_quote', expect.anything()));

    const before = window.location.href;
    window.history.pushState({}, '', '/deliveries/new'); // the browser address moves before the lazy page shows
    try {
      finish({ data: { quote_id: 'quote-copy' }, error: null });
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent('/customers/customer-1');
    } finally {
      window.history.replaceState({}, '', before);
    }
  });

  it('tells the below-cost prompt the rep has left, so a late refusal never prompts on the next screen (#4211)', async () => {
    approvalOptions.length = 0;
    mockUntypedRpc.mockImplementation(() => new Promise(() => {}));
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat last quote' }));
    await waitFor(() => expect(approvalOptions).toHaveLength(1));
    const isCurrent = approvalOptions[0]?.isCurrent;
    expect(isCurrent?.()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Schedule delivery' }));
    expect(isCurrent?.()).toBe(false);
  });

  it('hides Repeat last quote and New quote from a rep with Quotes turned off (#4242)', async () => {
    authProfile.denied_pages = ['quotes'];
    try {
      renderAt('/customers/customer-1');
      await screen.findByDisplayValue('Sales Farm');
      expect(screen.queryByRole('button', { name: 'Repeat last quote' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'New quote' })).not.toBeInTheDocument();
      expect(mockUntypedRpc).not.toHaveBeenCalledWith('duplicate_quote', expect.anything());
    } finally {
      authProfile.denied_pages = [];
    }
  });

  it('hides Repeat last quote when the customer has no quotes', async () => {
    mockFrom.mockImplementation((table: string) => (table === 'customers' ? query(customer) : query([])));
    renderAt('/customers/customer-1');
    await screen.findByDisplayValue('Sales Farm');
    expect(await screen.findByText('No quotes for this customer yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Repeat last quote' })).not.toBeInTheDocument();
  });

  it('keeps the new-customer form free of sales actions and sections', async () => {
    renderAt('/customers/new');
    await screen.findByRole('button', { name: 'Create Customer' });
    expect(screen.queryByRole('button', { name: 'New quote' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quotes' })).not.toBeInTheDocument();
    expect(mockFrom).not.toHaveBeenCalledWith('quotes');
    expect(mockFrom).not.toHaveBeenCalledWith('orders');
  });
});
