import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Rebates from './Rebates';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  readClaims: vi.fn(),
  toast: vi.fn(),
  insertedProgram: null as Record<string, unknown> | null,
  ranges: [] as Array<[number, number]>,
}));

const siblings = [
  {
    id: 'product-a',
    product_name: 'Same Name',
    sku: 'SKU-A',
    vendor: 'Vendor A',
    manufacturer: 'Maker',
    unit_size: '2.5 GL',
    packaging_variant: 'Jug',
    container_size: 2.5,
    container_unit: 'GL',
    inventory_unit: 'GAL',
    return_policy: 'returnable',
    is_full_tote_only: false,
    product_family: { name: 'Family A' },
  },
  {
    id: 'product-b',
    product_name: 'Same Name',
    sku: 'SKU-B',
    vendor: 'Vendor B',
    manufacturer: 'Maker',
    unit_size: '30 GL',
    packaging_variant: 'Drum',
    container_size: 30,
    container_unit: 'GL',
    inventory_unit: 'GAL',
    return_policy: 'non_returnable',
    is_full_tote_only: false,
    product_family: { name: 'Family B' },
  },
];

function query(data: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'order', 'limit', 'delete']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.insert = vi.fn((payload: Record<string, unknown>) => {
    mocks.insertedProgram = payload;
    return builder;
  });
  builder.update = vi.fn((payload: Record<string, unknown>) => {
    mocks.insertedProgram = payload;
    return builder;
  });
  // Paged reads ask for one slice at a time and stop at an empty page.
  builder.range = vi.fn((from: number, to: number) => {
    mocks.ranges.push([from, to]);
    return query(Array.isArray(data) ? data.slice(from, to + 1) : data);
  });
  builder.then = (resolve: (value: unknown) => void) =>
    Promise.resolve({ data, error: null }).then(resolve);
  return builder;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mocks.from, rpc: mocks.rpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: (value: unknown) => value,
  hasRpcCode: () => false,
  RpcErrorCodes: {},
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'admin-1' }, role: 'admin' }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'idem-1', resetKey: vi.fn() }),
}));

vi.mock('../lib/criticalAction', () => ({
  runCriticalAction: async (options: {
    action: () => Promise<unknown>;
    onSuccess?: (result: unknown) => void;
  }) => {
    const result = await options.action();
    options.onSuccess?.(result);
  },
}));

vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

describe('Rebates Product identity writers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insertedProgram = null;
    mocks.ranges = [];
    mocks.readClaims.mockReset().mockResolvedValue({ data: [], count: 0, error: null });
    mocks.rpc.mockResolvedValue({
      data: { claim_id: 'claim-1', claim_number: 'RC-1' },
      error: null,
    });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'products') return query(siblings);
      if (table === 'customers') return query([]);
      if (table === 'orders') return query([]);
      if (table === 'rebate_claims') {
        const claimsQuery = query([]);
        claimsQuery.range = mocks.readClaims;
        return claimsQuery;
      }
      if (table === 'rebate_programs') {
        return query([{
          id: 'program-1',
          program_name: 'Program One',
          manufacturer: 'Maker',
          status: 'active',
          start_date: '2026-01-01',
          end_date: '2026-12-31',
          rebate_type: 'per_unit',
          rebate_amount: 1,
          season: 2026,
        }]);
      }
      return query([]);
    });
  });

  it('distinguishes same-name siblings and inserts exact Product UUID B for a program', async () => {
    render(<Rebates />);
    fireEvent.click(await screen.findByRole('button', { name: /add program/i }));
    const dialog = screen.getByRole('dialog', { name: /new rebate program/i });
    const productSelect = within(dialog).getAllByRole('combobox')[0];
    const labels = within(productSelect).getAllByRole('option').map((option) => option.textContent);
    expect(labels.some((label) => label?.includes('SKU-A') && label.includes('Family A'))).toBe(true);
    expect(labels.some((label) => label?.includes('SKU-B') && label.includes('Family B'))).toBe(true);

    fireEvent.change(within(dialog).getByLabelText(/program name/i), { target: { value: 'Test Program' } });
    fireEvent.change(within(dialog).getByLabelText(/manufacturer/i), { target: { value: 'Maker' } });
    fireEvent.change(productSelect, { target: { value: 'product-b' } });
    fireEvent.change(within(dialog).getByLabelText(/start date/i), { target: { value: '2026-01-01' } });
    fireEvent.change(within(dialog).getByLabelText(/end date/i), { target: { value: '2026-12-31' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));

    await waitFor(() => expect(mocks.insertedProgram).toEqual(expect.objectContaining({
      product_id: 'product-b',
    })));
  });

  it('distinguishes same-name siblings and sends exact Product UUID B to create_rebate_claim', async () => {
    render(<Rebates />);
    fireEvent.click(await screen.findByRole('button', { name: /^claims$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /new claim/i }));
    const dialog = screen.getByRole('dialog', { name: /new rebate claim/i });
    mocks.readClaims.mockResolvedValue({
      data: [{ id: 'claim-1', status: 'pending', claim_amount_cents: 2500, quantity: 2 }], count: 1, error: null,
    });
    const selects = within(dialog).getAllByRole('combobox');
    const productSelect = selects[3];
    const labels = within(productSelect).getAllByRole('option').map((option) => option.textContent);
    expect(labels.some((label) => label?.includes('SKU-A') && label.includes('Family A'))).toBe(true);
    expect(labels.some((label) => label?.includes('SKU-B') && label.includes('Family B'))).toBe(true);

    fireEvent.change(selects[0], { target: { value: 'program-1' } });
    fireEvent.change(productSelect, { target: { value: 'product-b' } });
    fireEvent.change(within(dialog).getByLabelText(/quantity/i), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText(/claim amount/i), { target: { value: '25' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create claim/i }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'create_rebate_claim',
      expect.objectContaining({ p_product_id: 'product-b' }),
    ));
    await waitFor(() => expect(screen.getByText('Pending Claims').parentElement!.parentElement!).toHaveTextContent('$25.00'));
  });

  it('offers every order in the claim dialog, past the 1,000-row page size', async () => {
    const manyOrders = Array.from({ length: 1500 }, (_, i) => ({
      id: `order-${i}`,
      order_number: `ORD-${String(i).padStart(4, '0')}`,
      customer_id: null,
    }));
    const base = mocks.from.getMockImplementation()!;
    mocks.from.mockImplementation((table: string) => (table === 'orders' ? query(manyOrders) : base(table)));

    render(<Rebates />);
    fireEvent.click(await screen.findByRole('button', { name: /^claims$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /new claim/i }));
    const dialog = screen.getByRole('dialog', { name: /new rebate claim/i });
    const orderSelect = within(dialog).getAllByRole('combobox')[2];

    // 1,500 orders plus the "Optional..." placeholder, including one only on page two.
    expect(within(orderSelect).getAllByRole('option')).toHaveLength(1501);
    expect(within(orderSelect).getByRole('option', { name: 'ORD-1499' })).toBeInTheDocument();
    expect(mocks.ranges).toEqual(expect.arrayContaining([[0, 999], [950, 1949]]));
  }, 30000);
});

describe('Rebates claim totals', () => {
  const claims = [
    { id: 'claim-1', status: 'pending', claim_amount_cents: 2000 },
    { id: 'claim-2', status: 'submitted', claim_amount_cents: 500 },
    { id: 'claim-3', status: 'paid', claim_amount_cents: 4000, paid_amount_cents: 3000 },
    { id: 'claim-4', status: 'paid', claim_amount_cents: 9000, paid_amount_cents: 0 },
  ];
  const pendingCard = () => screen.getByText('Pending Claims').parentElement!.parentElement!;
  const receivedCard = () => screen.getByText('Rebates Received').parentElement!.parentElement!;

  beforeEach(() => {
    mocks.readClaims.mockReset();
    mocks.from.mockClear();
    mocks.from.mockImplementation((table: string) => {
      const builder = query(table === 'rebate_programs' ? [{
        id: 'program-1', program_name: 'Program One', manufacturer: 'Maker', status: 'active',
        start_date: '2026-01-01', end_date: '2026-12-31', rebate_type: 'per_unit', rebate_amount: 1,
      }] : []);
      if (table === 'rebate_claims') builder.range = mocks.readClaims;
      return builder;
    });
  });

  it('loads the totals on Programs and shows loading until the claims arrive', async () => {
    let finish = () => {};
    mocks.readClaims.mockReturnValue(new Promise((resolve) => {
      finish = () => resolve({ data: claims, count: claims.length, error: null });
    }));
    render(<Rebates />);

    expect(screen.getByRole('button', { name: /add program/i })).toBeInTheDocument();
    expect(mocks.readClaims).toHaveBeenCalledTimes(1);
    expect(pendingCard()).toHaveTextContent('Loading…');
    expect(receivedCard()).toHaveTextContent('Loading…');
    expect(pendingCard()).not.toHaveTextContent('$0');
    expect(receivedCard()).not.toHaveTextContent('$0');

    finish();
    await waitFor(() => expect(pendingCard()).toHaveTextContent('$25.00'));
    expect(pendingCard()).toHaveTextContent('2 claims');
    expect(receivedCard()).toHaveTextContent('$30.00');
    expect(screen.getByRole('button', { name: /add program/i })).toBeInTheDocument();
  });

  it.each([
    { data: null, count: null, error: { message: 'Network unavailable' } },
    { data: null, count: null, error: null },
    new Error('Network unavailable'),
  ])('shows unavailable for a failed claims read and permits a retry', async (failure) => {
    if (failure instanceof Error) mocks.readClaims.mockRejectedValue(failure);
    else mocks.readClaims.mockResolvedValue(failure);
    render(<Rebates />);
    fireEvent.click(screen.getByRole('button', { name: 'Claims' }));

    await waitFor(() => expect(pendingCard()).toHaveTextContent('Unavailable'));
    expect(receivedCard()).toHaveTextContent('Unavailable');
    expect(pendingCard()).not.toHaveTextContent('$0');
    expect(receivedCard()).not.toHaveTextContent('$0');

    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load claims");
    expect(screen.queryByText('No rebate claims')).not.toBeInTheDocument();
    mocks.readClaims.mockResolvedValue({ data: [], count: 0, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(pendingCard()).toHaveTextContent('$0.00'));
    expect(receivedCard()).toHaveTextContent('$0.00');
    expect(mocks.readClaims).toHaveBeenCalledTimes(2);
  });

  it('keeps the claims read in flight when the Programs tab loads again', async () => {
    let finish = () => {};
    mocks.readClaims.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ data: claims, count: claims.length, error: null });
    }));
    render(<Rebates />);
    await screen.findByText('Program One');
    const programReads = () => mocks.from.mock.calls.filter(([table]) => table === 'rebate_programs').length;
    const beforeTabSwitch = programReads();
    fireEvent.click(screen.getByRole('button', { name: 'Claims' }));
    fireEvent.click(screen.getByRole('button', { name: 'Programs' }));
    await screen.findByText('Program One');
    expect(programReads()).toBeGreaterThan(beforeTabSwitch);
    expect(mocks.readClaims).toHaveBeenCalledTimes(1);
    expect(pendingCard()).toHaveTextContent('Loading…');

    finish();
    await waitFor(() => expect(pendingCard()).toHaveTextContent('$25.00'));
    expect(receivedCard()).toHaveTextContent('$30.00');
  });

  it('ignores an older claims reply after a new claim refreshes the totals', async () => {
    let finishEarlier = () => {};
    const oldClaim = { id: 'claim-old', claim_number: 'RC-OLD', quantity: 1, status: 'submitted', claim_amount_cents: 2000 };
    const newClaim = { id: 'claim-new', claim_number: 'RC-NEW', quantity: 1, status: 'pending', claim_amount_cents: 1800 };
    mocks.rpc.mockResolvedValue({ data: { claim_id: 'claim-new', claim_number: 'RC-NEW' }, error: null });
    mocks.readClaims.mockImplementationOnce(() => new Promise((resolve) => {
      finishEarlier = () => resolve({ data: [oldClaim], count: 1, error: null });
    })).mockResolvedValueOnce({ data: [oldClaim, newClaim], count: 2, error: null });
    render(<Rebates />);
    await screen.findByText('Program One');
    fireEvent.click(screen.getByRole('button', { name: 'Claims' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Claim' }));
    const dialog = screen.getByRole('dialog', { name: 'New Rebate Claim' });
    fireEvent.change(within(dialog).getAllByRole('combobox')[0], { target: { value: 'program-1' } });
    fireEvent.change(within(dialog).getByLabelText(/quantity/i), { target: { value: '1' } });
    fireEvent.change(within(dialog).getByLabelText(/claim amount/i), { target: { value: '18' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Claim' }));

    expect(await screen.findByText('RC-NEW')).toBeInTheDocument();
    expect(pendingCard()).toHaveTextContent('$38.00');

    await act(async () => { finishEarlier(); });
    expect(screen.getByText('RC-NEW')).toBeInTheDocument();
    expect(pendingCard()).toHaveTextContent('$38.00');
  });
});
