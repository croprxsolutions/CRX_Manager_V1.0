/**
 * Non-admins only see invoices they created or are the salesperson on (invoices RLS),
 * so the order's AR strip must never show a bare $0.00 that reads as "unbilled /
 * unpaid" when the office has in fact billed and collected it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

const { mockFrom, mockRole, mockToast } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRole: { current: 'admin' as string },
  // One stable toast: fetchOrder depends on it, so a new function per render
  // would re-run the load effect on every render.
  mockToast: vi.fn(),
}));

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  const methods = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq',
    'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains',
    'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
    'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv',
    'rollback', 'returns', 'textSearch', 'overlaps', 'abortSignal'];
  for (const m of methods) self[m] = method;
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', () => ({
  supabase: {
    from: (table: string) => mockFrom(table === 'invoices_postable' ? 'invoices' : table),
    rpc: vi.fn(() => Promise.resolve({ data: [], error: null })),
  },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  describePostInvoiceBlock: vi.fn(() => null),
  sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    profile: { id: 'user-1', role: mockRole.current, full_name: 'Test User' },
    role: mockRole.current,
  }),
}));

vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: vi.fn(), getKeyFor: () => 'test-idem-key', resetKeyFor: vi.fn() }),
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/emailService', () => ({ sendEmail: vi.fn(), buildEmailHtml: vi.fn(() => '') }));
vi.mock('../lib/dateUtils', () => ({ parseLocalDate: vi.fn((d: string) => new Date(d)) }));
vi.mock('../components/team/QuickTaskModal', () => ({ default: () => null }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));

// Live hides the sales tax and standing discount controls until commission ships (billingM4Enabled).
const billingM4 = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/billingFeatures', () => ({ billingM4Enabled: () => billingM4.on }));
import OrderDetail from './OrderDetail';
import { supabase } from '../lib/db';

const orderData = {
  id: 'ord-123', order_number: 'ORD-0099', status: 'fulfilled', customer_id: 'cust-1', row_version: 1,
  order_date: '2026-03-15', total_price: 500, order_name: 'Spring Order', notes: '',
  created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal',
};
const paidInvoice = {
  id: 'inv-1', order_id: 'ord-123', invoice_number: 'CS-0001', invoice_type: 'standard',
  status: 'paid', deleted_at: null, total_amount_cents: 50000, paid_amount_cents: 50000,
  prepay_applied_cents: 0, balance_cents: 0, write_off_cents: 0,
};

function renderWith(role: string, invoices: unknown[], status = orderData.status) {
  mockRole.current = role;
  mockFrom.mockImplementation((table: string) => {
    if (table === 'orders') return buildChain({ data: { ...orderData, status }, error: null });
    if (table === 'invoices') return buildChain({ data: invoices, error: null });
    return buildChain({ data: [], error: null });
  });
  return render(
    <MemoryRouter initialEntries={['/orders/ord-123']}>
      <Routes>
        <Route path="/orders/:id" element={<OrderDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('OrderDetail AR strip for non-admins', () => {
  beforeEach(() => vi.clearAllMocks());

  it('admin sees the full totals with no visibility note', async () => {
    renderWith('admin', [paidInvoice]);
    expect(await screen.findByText('Invoiced')).toBeInTheDocument();
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
    expect(screen.getByText('Profit · margin')).toBeInTheDocument();
    expect(screen.queryByText(/can't view any invoices/)).not.toBeInTheDocument();
    expect(screen.queryByText(/include only the invoices you created/)).not.toBeInTheDocument();
  });

  it('a rep who can see no invoices gets an office note instead of $0.00 tiles', async () => {
    renderWith('sales_rep', []);
    expect(await screen.findByText(/You can't view any invoices for this order. Ask the office whether it has been billed or paid./)).toBeInTheDocument();
    expect(screen.queryByText('Invoiced')).not.toBeInTheDocument();
    expect(screen.queryByText('Paid')).not.toBeInTheDocument();
    expect(screen.queryByText('Balance due')).not.toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.queryByText('Profit · margin')).not.toBeInTheDocument();
    // T1.3: taking a payment is the office's. A rep's menu has neither payment item.
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Create task' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /payment|prepay/i })).not.toBeInTheDocument();
  });

  it('a rep who can see some invoices gets the totals plus a partial-view note', async () => {
    renderWith('sales_rep', [paidInvoice]);
    expect(await screen.findByText('Invoiced')).toBeInTheDocument();
    expect(screen.queryByText('Profit · margin')).not.toBeInTheDocument();
    expect(screen.getByText(/include only the invoices you created or are the salesperson on/)).toBeInTheDocument();
    expect(screen.queryByText(/can't view any invoices/)).not.toBeInTheDocument();
  });
});

describe('OrderDetail More actions for a sales rep', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['confirmed', 'partially_fulfilled', 'fulfilled'])('a rep gets no cancel or void on a %s order', async (status) => {
    renderWith('sales_rep', [], status);
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Create task' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /payment|prepay/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Cancel order…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Cancel remaining quantity…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Void order…' })).not.toBeInTheDocument();
  });

  it('an admin on the same confirmed order does get Cancel order…', async () => {
    renderWith('admin', [], 'confirmed');
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Cancel order…' })).toBeInTheDocument();
  });
});

describe('OrderDetail draft invoice actions', () => {
  beforeEach(() => vi.clearAllMocks());

  // Consolidate drafts is retired (Taha 2026-11-11): each delivery bills on its own invoice, capped at what
  // it delivered, and invoice lines can't move between invoices (20260721), so the merge could only fail.
  it('offers Post all drafts but no Consolidate drafts on an order with two drafts', async () => {
    const draft = (n: number) => ({ ...paidInvoice, id: `inv-d${n}`, invoice_number: `CS-000${n}`, status: 'draft',
      paid_amount_cents: 0, balance_cents: 50000 });
    renderWith('admin', [draft(1), draft(2)]);
    expect(await screen.findByRole('button', { name: 'Post 2 drafts…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Consolidate drafts/ })).not.toBeInTheDocument();
  });

  // The page is reused across /orders/:id, so a Post drafts dialog opened on one sale must not stay open on the next.
  it('closes the Post drafts dialog when the page moves to another sale', async () => {
    let saleId = 'ord-123';
    const draft = (n: number) => ({ ...paidInvoice, id: `inv-${saleId}-${n}`, order_id: saleId, invoice_number: `CS-000${n}`,
      status: 'draft', paid_amount_cents: 0, balance_cents: 50000 });
    mockRole.current = 'admin';
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return buildChain({ data: { ...orderData, id: saleId, order_number: saleId === 'ord-123' ? 'ORD-0099' : 'ORD-0100' }, error: null });
      if (table === 'invoices') return buildChain({ data: [draft(1), draft(2)], error: null });
      return buildChain({ data: [], error: null });
    });
    let go: (to: string) => void = () => {};
    function GoTo() { go = useNavigate(); return null; }
    render(
      <MemoryRouter initialEntries={['/orders/ord-123']}>
        <GoTo />
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Post 2 drafts…' }));
    expect(screen.getByRole('dialog', { name: 'Post 2 drafts on this sale?' })).toBeInTheDocument();
    saleId = 'ord-456';
    act(() => go('/orders/ord-456'));
    expect(await screen.findByRole('heading', { level: 1, name: 'ORD-0100' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('OrderDetail sales tax box (billing plan M4a)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('on live (billing M4 off) there is no Billing card and no sales tax box', async () => {
    billingM4.on = false;
    try {
      renderWith('admin', []);
      expect(await screen.findByRole('heading', { name: 'Who pays' })).toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: /Charge sales tax/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Billing' })).not.toBeInTheDocument();
    } finally {
      billingM4.on = true;
    }
  });

  it('an admin ticks it and the sale is taxed through set_order_sales_tax', async () => {
    renderWith('admin', []);
    const box = await screen.findByRole('switch', { name: /Charge sales tax/ });
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    fireEvent.click(box);
    await waitFor(() => expect(vi.mocked(supabase.rpc)).toHaveBeenCalledWith('set_order_sales_tax', {
      p_order_id: 'ord-123', p_sales_tax: true, p_idempotency_key: 'test-idem-key',
    }));
  });

  it('on a sale not yet invoiced, says its new invoices will be taxed', async () => {
    (supabase.rpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: { order_id: 'ord-123', sales_tax: true, drafts_updated: 0 }, error: null });
    renderWith('admin', []);
    fireEvent.click(await screen.findByRole('switch', { name: /Charge sales tax/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', 'Sales tax on. New invoices for this sale will be taxed.'));
  });

  it('on a sale already posted, says the posted invoices keep their tax', async () => {
    (supabase.rpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: { order_id: 'ord-123', sales_tax: true, drafts_updated: 0 }, error: null });
    renderWith('admin', [{ ...paidInvoice, status: 'posted' }]);
    fireEvent.click(await screen.findByRole('switch', { name: /Charge sales tax/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', 'Sales tax on. New invoices for this sale will be taxed; posted invoices keep their tax.'));
  });

  it('a rep cannot change another rep\'s sale', async () => {
    renderWith('sales_rep', []);
    expect(await screen.findByRole('switch', { name: /Charge sales tax/ })).toBeDisabled();
  });

  // Settings is admin-only, so only an admin is pointed there.
  it.each([
    ['admin', 'Set in Settings › Billing. Posted invoices keep the tax they had.'],
    ['sales_rep', 'Posted invoices keep the tax they had.'],
  ])('the %s reads: %s', async (role, text) => {
    renderWith(role, []);
    await screen.findByRole('switch', { name: /Charge sales tax/ });
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
