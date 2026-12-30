/**
 * OrderDetail.test.tsx — Tests for the order detail page
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';

const {
  mockFrom, mockRpc, mockToast, mockNavigate,
  mockLogActivity, mockSanitizeError,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn().mockImplementation(() => Promise.resolve({ data: null, error: null })),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
  mockLogActivity: vi.fn(),
  mockSanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
}));
const authState = vi.hoisted(() => ({ id: 'user-1', role: 'admin', full_name: 'Test Admin' }));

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

function buildPendingChain(): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  const methods = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq',
    'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains',
    'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
    'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv',
    'rollback', 'returns', 'textSearch', 'overlaps', 'abortSignal'];
  for (const m of methods) self[m] = method;
  const promise = new Promise(() => {});
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', () => ({
  // The version-bearing reads use the invoices_postable view (20261022090000): same rows as invoices here.
  supabase: { from: (table: string) => mockFrom(table === 'invoices_postable' ? 'invoices' : table), rpc: mockRpc },
  supabaseUntyped: { from: (table: string) => mockFrom(table), rpc: mockRpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  describePostInvoiceBlock: vi.fn(() => null),
  sanitizeError: mockSanitizeError,
  // The payment dialogs read a refusal's code (none of these fakes carries one).
  rpcCodeDetail: vi.fn(() => null),
  hasRpcCode: vi.fn(() => false),
  RpcErrorCodes: {},
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { ...authState }, role: authState.role }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: vi.fn(), getKeyFor: () => 'test-idem-key', resetKeyFor: vi.fn() }),
}));

vi.mock('../lib/activityLogger', () => ({ logActivity: mockLogActivity }));
vi.mock('../lib/emailService', () => ({
  sendEmail: vi.fn(),
  buildEmailHtml: vi.fn(() => '<p>test</p>'),
}));
vi.mock('../lib/dateUtils', () => ({
  parseLocalDate: vi.fn((d: string) => new Date(d)),
  todayInBusinessTz: vi.fn(() => '2026-12-24'),
}));
vi.mock('../components/team/QuickTaskModal', () => ({ default: () => null }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));
vi.mock('../components/customers/CustomerSearchPicker', () => ({
  default: ({ onSelect, ariaLabel }: { onSelect: (c: { id: string; farm_name: string }) => void; ariaLabel: string }) => (
    <button type="button" aria-label={ariaLabel} onClick={() => onSelect({ id: 'cust-2', farm_name: 'Cedar Ridge Ag' })}>pick</button>
  ),
}));

import OrderDetail from './OrderDetail';
import { SalesRepDialog } from '../components/orders/SaleRep';
import { checkMutationResult } from '../lib/db';

// A query whose answer depends on what was asked (an insert, a delete or a read), decided when it is awaited.
function answerChain(answer: (calls: string[]) => { data: unknown; error: unknown }): Record<string, unknown> {
  const calls: string[] = [];
  const self: Record<string, unknown> = {};
  for (const m of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'is', 'not', 'or', 'order', 'limit', 'range', 'maybeSingle', 'single']) {
    self[m] = () => { calls.push(m); return self; };
  }
  self.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(() => answer(calls)).then(ok, bad);
  return self;
}

const shareOrder = {
  row_version: 1, id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
  order_date: '2026-03-15', total_price: 1333.2, notes: '', created_at: '2026-03-15T00:00:00Z',
};
const cedarShare = { id: 's1', order_id: 'ord-123', customer_id: 'cust-2', customer_name: 'Cedar Ridge Ag', split_percentage: 35, sort_order: 1 };

// The order with a saved card in `db.shares`: an insert adds Cedar Ridge Ag, a delete removes it.
function mockShareOrder(db: { shares: unknown[] }) {
  mockFrom.mockImplementation((table: string) => answerChain((calls) => {
    if (table === 'orders') return { data: shareOrder, error: null };
    if (table === 'customers' && calls.includes('maybeSingle')) return { data: { id: 'cust-1', farm_name: 'Maple Hollow Farms' }, error: null };
    if (table === 'order_shares') {
      if (calls.includes('insert')) { db.shares = [cedarShare]; return { data: [cedarShare], error: null }; }
      if (calls.includes('delete')) { db.shares = []; return { data: [cedarShare], error: null }; }
      return { data: db.shares, error: null };
    }
    return { data: [], error: null };
  }));
}

async function addCedarAt35() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add a payer' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bill split customer' }));
  fireEvent.change(screen.getByLabelText('Share'), { target: { value: '35' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add payer' }));
}

function renderOrderDetail(id = 'ord-123') {
  return render(
    <MemoryRouter initialEntries={[`/orders/${id}`]}>
      <Routes>
        <Route path="/orders/:id" element={<OrderDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('OrderDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation(() => buildChain({ data: [], error: null }));
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: null }));
  });

  it('shows loading skeleton while fetching', () => {
    mockFrom.mockImplementation(() => buildPendingChain());
    renderOrderDetail();
    const skeletons = document.querySelectorAll('.animate-pulse');
    expect(skeletons.length).toBeGreaterThan(0);
  });

  it('shows order not found for invalid ID', async () => {
    mockFrom.mockImplementation(() => buildChain({ data: null, error: null }));
    renderOrderDetail('bad-id');
    await waitFor(() => {
      expect(screen.getByText('Order not found')).toBeInTheDocument();
    });
  });

  it('renders order detail when data loads', async () => {
    const orderData = {
      row_version: 1,
      id: 'ord-123',
      order_number: 'ORD-0099',
      status: 'confirmed',
      customer_id: 'cust-1',
      order_date: '2026-03-15',
      total_cents: 50000,
      total_cost: 30000,
      total_price: 50000,
      total_profit: 20000,
      total_margin_pct: 40.0,
      order_name: 'Spring Order',
      notes: '',
      created_at: '2026-03-15T00:00:00Z',
      delivery_priority: 'normal',
      po_number: null,
    };

    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') {
        return buildChain({ data: orderData, error: null });
      }
      return buildChain({ data: [], error: null });
    });

    renderOrderDetail();
    await waitFor(() => {
      const matches = screen.getAllByText('ORD-0099');
      expect(matches.length).toBeGreaterThan(0);
    });
  });

  it('a posted return credit does not enable invoicing before delivery', async () => {
    const orderData = {
      row_version: 1,
      id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
      order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000,
      total_profit: 20000, total_margin_pct: 40.0, order_name: 'Spring Order', notes: '',
      created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal', po_number: null,
    };
    const returnCredit = {
      id: 'credit-1', order_id: 'ord-123', invoice_number: 'CM-0001',
      invoice_type: 'credit_memo', status: 'posted', deleted_at: null,
      total_amount_cents: -15000, paid_amount_cents: 0, prepay_applied_cents: 0,
      balance_cents: -15000, write_off_cents: 0,
    };
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return buildChain({ data: orderData, error: null });
      if (table === 'invoices') return buildChain({ data: [returnCredit], error: null });
      return buildChain({ data: [], error: null });
    });

    renderOrderDetail();

    expect((await screen.findAllByRole('link', { name: /CM-0001/ })).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Create.*Invoice/i })).not.toBeInTheDocument();
  });

  it('#67: shows a plain Cancel Order action on a confirmed order, not the old dead-option Change Status dropdown', async () => {
    const orderData = {
      row_version: 1,
      id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
      order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000,
      total_profit: 20000, total_margin_pct: 40.0, order_name: 'Spring Order', notes: '',
      created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal', po_number: null,
    };
    mockFrom.mockImplementation((table: string) =>
      table === 'orders' ? buildChain({ data: orderData, error: null }) : buildChain({ data: [], error: null }),
    );
    renderOrderDetail();
    // The only manual status transition the handler allows is → cancelled, so #67
    // replaced the dropdown (whose fulfilled/partially_fulfilled options always
    // errored) with one honest Cancel Order action.
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Cancel order…' })).toBeInTheDocument();
    expect(screen.queryByText('Change Status')).not.toBeInTheDocument();
  });

  it('refreshes without duplicate side effects when cancellation returns no new-success marker', async () => {
    let orderReads = 0;
    const orderData = {
      row_version: 1,
      id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
      order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000,
      total_profit: 20000, total_margin_pct: 40.0, order_name: 'Spring Order', notes: '',
      created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal', po_number: null,
    };
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') {
        orderReads += 1;
        return buildChain({ data: orderData, error: null });
      }
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation((rpcName: string) => Promise.resolve(
      rpcName === 'cancel_order_with_notice'
        ? {
            data: {
              mode: 'full_cancel',
              status: 'cancelled',
              holds_released: 0,
              commissions_cancelled: 0,
              draft_invoices_cancelled: 0,
              posted_invoices_flagged: 0,
              paid_commissions_flagged: 0,
            },
            error: null,
          }
        : { data: null, error: null },
    ));

    renderOrderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel order…' }));
    expect(await screen.findByRole('heading', { name: 'Cancel this order?' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Order' }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('cancel_order_with_notice', {
      p_order_id: 'ord-123',
      p_performed_by: 'user-1',
      p_idempotency_key: 'test-idem-key',
    }));
    await waitFor(() => {
      expect(orderReads).toBeGreaterThanOrEqual(2);
      expect(mockLogActivity).not.toHaveBeenCalled();
    });
  });

  it('labels a partially fulfilled order as Cancel Remaining Quantity and explains the short-close behavior', async () => {
    const orderData = {
      row_version: 1,
      id: 'ord-123', order_number: 'ORD-0099', status: 'partially_fulfilled', customer_id: 'cust-1',
      order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000,
      total_profit: 20000, total_margin_pct: 40.0, order_name: 'Spring Order', notes: '',
      created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal', po_number: null,
    };
    mockFrom.mockImplementation((table: string) =>
      table === 'orders' ? buildChain({ data: orderData, error: null }) : buildChain({ data: [], error: null }),
    );
    mockRpc.mockImplementation((rpcName: string) => Promise.resolve(
      rpcName === 'cancel_order_with_notice'
        ? {
            data: {
              success: true,
              mode: 'remainder_closed',
              status: 'fulfilled',
              released_quantity: 6,
              holds_released: 0,
              commissions_cancelled: 0,
              commissions_recomputed: 1,
              draft_invoices_cancelled: 0,
              posted_invoices_flagged: 0,
              paid_commissions_flagged: 0,
            },
            error: null,
          }
        : { data: null, error: null },
    ));

    renderOrderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel remaining quantity…' }));

    expect(await screen.findByRole('heading', { name: 'Cancel the rest of this order?' })).toBeInTheDocument();
    expect(screen.getByText(/Completed deliveries and their invoices stay intact/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remaining' }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('cancel_order_with_notice', {
      p_order_id: 'ord-123',
      p_performed_by: 'user-1',
      p_idempotency_key: 'test-idem-key',
    }));
    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        'success',
        expect.stringContaining('Remaining quantity cancelled; delivered quantity kept as fulfilled.'),
      );
      expect(mockLogActivity).not.toHaveBeenCalled();
    });
  });

  it('posts split draft invoices through one atomic group RPC', async () => {
    const orderData = {
      row_version: 1,
      id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
      order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000,
      total_profit: 20000, total_margin_pct: 40, order_name: 'Spring Order', notes: '',
      created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal', po_number: null,
    };
    const splitDrafts = [
      {
        id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: 'group-1', invoice_post_version: 'v1:inv-1',
        status: 'draft', invoice_type: 'chemical_sale', invoice_date: '2026-03-15',
        due_date: null, total_amount_cents: 25000, balance_cents: 25000,
      },
      {
        id: 'inv-2', invoice_number: 'INV-2', invoice_group_id: 'group-1', invoice_post_version: 'v1:inv-2',
        status: 'draft', invoice_type: 'chemical_sale', invoice_date: '2026-03-15',
        due_date: null, total_amount_cents: 25000, balance_cents: 25000,
      },
    ];
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return buildChain({ data: orderData, error: null });
      if (table === 'invoices') return buildChain({ data: splitDrafts, error: null });
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockResolvedValue({
      data: { posted_invoice_ids: ['inv-1', 'inv-2'], member_count: 2 },
      error: null,
    });

    renderOrderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Post 2 drafts…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post 2 drafts' }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith(
      'post_invoice_group',
      expect.objectContaining({
        p_invoice_group_id: 'group-1',
        p_performed_by: 'user-1',
        // Every member the page loaded, with the version it loaded.
        p_expected_versions: { 'inv-1': 'v1:inv-1', 'inv-2': 'v1:inv-2' },
      }),
    ));
    expect(mockRpc.mock.calls.some(([name]) => name === 'post_invoice')).toBe(false);
  });

  it('sanitizes an internal contention token when posting draft invoices', async () => {
    const orderData = {
      row_version: 1,
      id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
      order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000,
      total_profit: 20000, total_margin_pct: 40, order_name: 'Spring Order', notes: '',
      created_at: '2026-03-15T00:00:00Z', delivery_priority: 'normal', po_number: null,
    };
    const splitDrafts = [{
      id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: 'group-1', invoice_post_version: 'v1:inv-1',
      status: 'draft', invoice_type: 'chemical_sale', invoice_date: '2026-03-15',
      due_date: null, total_amount_cents: 25000, balance_cents: 25000,
    }];
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return buildChain({ data: orderData, error: null });
      if (table === 'invoices') return buildChain({ data: splitDrafts, error: null });
      return buildChain({ data: [], error: null });
    });
    const contention = { message: 'RETURN_CREDIT_SOURCE_CONCURRENT' };
    mockRpc.mockResolvedValue({ data: null, error: contention });

    renderOrderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Post 1 draft…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post 1 draft' }));

    await waitFor(() => expect(mockSanitizeError).toHaveBeenCalledWith(contention));
    expect(mockToast).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('Wait a moment and try again'),
    );
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.stringContaining('RETURN_CREDIT_SOURCE_CONCURRENT'));
  });

  it('an added payer shows without a reload', async () => {
    const db = { shares: [] as unknown[] };
    mockShareOrder(db);
    renderOrderDetail();
    await addCedarAt35();
    expect(await screen.findByRole('button', { name: 'Remove Cedar Ridge Ag' })).toBeInTheDocument();
    expect(screen.getByText('2 payers · 100%')).toBeInTheDocument();
  });

  // Staging (13 Nov): the share was saved but the card showed it only after a reload. A reply that fails after the
  // row is written (a 500 or a dropped connection) skipped the reload, so the card kept the list from before.
  it('an added payer shows even when the save reply fails after the row is written', async () => {
    const db = { shares: [] as unknown[] };
    mockShareOrder(db);
    vi.mocked(checkMutationResult).mockImplementationOnce(() => { throw new Error('upstream 500'); });
    renderOrderDetail();
    await addCedarAt35();
    expect(await screen.findByRole('button', { name: 'Remove Cedar Ridge Ag' })).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith('error', 'upstream 500');
  });

  it('a removed payer goes without a reload, even when the reply fails after the row is deleted', async () => {
    const db = { shares: [cedarShare] as unknown[] };
    mockShareOrder(db);
    vi.mocked(checkMutationResult).mockImplementationOnce(() => { throw new Error('upstream 500'); });
    renderOrderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Cedar Ridge Ag' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove payer' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Cedar Ridge Ag' })).not.toBeInTheDocument());
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === 'Maple Hollow Farms pays 100%')).toBeInTheDocument();
  });

  describe('sale page layout', () => {
    const saleOrder = {
      row_version: 1, id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
      order_date: '2026-03-15', total_price: 500, total_profit: 200, total_margin_pct: 40, order_name: null,
      notes: '', created_at: '2026-03-15T00:00:00Z', customer_po_number: '4471', salesman_id: 'rep-9', is_planned: false,
    };
    function mockSale(over: { order?: object; customer?: object; invoices?: unknown[]; taxRate?: unknown } = {}) {
      mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') return buildChain({ data: { ...saleOrder, ...over.order }, error: null });
        if (table === 'customers') return buildChain({ data: { id: 'cust-1', farm_name: 'Maple Hollow Farms', ...over.customer }, error: null });
        if (table === 'invoices') return buildChain({ data: over.invoices ?? [], error: null });
        if (table === 'profile_public_view') return buildChain({ data: [{ id: 'rep-9', full_name: 'Test Rep' }, { id: 'rep-2', full_name: 'Test Rep Two' }], error: null });
        if (table === 'app_settings') return buildChain(over.taxRate === undefined ? { data: { setting_value: '6.25' }, error: null } : over.taxRate as { data: unknown; error: unknown });
        return buildChain({ data: [], error: null });
      });
    }

    it('names the order once, as the page heading, with who and when under it', async () => {
      mockSale();
      renderOrderDetail();
      const h1 = await screen.findByRole('heading', { level: 1, name: 'ORD-0099' });
      expect(h1).toBeInTheDocument();
      expect(screen.getAllByRole('heading', { name: 'ORD-0099' })).toHaveLength(1);
      expect(await screen.findByText(/Maple Hollow Farms · PO 4471 · Ordered /)).toBeInTheDocument();
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      expect(screen.getByText('Confirmed')).toBeInTheDocument();
    });

    // Week 4 item 5 screens (design approved 18 Nov), on #2771's set_order_salesman(order, rep, row_version, key).
    const repLine = (text: string) => screen.findByText((_, el) => el?.tagName === 'SPAN' && el.textContent === text);
    const draftInvoice = { id: 'inv-8', invoice_number: 'CS-2026-0098', status: 'draft', invoice_type: 'chemical_sale', invoice_date: '2026-03-15', due_date: null, total_amount_cents: 50000, balance_cents: 50000 };
    async function pickRepTwo() {
      fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Change sales rep' });
      fireEvent.click(await within(dialog).findByRole('button', { name: /Sales rep/ }));
      fireEvent.click(await screen.findByRole('option', { name: 'Test Rep Two' }));
      return dialog;
    }

    it('an admin changes the rep with the row_version the page loaded; the page reloads and shows the new rep', async () => {
      const live = { salesman_id: 'rep-9', row_version: 4 };
      mockSale({ order: live });
      mockRpc.mockImplementation((name: string) => {
        if (name !== 'set_order_salesman') return Promise.resolve({ data: null, error: null });
        Object.assign(live, { salesman_id: 'rep-2', row_version: 5 });
        return Promise.resolve({ data: { order_id: 'ord-123', salesman_id: 'rep-2', changed: true, row_version: 5 }, error: null });
      });
      renderOrderDetail();
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      const dialog = await pickRepTwo();
      expect(dialog).toHaveTextContent('Was Test Rep.');
      expect(dialog).toHaveTextContent('ORD-0099 · Maple Hollow Farms');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Change rep' }));
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('set_order_salesman', {
        p_order_id: 'ord-123', p_salesman_id: 'rep-2', p_expected_row_version: 4, p_idempotency_key: expect.any(String),
      }));
      expect(await repLine('Sales rep: Test Rep Two')).toBeInTheDocument();
      expect(mockToast).toHaveBeenCalledWith('success', 'Sales rep changed to Test Rep Two.');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    });

    it('a stale screen is refused: the dialog says to reload and stays open, the rep is unchanged', async () => {
      mockSale();
      mockRpc.mockImplementation((name: string) => Promise.resolve(name === 'set_order_salesman'
        ? { data: null, error: { message: 'ORDER_REP_STALE: this sale changed since you opened it. Reload it, then change the rep' } }
        : { data: null, error: null }));
      renderOrderDetail();
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      const dialog = await pickRepTwo();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Change rep' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('This sale changed since you opened it. Reload it, then change the rep');
      expect(screen.getByRole('alertdialog', { name: 'Change sales rep' })).toBeInTheDocument();
      expect(mockToast).not.toHaveBeenCalledWith('success', expect.stringContaining('Sales rep'));
    });

    // Sol screens r1 MED 3: a reply that lands after the route moved to another sale doesn't touch that page.
    it('a rep change answered after moving to another sale shows nothing on the new one', async () => {
      mockSale();
      let answer: (v: unknown) => void = () => {};
      mockRpc.mockImplementation((name: string) => (name === 'set_order_salesman'
        ? new Promise((resolve) => { answer = resolve; })
        : Promise.resolve({ data: null, error: null })));
      render(
        <MemoryRouter initialEntries={['/orders/ord-123']}>
          <Link to="/orders/ord-456">Next sale</Link>
          <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
        </MemoryRouter>,
      );
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      const dialog = await pickRepTwo();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Change rep' }));
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('set_order_salesman', expect.anything()));
      fireEvent.click(screen.getByRole('link', { name: 'Next sale' }));
      answer({ data: { order_id: 'ord-123', salesman_id: 'rep-2', changed: true, row_version: 5 }, error: null });
      await new Promise((r) => setTimeout(r, 50));
      expect(mockToast).not.toHaveBeenCalledWith('success', expect.stringContaining('Sales rep'));
    });

    // Sol screens r1 MED 4: Save sends the version the pick was made on, not a newer one loaded under the dialog.
    it('the dialog sends the row_version the pick was made on', async () => {
      mockSale();
      mockRpc.mockResolvedValue({ data: null, error: { message: 'ORDER_REP_STALE: this sale changed since you opened it. Reload it, then change the rep' } });
      const props = { open: true, orderId: 'ord-123', orderLabel: 'ORD-0099', currentId: 'rep-9', currentName: 'Test Rep', hasDrafts: false, onClose: vi.fn(), onSaved: vi.fn() };
      const { rerender } = render(<SalesRepDialog {...props} rowVersion={7} />);
      const dialog = await screen.findByRole('alertdialog', { name: 'Change sales rep' });
      fireEvent.click(await within(dialog).findByRole('button', { name: /Sales rep/ }));
      fireEvent.click(await screen.findByRole('option', { name: 'Test Rep Two' }));
      rerender(<SalesRepDialog {...props} rowVersion={8} />);
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Change rep' }));
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('set_order_salesman', expect.objectContaining({ p_expected_row_version: 7 })));
    });

    // Sol screens r2 MED 6 / 7: a pick made with no known version stays unversioned; a refresh that changes the
    // current rep keeps the pick (the database then refuses the stale version).
    it('a pick with no known version is refused as stale, and a refresh with a new current rep keeps the pick', async () => {
      mockSale();
      mockRpc.mockResolvedValue({ data: null, error: { message: 'ORDER_REP_STALE: this sale changed since you opened it. Reload it, then change the rep' } });
      const props = { open: true, orderId: 'ord-123', orderLabel: 'ORD-0099', currentName: 'Test Rep', hasDrafts: false, onClose: vi.fn(), onSaved: vi.fn() };
      const { rerender } = render(<SalesRepDialog {...props} currentId="rep-9" rowVersion={null} />);
      const dialog = await screen.findByRole('alertdialog', { name: 'Change sales rep' });
      fireEvent.click(await within(dialog).findByRole('button', { name: /Sales rep/ }));
      fireEvent.click(await screen.findByRole('option', { name: 'Test Rep Two' }));
      rerender(<SalesRepDialog {...props} currentId={null} rowVersion={8} />);
      expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Sales rep/ })).toHaveTextContent('Test Rep Two');
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Change rep' }));
      expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toHaveTextContent(/Reload/);
      expect(mockRpc).not.toHaveBeenCalledWith('set_order_salesman', expect.anything());
    });

    it('a sale with an open draft invoice says to void the drafts first and offers no save', async () => {
      mockSale({ invoices: [draftInvoice] });
      renderOrderDetail();
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Change' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Change sales rep' });
      expect(within(dialog).getByRole('alert')).toHaveTextContent("Void this sale's draft invoices first, then change the rep.");
      expect(within(dialog).getByRole('button', { name: 'Change rep' })).toBeDisabled();
    });

    it('a billed sale shows its rep read-only (Taha: the rep changes only before billing)', async () => {
      mockSale({ invoices: [{ ...draftInvoice, id: 'inv-9', status: 'posted' }] });
      renderOrderDetail();
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    });

    it('a sale with no rep shows "No sales rep" and an admin can set one', async () => {
      mockSale({ order: { salesman_id: null } });
      renderOrderDetail();
      expect(await screen.findByText('No sales rep')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Set rep' })).toBeInTheDocument();
    });

    it('a cancelled sale shows its rep with no Change', async () => {
      mockSale({ order: { status: 'cancelled' } });
      renderOrderDetail();
      expect(await repLine('Sales rep: Test Rep')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    });

    it.each([
      ['sales_rep', 'rep-9', 'Sales rep: You'],
      ['office', 'office-1', 'Sales rep: Test Rep'],
    ])('a %s sees the rep read-only (set_order_salesman is admin-only)', async (role, id, text) => {
      Object.assign(authState, { role, id, full_name: 'Someone' });
      try {
        mockSale();
        renderOrderDetail();
        expect(await repLine(text)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
      } finally {
        Object.assign(authState, { role: 'admin', id: 'user-1', full_name: 'Test Admin' });
      }
    });

    it('Print opens a menu with the order summary and pick list', async () => {
      mockSale();
      renderOrderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
      expect(screen.getByRole('menuitem', { name: 'Order summary PDF' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Pick list PDF' })).toBeInTheDocument();
    });

    // T1.3: the order's payments, as get_order_deposit_summary returns them (whole cents).
    const deposits = (over: object = {}) => ({
      order_id: 'ord-123', order_number: 'ORD-0099', order_total_cents: 50000, order_state: 'open', order_open: true,
      held_cents: 20000, paid_other_cents: 0, balance_cents: 30000, free_prepay_cents: 125000,
      entries: [{
        date: '2026-03-16', kind: 'hold', reason: 'check_taken', amount_cents: 20000, reference: '1001', note: null,
        prepay_credit_id: 'credit-1', source_kind: 'check', payment_method: 'check', credit_amount_cents: 20000, still_held_cents: 20000,
      }],
      ...over,
    });
    const mockDeposits = (over: object = {}) => mockRpc.mockImplementation((name: string) => Promise.resolve(
      name === 'get_order_deposit_summary' ? { data: deposits(over), error: null } : { data: null, error: null }));

    it('More actions holds Create task, Take payment, Use customer prepay and, for an admin, a red Cancel order', async () => {
      mockSale();
      mockDeposits();
      renderOrderDetail();
      await screen.findByText('Check taken');
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      expect(screen.getByRole('menuitem', { name: 'Create task' })).toBeInTheDocument();
      const cancel = screen.getByRole('menuitem', { name: 'Cancel order…' });
      expect(cancel.className).toMatch(/text-red/);
      // The old "Record payment" only opened the Payments page.
      expect(screen.queryByRole('menuitem', { name: /Record payment/ })).not.toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Take payment/ })).toHaveTextContent('A check for this order');
      const usePrepay = screen.getByRole('menuitem', { name: /Use customer prepay/ });
      expect(usePrepay).toHaveTextContent('$1,250.00 available');
      fireEvent.click(usePrepay);
      const dialog = await screen.findByRole('dialog', { name: 'Use customer prepay' });
      expect(dialog).toHaveTextContent('ORD-0099 · Maple Hollow Farms');
      // The smaller of the free prepay and what is still to collect.
      expect(within(dialog).getByLabelText(/^Amount/)).toHaveValue('300.00');
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('an office user gets the two payment items; with no free prepay, Use customer prepay says why', async () => {
      Object.assign(authState, { role: 'office' });
      try {
        mockSale();
        mockDeposits({ free_prepay_cents: 0 });
        renderOrderDetail();
        await screen.findByText('Check taken');
        fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
        expect(screen.getByRole('menuitem', { name: /Take payment/ })).not.toHaveAttribute('aria-disabled', 'true');
        const usePrepay = screen.getByRole('menuitem', { name: /Use customer prepay/ });
        expect(usePrepay).toHaveAttribute('aria-disabled', 'true');
        expect(usePrepay).toHaveTextContent('No customer prepay available');
        expect(screen.queryByRole('button', { name: /^Release/ })).not.toBeInTheDocument();
      } finally {
        Object.assign(authState, { role: 'admin' });
      }
    });

    it('shows the Deposit held tile and the payments panel under the money summary', async () => {
      mockSale();
      mockDeposits();
      renderOrderDetail();
      const panel = await screen.findByRole('region', { name: 'Payments on this order' });
      expect(await within(panel).findByText('Still to collect')).toBeInTheDocument();
      expect(within(panel).getByText('Held for this order').nextSibling).toHaveTextContent('$200.00');
      expect(within(panel).getByText('To apply held money to an invoice, release it to customer prepay, then apply prepay to the invoice.')).toBeInTheDocument();
      const money = screen.getByRole('region', { name: 'Money summary' });
      expect(within(money).getByText('Deposit held').nextSibling).toHaveTextContent('$200.00');
      expect(mockRpc).toHaveBeenCalledWith('get_order_deposit_summary', { p_order_id: 'ord-123' });
      // An admin can release what is still held on the check.
      expect(within(panel).getByRole('button', { name: 'Release Check 1001' })).toBeInTheDocument();
    });

    it('closing a payment dialog opened from More actions puts focus back on More actions', async () => {
      mockSale();
      mockDeposits();
      renderOrderDetail();
      await screen.findByText('Check taken');
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Use customer prepay/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Use customer prepay' });
      // Wherever focus is by now (the menu item it came from is gone), closing must hand it back to the menu's button.
      within(dialog).getByLabelText(/^Amount/).focus();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus();
    });

    it('a payment dialog left open on one order is gone on the next, and does not reopen on the way back', async () => {
      mockSale();
      mockDeposits();
      render(
        <MemoryRouter initialEntries={['/orders/ord-123']}>
          <Link to="/orders/ord-456">Next sale</Link>
          <Link to="/orders/ord-123">First sale</Link>
          <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
        </MemoryRouter>,
      );
      await screen.findByText('Check taken');
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Use customer prepay/ }));
      await screen.findByRole('dialog', { name: 'Use customer prepay' });
      fireEvent.click(screen.getByRole('link', { name: 'Next sale' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      fireEvent.click(screen.getByRole('link', { name: 'First sale' }));
      await screen.findByText('Check taken');
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('opening a payment dialog reads the figures again: it opens on what the database says now, and sends nothing until that read is in', async () => {
      mockSale();
      let answer!: (v: unknown) => void;
      let reads = 0;
      mockRpc.mockImplementation((name: string) => {
        if (name !== 'get_order_deposit_summary') return Promise.resolve({ data: null, error: null });
        reads += 1;
        // Another clerk was paid $200.00 meanwhile: the second read says $100.00 is still to collect.
        return reads === 1 ? Promise.resolve({ data: deposits(), error: null }) : new Promise((resolve) => { answer = resolve; });
      });
      renderOrderDetail();
      const panel = await screen.findByRole('region', { name: 'Payments on this order' });
      fireEvent.click(await within(panel).findByRole('button', { name: 'Take payment' }));
      const dialog = await screen.findByRole('dialog', { name: 'Take payment' });
      expect(reads).toBe(2);
      fireEvent.change(within(dialog).getByLabelText(/^Check number/), { target: { value: '1001' } });
      const take = within(dialog).getByRole('button', { name: 'Take $300.00' });
      expect(take).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(take);
      expect(mockRpc).not.toHaveBeenCalledWith('take_order_payment', expect.anything());
      answer({ data: deposits({ held_cents: 40000, balance_cents: 10000 }), error: null });
      expect(await within(dialog).findByRole('button', { name: 'Take $100.00' })).not.toHaveAttribute('aria-disabled');
      expect((within(dialog).getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('100.00');
    });

    it('a move that got no answer stays held when the page reloads the order: after "Try again" the panel and every dialog still show it', async () => {
      mockSale();
      mockRpc.mockImplementation((name: string) => (name === 'get_order_deposit_summary' ? Promise.resolve({ data: deposits(), error: null })
        : name === 'move_prepay_to_order' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ data: null, error: null })));
      renderOrderDetail();
      const panel = await screen.findByRole('region', { name: 'Payments on this order' });
      fireEvent.click(await within(panel).findByRole('button', { name: 'Use customer prepay' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Move $300.00 to this order' }));
      await screen.findByText('Your last move of $300.00 got no answer. Find out what happened before entering another.');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      // Another action on the page reloads the order, and that read fails: the page shows its load failure instead.
      mockFrom.mockImplementation(() => buildChain({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }));
      fireEvent.click(await screen.findByRole('button', { name: /Edit order/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/ }));
      const retry = await screen.findByRole('button', { name: /Try again/ });
      mockSale();
      fireEvent.click(retry);
      const back = await screen.findByRole('region', { name: 'Payments on this order' });
      expect(await within(back).findByText('A move of $300.00 got no answer.')).toBeInTheDocument();
      fireEvent.click(within(back).getByRole('button', { name: 'Use customer prepay' }));
      expect(await screen.findByRole('dialog', { name: 'Use customer prepay' })).toHaveTextContent('Your last move of $300.00 got no answer.');
      expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
      // Sent again, it goes under the key of the first try, so the database can answer the one move.
      fireEvent.click(screen.getByRole('button', { name: 'Send the same move again' }));
      await waitFor(() => expect(mockRpc.mock.calls.filter(([n]) => n === 'move_prepay_to_order')).toHaveLength(2));
      const keys = mockRpc.mock.calls.filter(([n]) => n === 'move_prepay_to_order').map(([, a]) => (a as { p_idempotency_key: string }).p_idempotency_key);
      expect(keys[1]).toBe(keys[0]);
    });

    it("a save answered after its order was left starts no new read of the page: it would cancel the next order's own read", async () => {
      mockSale();
      let answer!: (v: unknown) => void;
      mockRpc.mockImplementation((name: string) => (name === 'get_order_deposit_summary' ? Promise.resolve({ data: deposits(), error: null })
        : name === 'move_prepay_to_order' ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve({ data: null, error: null })));
      render(
        <MemoryRouter initialEntries={['/orders/ord-123']}>
          <Link to="/orders/ord-456">Next sale</Link>
          <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
        </MemoryRouter>,
      );
      const panel = await screen.findByRole('region', { name: 'Payments on this order' });
      fireEvent.click(await within(panel).findByRole('button', { name: 'Use customer prepay' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Move $300.00 to this order' }));
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('move_prepay_to_order', expect.anything()));
      // Browser Back to another sale while the save is still out.
      fireEvent.click(screen.getByRole('link', { name: 'Next sale' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await new Promise((r) => setTimeout(r, 50));
      const reads = mockFrom.mock.calls.length;
      const summaryReads = mockRpc.mock.calls.filter(([name]) => name === 'get_order_deposit_summary').length;
      answer({ data: { moved_cents: 30000, order_summary: deposits({ held_cents: 50000, balance_cents: 0 }) }, error: null });
      await new Promise((r) => setTimeout(r, 50));
      // Nor does it say it saved on this order.
      expect(mockToast).not.toHaveBeenCalledWith('success', 'Moved $300.00 of customer prepay to ORD-0099');
      expect(mockFrom.mock.calls.length).toBe(reads);
      expect(mockRpc.mock.calls.filter(([name]) => name === 'get_order_deposit_summary')).toHaveLength(summaryReads);
    });

    it('with the products covered and an invoice still owing, both payment places say where freight and tax are paid', async () => {
      mockSale({ invoices: [{ ...draftInvoice, id: 'inv-9', status: 'posted', balance_cents: 3000 }] });
      mockDeposits({ held_cents: 50000, balance_cents: 0 });
      renderOrderDetail();
      const panel = await screen.findByRole('region', { name: 'Payments on this order' });
      // What is held pays nothing until it is released and applied: the reason says so, and both places agree.
      const covered = "This order can't hold more. To pay an invoice with held money, release it to customer prepay, then apply it.";
      expect(await within(panel).findByRole('button', { name: 'Use customer prepay' })).toHaveAccessibleDescription(covered);
      expect(screen.queryByText(/Paid in full/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      expect(screen.getByRole('menuitem', { name: /Use customer prepay/ })).toHaveTextContent(covered);
    });

    it('a closed order offers no Take payment or Use customer prepay, in the panel or in More actions; it says where payments go', async () => {
      mockSale({ order: { status: 'fulfilled' }, invoices: [{ ...draftInvoice, id: 'inv-9', status: 'posted', balance_cents: 20000 }] });
      mockDeposits({ order_state: 'closed', order_open: false, balance_cents: 0 });
      renderOrderDetail();
      const panel = await screen.findByRole('region', { name: 'Payments on this order' });
      expect(await within(panel).findByText('This order is closed. Record payments on its invoice.')).toBeInTheDocument();
      expect(within(panel).getByText('$200.00 still held on this closed order: release it.')).toBeInTheDocument();
      expect(within(panel).queryByRole('button', { name: 'Take payment' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      expect(screen.queryByRole('menuitem', { name: /Take payment/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: /Use customer prepay/ })).not.toBeInTheDocument();
    });

    it('a fulfilled order offers a red Void order to an admin, and no Schedule delivery', async () => {
      mockSale({ order: { status: 'fulfilled' } });
      renderOrderDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
      expect(screen.getByRole('menuitem', { name: 'Void order…' }).className).toMatch(/text-red/);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Void order…' }));
      expect(await screen.findByRole('heading', { name: 'Void this order?' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Cancel order…' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Schedule delivery/i })).not.toBeInTheDocument();
    });

    it('shows one money summary with profit for an admin', async () => {
      mockSale();
      renderOrderDetail();
      expect(await screen.findByText('Sale total')).toBeInTheDocument();
      expect(screen.getByText('Profit · margin')).toBeInTheDocument();
      expect(screen.getByText('Balance due')).toBeInTheDocument();
    });

    it('with no invoices yet, the Invoices card says when they are made', async () => {
      mockSale();
      renderOrderDetail();
      expect(await screen.findByText('No invoices yet. Product invoices are made after delivery. Record advance payments as prepay.')).toBeInTheDocument();
      expect(screen.queryByText(/Product invoices are created after delivery/)).not.toBeInTheDocument();
    });

    it('leaves voided invoices out of the Balance due note', async () => {
      const inv = (n: number, status: string) => ({
        id: `inv-${n}`, invoice_number: `INV-${n}`, invoice_group_id: null, invoice_post_version: `v1:inv-${n}`, customer_id: 'cust-1',
        status, invoice_type: 'chemical_sale', total_amount_cents: 25000, paid_amount_cents: 0, prepay_applied_cents: 0, balance_cents: 25000,
      });
      mockSale({ invoices: [inv(1, 'draft'), inv(2, 'voided')] });
      renderOrderDetail();
      expect(await screen.findByText('1 invoice, a draft')).toBeInTheDocument();
    });

    it('asks before posting all drafts, then posts them', async () => {
      const draft = (n: number) => ({
        id: `inv-${n}`, invoice_number: `INV-${n}`, invoice_group_id: null, invoice_post_version: `v1:inv-${n}`, customer_id: 'cust-1',
        status: 'draft', invoice_type: 'chemical_sale', total_amount_cents: 25000, paid_amount_cents: 0, prepay_applied_cents: 0, balance_cents: 25000,
      });
      mockSale({ invoices: [draft(1), draft(2)] });
      renderOrderDetail();
      expect(await screen.findByText('2 invoices, both drafts')).toBeInTheDocument();
      fireEvent.click(await screen.findByRole('button', { name: 'Post 2 drafts…' }));
      expect(mockRpc.mock.calls.some(([name]) => name === 'post_invoice')).toBe(false);
      expect(screen.getByRole('dialog', { name: 'Post 2 drafts on this sale?' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Post 2 drafts' }));
      await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'post_invoice')).toHaveLength(2));
    });

    it('the Billing card shows the tax rate from Settings and the customer\'s standing discount', async () => {
      mockSale({ customer: { standing_discount_pct: 3 } });
      renderOrderDetail();
      expect(await screen.findByText('6.25%, set in Settings › Billing. Posted invoices keep the tax they had.')).toBeInTheDocument();
      expect(screen.getByText('Standing discount 3%')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Customer' })).toHaveAttribute('href', '/customers/cust-1');
    });

    it('a tax rate that fails to load is left out, and no discount row shows without one', async () => {
      mockSale({ taxRate: { data: null, error: { message: 'denied' } } });
      renderOrderDetail();
      expect(await screen.findByText('Set in Settings › Billing. Posted invoices keep the tax they had.')).toBeInTheDocument();
      expect(screen.queryByText(/Standing discount/)).not.toBeInTheDocument();
    });

    it.each([
      [999, '99% delivered'],
      [1000, 'All delivered'],
    ])('with %i of 1,000 units delivered the Products header reads %s', async (delivered, label) => {
      const line = { id: 'l1', order_id: 'ord-123', product_name: 'Glyphosate', total_units_needed: 1000, quantity_delivered: delivered,
        price_per_unit: 1, total_price: 1000, section_name: null };
      mockFrom.mockImplementation((table: string) => answerChain((calls) => {
        if (table === 'orders') return { data: saleOrder, error: null };
        if (table === 'customers' && calls.includes('maybeSingle')) return { data: { id: 'cust-1', farm_name: 'Maple Hollow Farms' }, error: null };
        if (table === 'order_items') return { data: [line], error: null, count: 1 } as { data: unknown; error: unknown };
        return { data: [], error: null, count: 0 } as { data: unknown; error: unknown };
      }));
      renderOrderDetail();
      expect(await screen.findByText(label)).toBeInTheDocument();
      expect(screen.queryByText(delivered < 1000 ? 'All delivered' : /% delivered/)).not.toBeInTheDocument();
    });

    it('Who pays opens Split by line in one click', async () => {
      const line = { id: 'l1', order_id: 'ord-123', product_name: 'Glyphosate', total_units_needed: 4, quantity_delivered: 0, price_per_unit: 10, total_price: 40, section_name: null };
      mockFrom.mockImplementation((table: string) => answerChain((calls) => {
        if (table === 'orders') return { data: saleOrder, error: null };
        if (table === 'customers' && calls.includes('maybeSingle')) return { data: { id: 'cust-1', farm_name: 'Maple Hollow Farms' }, error: null };
        if (table === 'order_items') return { data: [line], error: null, count: 1 } as { data: unknown; error: unknown };
        // Paged reads need a count, or the field split reads as failed and hides the line split.
        return { data: [], error: null, count: 0 } as { data: unknown; error: unknown };
      }));
      renderOrderDetail();
      fireEvent.click(await screen.findByText('Split by line'));
      expect(screen.queryByRole('button', { name: 'Split by line' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Change split for Glyphosate' })).toBeInTheDocument();
    });
  });
});
