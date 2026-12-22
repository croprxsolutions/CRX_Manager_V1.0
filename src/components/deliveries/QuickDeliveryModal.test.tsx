/**
 * QuickDeliveryModal.test.tsx — Tests for quick delivery creation modal
 */

import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import QuickDeliveryModal from './QuickDeliveryModal';

// ── Mocks ────────────────────────────────────────────────────────────────

const { mockFrom, mockRpc, mockToast, mockNavigate, mockLimit, mockResetKey, productReply, mockCapture } = vi.hoisted(() => {
  const mockOrder = vi.fn().mockReturnThis();
  const mockIn = vi.fn().mockReturnThis();
  const mockEq = vi.fn().mockReturnThis();
  const mockOr = vi.fn().mockReturnThis();
  const mockLimit = vi.fn().mockResolvedValue({ data: [], error: null });
  const mockSelect = vi.fn().mockReturnValue({
    eq: mockEq,
    in: mockIn,
    or: mockOr,
    order: mockOrder,
    limit: mockLimit,
  });
  // Make chainable: eq/in/or/order all return the chain
  mockEq.mockReturnValue({ eq: mockEq, in: mockIn, or: mockOr, order: mockOrder, limit: mockLimit, select: mockSelect });
  mockIn.mockReturnValue({ eq: mockEq, in: mockIn, or: mockOr, order: mockOrder, limit: mockLimit, select: mockSelect });
  mockOr.mockReturnValue({ eq: mockEq, in: mockIn, or: mockOr, order: mockOrder, limit: mockLimit, select: mockSelect });
  mockOrder.mockReturnValue({ eq: mockEq, in: mockIn, or: mockOr, order: mockOrder, limit: mockLimit, select: mockSelect });
  // Products + drivers use .order() at the end which resolves the promise
  mockOrder.mockResolvedValue({ data: [], error: null });
  // U9: the stock lookup queries terminate in .eq() / .in() (no .order()), so they
  // need their own resolved-promise terminals or the component's Promise.all hangs.
  const mockStockEq = vi.fn().mockResolvedValue({ data: [], error: null });
  const mockStockIn = vi.fn().mockResolvedValue({ data: [], error: null });
  const mockStockSelect = vi.fn().mockReturnValue({ eq: mockStockEq, in: mockStockIn });
  // The product list is read page by page; this chain serves productReply like the
  // server: `.range()` slices it, no reply holds more than 1,000 rows, and the
  // requested count is every row.
  const productReply: { rows: Array<Record<string, unknown>>; error: { message: string } | null } = { rows: [], error: null };
  const productChain = () => {
    let range: [number, number] = [0, Number.MAX_SAFE_INTEGER];
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'order']) chain[m] = () => chain;
    chain.range = (from: number, to: number) => { range = [from, to]; return chain; };
    chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(productReply.error
      ? { data: null, error: productReply.error, count: null }
      : { data: productReply.rows.slice(range[0], range[1] + 1).slice(0, 1000), error: null, count: productReply.rows.length }).then(resolve);
    return chain;
  };
  const mockFrom = vi.fn().mockImplementation((table: string) =>
    table === 'products'
      ? productChain()
      : table === 'inventory' || table === 'purchase_order_items'
      ? { select: mockStockSelect }
      : { select: mockSelect });

  const mockRpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const mockToast = vi.fn();
  const mockNavigate = vi.fn();
  const mockResetKey = vi.fn();

  const mockCapture = vi.fn();

  return { mockFrom, mockRpc, mockToast, mockNavigate, mockSelect, mockEq, mockOrder, mockIn, mockOr, mockLimit, mockResetKey, productReply, mockCapture };
});

vi.mock('../../lib/db', () => ({
  supabase: {
    from: mockFrom,
    rpc: mockRpc,
  },
  assertRpcResult: (data: unknown) => data,
}));

// One profile object, as the real AuthContext keeps between renders: the load
// effect depends on it, so a new object per render would reload forever.
const AUTH = { profile: { id: 'user-1', role: 'admin' }, role: 'admin' };
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => AUTH,
}));

vi.mock('../../lib/sentry', () => ({
  Sentry: { captureException: mockCapture },
}));

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('../../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: mockResetKey }),
}));

// ── Tests ────────────────────────────────────────────────────────────────

describe('QuickDeliveryModal', () => {
  const defaultProps: {
    open: boolean;
    onClose: () => void;
    onCreated: () => void;
    initialCustomerId?: string;
  } = {
    open: true,
    onClose: vi.fn(),
    onCreated: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockResolvedValue({ data: null, error: null });
    productReply.rows = [];
    productReply.error = null;
  });

  /** Render + flush the useEffect that fetches products/drivers on mount */
  async function renderModal(props = defaultProps) {
    let result!: ReturnType<typeof render>;
    await act(async () => {
      result = render(<QuickDeliveryModal {...props} />);
    });
    return result;
  }

  it('renders when open=true', async () => {
    await renderModal();
    expect(screen.getByText('Quick Delivery')).toBeInTheDocument();
  });

  it('does not render when open=false', async () => {
    await renderModal({ ...defaultProps, open: false });
    expect(screen.queryByText('Quick Delivery')).not.toBeInTheDocument();
  });

  it('shows warning banner about creating order + delivery + invoice', async () => {
    await renderModal();
    expect(screen.getByText(/create an order and delivery, plus a draft invoice/i)).toBeInTheDocument();
  });

  it('shows customer search input', async () => {
    await renderModal();
    expect(screen.getByPlaceholderText(/search by farm name/i)).toBeInTheDocument();
  });

  it('pre-selects the initial customer when the modal opens', async () => {
    mockLimit.mockResolvedValueOnce({
      data: [{ id: 'customer-1', farm_name: 'North Farm', account_number: '104', assigned_tier: 2 }],
      error: null,
    });

    await renderModal({ ...defaultProps, initialCustomerId: 'customer-1' });

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/search by farm name/i)).toHaveValue('North Farm (104)');
    });
  });

  it('does not override customer search after the user edits it', async () => {
    mockLimit.mockResolvedValueOnce({
      data: [{ id: 'customer-1', farm_name: 'North Farm', account_number: '104', assigned_tier: 2 }],
      error: null,
    });

    const { rerender } = await renderModal({ ...defaultProps, initialCustomerId: 'customer-1' });
    const input = screen.getByPlaceholderText(/search by farm name/i);

    await waitFor(() => {
      expect(input).toHaveValue('North Farm (104)');
    });

    fireEvent.change(input, { target: { value: 'South Farm' } });
    expect(input).toHaveValue('South Farm');

    rerender(<QuickDeliveryModal {...defaultProps} initialCustomerId="customer-1" />);

    expect(input).toHaveValue('South Farm');
  });

  // The typed customer search: select → eq → or → order → limit. Records its .or() filter.
  function serveCustomerSearch(reply: { data: unknown; error: unknown }) {
    const filters: string[] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'order']) chain[m] = () => chain;
    chain.or = (expr: string) => { filters.push(expr); return chain; };
    chain.limit = () => Promise.resolve(reply);
    const base = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => (table === 'customers' ? chain : base(table)));
    onTestFinished(() => { mockFrom.mockImplementation(base); });
    return filters;
  }

  it('quotes a customer search with a comma so the filter is not cut short', async () => {
    const filters = serveCustomerSearch({
      data: [{ id: 'customer-7', farm_name: 'Smith, John', account_number: null, assigned_tier: 2 }],
      error: null,
    });
    await renderModal();

    fireEvent.change(screen.getByPlaceholderText(/search by farm name/i), { target: { value: 'Smith, J' } });

    expect(await screen.findByText('Smith, John')).toBeInTheDocument();
    expect(filters).toEqual(['farm_name.ilike."%Smith, J%",account_number.ilike."%Smith, J%"']);
  });

  it('reports a failed customer search to Sentry', async () => {
    const searchError = { message: 'search failed' };
    serveCustomerSearch({ data: null, error: searchError });
    await renderModal();

    fireEvent.change(screen.getByPlaceholderText(/search by farm name/i), { target: { value: 'North' } });

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Customer search failed. Please try again.'));
    expect(mockCapture).toHaveBeenCalledWith(searchError, { extra: { context: 'QuickDeliveryModal.customerSearch' } });
  });

  it('leaves the customer picker empty without an initial customer', async () => {
    await renderModal();

    expect(screen.getByPlaceholderText(/search by farm name/i)).toHaveValue('');
    expect(mockFrom).not.toHaveBeenCalledWith('customers');
  });

  it('shows Add Product button', async () => {
    await renderModal();
    expect(screen.getByRole('button', { name: /add product/i })).toBeInTheDocument();
  });

  it('shows empty products state', async () => {
    await renderModal();
    expect(screen.getByText(/no products added yet/i)).toBeInTheDocument();
  });

  it('shows driver dropdown with Unassigned option', async () => {
    await renderModal();
    expect(screen.getByText('Driver')).toBeInTheDocument();
    const select = screen.getByDisplayValue('Unassigned');
    expect(select).toBeInTheDocument();
  });

  it('shows scheduled date input', async () => {
    await renderModal();
    expect(screen.getByText('Scheduled Date')).toBeInTheDocument();
  });

  it('shows delivery notes textarea', async () => {
    await renderModal();
    expect(screen.getByPlaceholderText(/optional notes/i)).toBeInTheDocument();
  });

  it('Create Quick Delivery button is disabled when no customer or items', async () => {
    await renderModal();
    const btn = screen.getByRole('button', { name: /create quick delivery/i });
    expect(btn).toBeDisabled();
  });

  it('submit button stays disabled without customer selection', async () => {
    await renderModal();
    const btn = screen.getByRole('button', { name: /create quick delivery/i });
    expect(btn).toBeDisabled();
  });

  it('calls onClose on Cancel button', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
    expect(mockResetKey).not.toHaveBeenCalled();
  });

  it('fetches products and drivers when opened', async () => {
    await renderModal();
    expect(mockFrom).toHaveBeenCalledWith('products');
    // PR-07 follow-up: drivers now read from profile_public_view.
    expect(mockFrom).toHaveBeenCalledWith('profile_public_view');
  });

  // Goal 4 part 3: the catalog and the tier re-pricing use the whole product list.
  const product = (i: number) => ({
    id: `p-${String(i).padStart(4, '0')}`, product_name: `Product ${String(i).padStart(4, '0')}`,
    sku: null, unit_size: null, manufacturer: null, tier1_price: 10, tier2_price: null, tier3_price: null,
  });

  it('offers a product past the server 1,000-row cap', async () => {
    productReply.rows = Array.from({ length: 1005 }, (_, i) => product(i));
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    fireEvent.change(await screen.findByPlaceholderText('Search products...'), { target: { value: 'Product 1004' } });
    expect(await screen.findByText('Product 1004')).toBeInTheDocument();
  });

  it('a failed product reload clears the earlier list and blocks adding items', async () => {
    productReply.rows = [product(1)];
    const { rerender } = await renderModal();
    expect(screen.getByRole('button', { name: /add product/i })).toBeEnabled();

    // Closed, then reopened while the product read fails.
    await act(async () => { rerender(<QuickDeliveryModal {...defaultProps} open={false} />); });
    productReply.error = { message: 'connection reset' };
    await act(async () => { rerender(<QuickDeliveryModal {...defaultProps} open />); });

    await waitFor(() => expect(screen.getByRole('button', { name: /add product/i })).toBeDisabled());
    expect(screen.getByRole('alert')).toHaveTextContent('Products could not be loaded');
    expect(screen.queryByText('Product 0001')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create quick delivery/i })).toBeDisabled();
    expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load products or drivers. Please close and try again.');
  });
  // KI-203: the Unit column shows the unit the line is sold in, not a dash.
  it('shows the sales unit for a product with no package size', async () => {
    productReply.rows = [{ ...product(7), inventory_unit: 'Gal' }];
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    fireEvent.click(await screen.findByText('Product 0007'));
    const row = (await screen.findAllByText('Product 0007')).map((el) => el.closest('tr')).find(Boolean)!;
    expect(row).toHaveTextContent('Gal');
    expect(row).not.toHaveTextContent('—');
  });

  // #2929: the preview rounds like the server's safe_cents_qty (exact product, half cent up), per line then summed.
  it.each([
    // tier price, quantity, saved amount
    [5.5, '1.13', '$6.22'], // exact 621.5 cents; floating point gives 621.4999…
    [25.75, '1.14', '$29.36'], // exact 2935.5
    [1234.5, '2.01', '$2,481.35'], // exact 248134.5
    [10, '2.5', '$25.00'],
    [5.5, '1.1299', '$6.21'], // just under the half cent
    [1234.5, '100000.13', '$123,450,160.49'], // exact …160.485
  ])('previews %s x %s as the saved %s', async (price, qty, saved) => {
    mockLimit.mockResolvedValueOnce({
      data: [{ id: 'customer-1', farm_name: 'North Farm', account_number: null, assigned_tier: 1 }],
      error: null,
    });
    productReply.rows = [{ ...product(1), tier1_price: price }];
    await renderModal({ ...defaultProps, initialCustomerId: 'customer-1' });
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    fireEvent.click(await screen.findByText('Product 0001'));
    fireEvent.change(await screen.findByDisplayValue('1'), { target: { value: qty } });

    const row = screen.getByDisplayValue(qty).closest('tr')!;
    expect(row.children[4]).toHaveTextContent(saved);
    expect(screen.getByText('Total:').closest('tr')!.children[1]).toHaveTextContent(saved);

    fireEvent.click(screen.getByRole('button', { name: /create quick delivery/i }));
    expect(await screen.findByText(/Create delivery for North Farm/)).toHaveTextContent(`totaling ${saved}`);
  });
});
