import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Customer } from '../../types';

const TEST_PRODUCTS = [
  { id: 'p1', product_name: 'Roundup PowerMax', is_active: true, product_form: 'liquid', rate_unit: 'oz' },
  { id: 'p2', product_name: 'Atrazine 4L', is_active: true, product_form: 'dry', rate_unit: 'Lb' },
];

const TEST_UNIT_CONVERSIONS = [
  { id: 'u-oz', unit: 'oz', factor_oz: 1, unit_type: 'liquid', notes: null },
  { id: 'u-gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid', notes: null },
  { id: 'u-lb', unit: 'Lb', factor_oz: 16, unit_type: 'dry', notes: null },
  { id: 'u-ea', unit: 'Ea', factor_oz: 1, unit_type: 'both', notes: null },
];

const mocks = vi.hoisted(() => {
  const idemState = { current: null as string | null, sequence: 0 };
  return {
    authState: { profileId: 'user-1' },
    from: vi.fn(),
    rpc: vi.fn(),
    lookup: vi.fn(),
    captureException: vi.fn(),
    toast: vi.fn(),
    getKey: vi.fn(() => {
      if (!idemState.current) idemState.current = `manual-idem-${++idemState.sequence}`;
      return idemState.current;
    }),
    resetKey: vi.fn(() => { idemState.current = null; }),
    idemState,
  };
});

function chainable(resolveWith: unknown) {
  const builder: Record<string, unknown> = {};
  const methods = [
    'select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte',
    'lt', 'lte', 'like', 'ilike', 'is', 'in', 'or', 'not', 'match', 'order',
    'limit', 'range', 'single', 'csv', 'explain',
  ];
  for (const method of methods) builder[method] = vi.fn(() => builder);
  builder.maybeSingle = mocks.lookup;
  builder.then = (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
    Promise.resolve(resolveWith).then(resolve, reject);
  return builder;
}

vi.mock('../../lib/db', () => ({
  supabase: { from: mocks.from, rpc: mocks.rpc },
  assertRpcResult: (data: unknown) => data,
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: mocks.authState.profileId, full_name: 'Test User' } }),
}));

vi.mock('../../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: mocks.getKey, resetKey: mocks.resetKey }),
}));

vi.mock('../../lib/blendMathValidator', () => ({
  validateBlendMath: vi.fn(() => []),
}));

vi.mock('../../lib/sentry', () => ({
  Sentry: { captureException: mocks.captureException },
}));

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

import { ManualTicketCreate } from './ManualTicketCreate';

const UUIDS = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
];

async function chooseSearchOption(placeholder: string, optionName: string) {
  const input = screen.getByPlaceholderText(placeholder);
  fireEvent.click(input);
  fireEvent.change(input, { target: { value: optionName.slice(0, 5) } });
  const escapedOptionName = optionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const option = await screen.findByRole('option', { name: new RegExp(escapedOptionName, 'i') });
  fireEvent.mouseDown(option);
  fireEvent.click(option);
  return input;
}

describe('ManualTicketCreate retry-safe atomic creation', () => {
  const defaultProps = {
    customers: [{ id: 'c1', farm_name: 'Smith Farm' }] as unknown as Customer[],
    onComplete: vi.fn(),
    onLateSave: vi.fn(),
  };
  let uuidIndex: number;

  beforeEach(async () => {
    window.sessionStorage.clear();
    for (const mock of [
      mocks.from, mocks.rpc, mocks.lookup, mocks.captureException,
      mocks.getKey, mocks.resetKey, mocks.toast,
    ]) mock.mockReset();
    // validateBlendMath was NOT in that list, so a `mockReturnValue` set by one of
    // the two warning-tier tests below leaked into every test that ran after it —
    // every later render came up carrying a stale warning banner. There is no global
    // clearMocks in the vitest config, so it has to be reset explicitly.
    const { validateBlendMath } = await import('../../lib/blendMathValidator');
    vi.mocked(validateBlendMath).mockReset();
    vi.mocked(validateBlendMath).mockReturnValue([]);
    mocks.idemState.current = null;
    mocks.idemState.sequence = 0;
    mocks.authState.profileId = 'user-1';
    mocks.getKey.mockImplementation(() => {
      if (!mocks.idemState.current) {
        mocks.idemState.current = `manual-idem-${++mocks.idemState.sequence}`;
      }
      return mocks.idemState.current;
    });
    mocks.resetKey.mockImplementation(() => { mocks.idemState.current = null; });
    uuidIndex = 0;
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(
      () => UUIDS[uuidIndex++] as `${string}-${string}-${string}-${string}-${string}`,
    );
    mocks.from.mockImplementation((table: string) => chainable(
      table === 'products'
        ? { data: TEST_PRODUCTS, error: null }
        : table === 'unit_conversions'
          ? { data: TEST_UNIT_CONVERSIONS, error: null }
        : { data: [], error: null },
    ));
    mocks.lookup.mockResolvedValue({ data: null, error: null });
    mocks.rpc.mockImplementation(async (_name: string, args: { p_ticket_id: string }) => ({
      data: { success: true, ticket_id: args.p_ticket_id, ticket_number: 'BT-MANUAL-1' },
      error: null,
    }));
    defaultProps.onComplete.mockReset();
    defaultProps.onLateSave.mockReset();
  });

  afterEach(() => vi.restoreAllMocks());

  it('focuses the customer field when the manual form opens', async () => {
    render(<ManualTicketCreate {...defaultProps} />);

    await waitFor(() => expect(screen.getByPlaceholderText('Select Customer')).toHaveFocus());
  });

  it('shows a recipe lookup failure and leaves manual product entry available', async () => {
    const defaultQuery = mocks.from.getMockImplementation()!;
    mocks.from.mockImplementation((table: string) => table === 'blend_recipes'
      ? chainable({ data: null, error: new Error('Recipe lookup failed') })
      : defaultQuery(table));
    render(<ManualTicketCreate {...defaultProps} />);

    expect(await screen.findByText('Saved recipes could not be loaded. You can still add products manually.'))
      .toHaveAttribute('role', 'status');
    expect(screen.queryByRole('combobox', { name: 'Saved recipe' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Product' }));
    expect(screen.getByRole('combobox', { name: 'Product' })).toBeEnabled();
  });

  // The banner itself had NO coverage before this: both caller test files mock the
  // validator away, so nothing verified that a warning ever reached the screen.
  // These two render the real component and check that the tiers stay visually
  // distinct — a "couldn't check this" note must not appear in the amber error
  // block, which is what would retrain operators to ignore it.
  it('names the manual ticket fields and product controls for assistive technology', async () => {
    render(<ManualTicketCreate {...defaultProps} />);

    expect(screen.getByRole('combobox', { name: 'Customer' })).toHaveFocus();
    expect(screen.getByLabelText('Ticket Date')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Job #' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Total volume unit' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Product' }));
    expect(await screen.findByRole('combobox', { name: 'Product' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Qty' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove product 1' })).toBeInTheDocument();
  });

  it('renders a real mismatch in the warning block', async () => {
    const { validateBlendMath } = await import('../../lib/blendMathValidator');
    vi.mocked(validateBlendMath).mockReturnValue([
      { level: 'mismatch', message: 'Total volume (250 gal) is wrong' },
    ]);
    render(<ManualTicketCreate {...defaultProps} />);
    expect(await screen.findByText('Math Validation Warnings')).toBeTruthy();
    // Assert the message itself, not just the heading — otherwise this passes even
    // if the warning text never reaches the screen.
    expect(screen.getByText(/Total volume \(250 gal\) is wrong/)).toBeTruthy();
    expect(screen.queryByText('Not automatically checked')).toBeNull();
  });

  it('renders an unchecked note in the quiet block, never as a warning', async () => {
    const { validateBlendMath } = await import('../../lib/blendMathValidator');
    vi.mocked(validateBlendMath).mockReturnValue([
      { level: 'unchecked', message: 'a product has a quantity but no unit' },
    ]);
    render(<ManualTicketCreate {...defaultProps} />);
    expect(await screen.findByText('Not automatically checked')).toBeTruthy();
    expect(screen.getByText(/a product has a quantity but no unit/)).toBeTruthy();
    expect(screen.queryByText('Math Validation Warnings')).toBeNull();
  });

  it('submits the header and products through one atomic create_blend_ticket RPC', async () => {
    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.change(screen.getByPlaceholderText('Enter driver name'), { target: { value: 'Pat Driver' } });
    fireEvent.change(screen.getByPlaceholderText('Add notes...'), { target: { value: 'Manual ticket note' } });
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    await chooseSearchOption('Select Product', 'Roundup PowerMax');

    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));

    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('create_blend_ticket', expect.objectContaining({
      p_ticket_id: UUIDS[0],
      p_ticket_payload: expect.objectContaining({
        customer_id: 'c1',
        driver_name: 'Pat Driver',
        notes: 'Manual ticket note',
      }),
      p_products: [expect.objectContaining({
        product_id: 'p1',
        product_name: 'Roundup PowerMax',
        quantity: 0,
        sequence_order: 1,
      })],
      p_images: [],
      p_enqueue_ocr: false,
      p_performed_by: 'user-1',
      p_idempotency_key: 'manual-idem-1',
    }));
    expect(window.sessionStorage.length).toBe(0);
  });

  it('starts a fresh paired UUID and idempotency key after a definite failure', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'validation failed' } })
      .mockImplementationOnce(async (_name: string, args: { p_ticket_id: string }) => ({
        data: { success: true, ticket_id: args.p_ticket_id, ticket_number: 'BT-MANUAL-2' },
        error: null,
      }));

    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText('Failed to create ticket')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    expect(mocks.rpc.mock.calls.map(([, args]) => ({
      ticketId: args.p_ticket_id,
      idem: args.p_idempotency_key,
    }))).toEqual([
      { ticketId: UUIDS[0], idem: 'manual-idem-1' },
      { ticketId: UUIDS[1], idem: 'manual-idem-2' },
    ]);
  });

  it('freezes inputs after an indeterminate lookup and retries the exact same intent', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } })
      .mockImplementationOnce(async (_name: string, args: { p_ticket_id: string }) => ({
        data: { success: true, ticket_id: args.p_ticket_id, ticket_number: 'BT-MANUAL-1' },
        error: null,
      }));
    mocks.lookup.mockResolvedValueOnce({ data: null, error: { message: 'lookup unavailable' } });

    render(<ManualTicketCreate {...defaultProps} />);
    const customerInput = await chooseSearchOption('Select Customer', 'Smith Farm');
    const driverInput = screen.getByPlaceholderText('Enter driver name');
    fireEvent.change(driverInput, { target: { value: 'Frozen Driver' } });
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));

    expect(await screen.findByText(/save outcome is uncertain/i)).toBeInTheDocument();
    expect(customerInput).toBeDisabled();
    expect(driverInput).toBeDisabled();
    expect(screen.getByRole('button', { name: /retry same ticket/i })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: /retry same ticket/i }));
    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    expect(mocks.rpc.mock.calls.map(([, args]) => ({
      ticketId: args.p_ticket_id,
      idem: args.p_idempotency_key,
      driver: args.p_ticket_payload.driver_name,
    }))).toEqual([
      { ticketId: UUIDS[0], idem: 'manual-idem-1', driver: 'Frozen Driver' },
      { ticketId: UUIDS[0], idem: 'manual-idem-1', driver: 'Frozen Driver' },
    ]);
  });

  it('restores an uncertain attempt after remount and replays the exact persisted identity and payload', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } })
      .mockImplementationOnce(async (_name: string, args: { p_ticket_id: string }) => ({
        data: { success: true, ticket_id: args.p_ticket_id, ticket_number: 'BT-MANUAL-1' },
        error: null,
      }));
    mocks.lookup.mockResolvedValueOnce({ data: null, error: { message: 'lookup unavailable' } });

    const firstMount = render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.change(screen.getByPlaceholderText('Enter driver name'), {
      target: { value: 'Persisted Driver' },
    });
    fireEvent.change(screen.getByPlaceholderText('Add notes...'), {
      // Longer than any limit the reader used to have: a long note must not lose the ticket.
      target: { value: 'Persisted exact intent '.repeat(6_000) },
    });
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(/save outcome is uncertain/i)).toBeInTheDocument();

    const firstArgs = mocks.rpc.mock.calls[0][1];
    expect(window.sessionStorage.length).toBe(1);
    firstMount.unmount();

    // A fresh hook instance would mint a different key; the restored attempt
    // must never consult it for this replay.
    mocks.idemState.current = null;
    mocks.idemState.sequence = 50;
    render(<ManualTicketCreate {...defaultProps} />);

    expect(await screen.findByText(/previous manual ticket save may have completed/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter driver name')).toHaveValue('Persisted Driver');
    expect(screen.getByPlaceholderText('Enter driver name')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /retry same ticket/i }));

    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    const secondArgs = mocks.rpc.mock.calls[1][1];
    expect(secondArgs).toEqual(firstArgs);
    expect(mocks.getKey).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('clears the frozen in-memory attempt when the authenticated user changes', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    mocks.lookup.mockResolvedValueOnce({ data: null, error: { message: 'lookup unavailable' } });

    const view = render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.change(screen.getByPlaceholderText('Enter driver name'), {
      target: { value: 'User One Driver' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(/save outcome is uncertain/i)).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(1);

    mocks.authState.profileId = 'user-2';
    view.rerender(<ManualTicketCreate {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /create ticket/i })).toBeEnabled();
      expect(screen.getByPlaceholderText('Enter driver name')).toHaveValue('');
    });
    expect(screen.queryByText(/previous manual ticket save may have completed/i)).not.toBeInTheDocument();
    // User one's durable record remains scoped to user one for later recovery.
    expect(window.sessionStorage.length).toBe(1);
  });

  it('rejects and removes a persisted attempt with a malformed ticket UUID', async () => {
    window.sessionStorage.setItem('crx:blend-ticket-manual:uncertain:v1:user-1', JSON.stringify({
      version: 1,
      userId: 'user-1',
      ticketId: 'x',
      idempotencyKey: 'manual-idem-persisted',
      ticketPayload: {
        customer_id: 'c1',
        ticket_date: '2026-07-15',
        ticket_time: null,
        job_number: null,
        invoice_number: null,
        driver_name: 'Malformed Driver',
        applicator_name: null,
        mixer_name: null,
        tank_number: null,
        vehicle_info: null,
        field_names: null,
        total_acres: null,
        application_rate: null,
        total_volume: null,
        total_volume_unit: null,
        notes: null,
      },
      products: [],
    }));

    render(<ManualTicketCreate {...defaultProps} />);

    await waitFor(() => expect(window.sessionStorage.length).toBe(0));
    expect(screen.getByRole('button', { name: /create ticket/i })).toBeEnabled();
    expect(screen.queryByText(/previous manual ticket save may have completed/i)).not.toBeInTheDocument();
  });

  it('treats a committed ticket lookup as success after the RPC response is lost', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    mocks.lookup.mockResolvedValueOnce({
      data: { id: UUIDS[0] },
      error: null,
    });

    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));

    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.resetKey).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('connection lost')).not.toBeInTheDocument();
  });

  const sentIdentities = () => mocks.rpc.mock.calls.map(([, args]) => [args.p_ticket_id, args.p_idempotency_key]);

  it('keeps the same ticket after a lost reply even when the ticket is not there yet, so a slow save cannot double it', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } });

    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(/save outcome is uncertain/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry same ticket/i }));
    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    expect(sentIdentities()).toEqual([[UUIDS[0], 'manual-idem-1'], [UUIDS[0], 'manual-idem-1']]);
  });

  it('keeps the same ticket when its retry times out behind the first save, and unlocks on a real refusal', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } })
      .mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } })
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'BLEND_TICKET_CUSTOMER_INVALID' } });

    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    fireEvent.click(await screen.findByRole('button', { name: /retry same ticket/i }));
    expect(await screen.findByText(/uncertain.*statement timeout/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry same ticket/i }));
    expect(await screen.findByRole('button', { name: /create ticket/i })).toBeEnabled();
    expect(sentIdentities()).toEqual(Array(3).fill([UUIDS[0], 'manual-idem-1']));
    expect(window.sessionStorage.length).toBe(0);
  });

  it('unlocks after a first save the database itself timed out', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText('Failed to create ticket')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create ticket/i })).toBeEnabled();
  });

  const openAndSaveSlowly = async () => {
    let answer: (value: unknown) => void = () => {};
    mocks.rpc.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const view = render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
    view.unmount();
    return (value: unknown) => act(async () => { answer(value); });
  };
  const saved = { data: { success: true, ticket_id: UUIDS[0], ticket_number: 'BT-MANUAL-1' }, error: null };

  it('a late save does not close a newer form or forget its unsettled ticket', async () => {
    const answerFirst = await openAndSaveSlowly();

    // Reopened: the same ticket is retried and finishes first.
    const second = render(<ManualTicketCreate {...defaultProps} />);
    fireEvent.click(await screen.findByRole('button', { name: /retry same ticket/i }));
    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    second.unmount();

    // A newer ticket, itself waiting to be retried.
    render(<ManualTicketCreate {...defaultProps} />);
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.change(screen.getByPlaceholderText('Enter driver name'), { target: { value: 'Newer Driver' } });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } });
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(/save outcome is uncertain/i)).toBeInTheDocument();
    mocks.toast.mockClear();

    await answerFirst(saved);
    expect(defaultProps.onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByPlaceholderText('Enter driver name')).toHaveValue('Newer Driver');
    expect(window.sessionStorage.length).toBe(1);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each([
    ['saved', saved, 'success', /was saved/],
    ['refused', { data: null, error: { code: 'P0001', message: 'BLEND_TICKET_CUSTOMER_INVALID' } }, 'error', /was not saved/],
  ])('says so when a ticket from a closed form is %s', async (_case, reply, kind, text) => {
    const answerFirst = await openAndSaveSlowly();
    await answerFirst(reply);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(kind, expect.stringMatching(text)));
    expect(defaultProps.onComplete).not.toHaveBeenCalled();
    expect(defaultProps.onLateSave).toHaveBeenCalledTimes(kind === 'success' ? 1 : 0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('persists product_id when a product is selected without a stale-closure wipe', async () => {
    render(<ManualTicketCreate {...defaultProps} />);
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    const productInput = await chooseSearchOption('Select Product', 'Roundup PowerMax');
    expect((productInput as HTMLInputElement).value).toContain('Roundup PowerMax');
    fireEvent.click(productInput);
    const selectedProductOption = await screen.findByRole('option', { name: /Roundup PowerMax/i });
    expect(selectedProductOption).toHaveAttribute('aria-selected', 'true');
  });

  it('filters both unit dropdowns by the current catalog product form and updates the row', async () => {
    render(<ManualTicketCreate {...defaultProps} />);
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    await chooseSearchOption('Select Product', 'Roundup PowerMax');

    const quantityUnit = await screen.findByRole('combobox', {
      name: 'Quantity unit for Roundup PowerMax',
    }) as HTMLSelectElement;
    const rateUnit = screen.getByRole('combobox', {
      name: 'Rate unit per acre for Roundup PowerMax',
    }) as HTMLSelectElement;
    const offeredUnits = Array.from(quantityUnit.options, (option) => option.value);
    expect(offeredUnits).toEqual(['', 'oz', 'Gal', 'Ea']);
    expect(offeredUnits).not.toContain('Lb');

    fireEvent.change(quantityUnit, { target: { value: 'Gal' } });
    fireEvent.change(rateUnit, { target: { value: 'oz' } });
    expect(quantityUnit).toHaveValue('Gal');
    expect(rateUnit).toHaveValue('oz');
  });

  it('leaves the rate unit blank when applying a recipe and refuses the save until it is picked', async () => {
    mocks.from.mockImplementation((table: string) => chainable(
      table === 'products'
        ? { data: TEST_PRODUCTS, error: null }
        : table === 'unit_conversions'
          ? { data: TEST_UNIT_CONVERSIONS, error: null }
          : table === 'blend_recipes'
            ? {
                data: [{
                  id: 'recipe-1',
                  name: 'Starter Recipe',
                  crop_type: null,
                  timing: null,
                  items: [{
                    id: 'item-1',
                    recipe_id: 'recipe-1',
                    product_id: 'p1',
                    product_name: 'Roundup PowerMax',
                    quantity: 2,
                    unit: 'Gal',
                    rate_per_acre: 4,
                    sort_order: 1,
                    notes: null,
                    created_at: '2026-08-20T00:00:00.000Z',
                  }],
                }],
                error: null,
              }
            : { data: [], error: null },
    ));

    render(<ManualTicketCreate {...defaultProps} />);
    const recipeSelect = await screen.findByDisplayValue('-- Choose a recipe --');
    fireEvent.change(recipeSelect, { target: { value: 'recipe-1' } });

    const rateUnit = await screen.findByRole('combobox', { name: 'Rate unit per acre for Roundup PowerMax' });
    expect(rateUnit).toHaveValue('');
    expect(screen.getByDisplayValue('4')).toBeInTheDocument();
    // The quantity check is not given the product's usual unit: no rate to compare until a unit is picked.
    const { validateBlendMath } = await import('../../lib/blendMathValidator');
    await waitFor(() => expect(vi.mocked(validateBlendMath).mock.lastCall?.[1]).toEqual([
      expect.objectContaining({ quantity: 2, unit: 'Gal', rate_per_acre: null, rate_per_acre_unit: null }),
    ]));

    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(/Pick the rate unit \(per acre\) for: Roundup PowerMax\./)).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();

    fireEvent.change(rateUnit, { target: { value: 'Gal' } });
    await waitFor(() => expect(vi.mocked(validateBlendMath).mock.lastCall?.[1]).toEqual([
      expect.objectContaining({ rate_per_acre: 4, rate_per_acre_unit: 'Gal' }),
    ]));
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledWith('create_blend_ticket', expect.objectContaining({
      p_products: [expect.objectContaining({ product_id: 'p1', rate_per_acre: 4, rate_per_acre_unit: 'Gal' })],
    }));
  });

  it('asks for the rate unit on a hand-typed line with a rate, and not on a line without one', async () => {
    render(<ManualTicketCreate {...defaultProps} />);
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    await chooseSearchOption('Select Product', 'Roundup PowerMax');
    await chooseSearchOption('Select Customer', 'Smith Farm');
    fireEvent.change(await screen.findByRole('combobox', { name: 'Quantity unit for Roundup PowerMax' }), { target: { value: 'Gal' } });

    fireEvent.change(screen.getByLabelText('Rate/Acre'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(/Pick the rate unit \(per acre\) for: Roundup PowerMax\./)).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();
    // The box is at the top of a long form, so the refusal also pops up where the button is, on every click.
    const asked = expect.stringMatching(/^Pick the rate unit \(per acre\) for: Roundup PowerMax\./);
    expect(mocks.toast.mock.calls).toEqual([['error', asked]]);
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(mocks.toast.mock.calls).toEqual([['error', asked], ['error', asked]]);

    fireEvent.change(screen.getByLabelText('Rate/Acre'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
  });

  it('asks for the rate unit again when the product on a line is picked or changed', async () => {
    render(<ManualTicketCreate {...defaultProps} />);
    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Rate unit per acre for product' }), { target: { value: 'oz' } });
    const productInput = await chooseSearchOption('Select Product', 'Roundup PowerMax');
    const rateUnit = screen.getByRole('combobox', { name: 'Rate unit per acre for Roundup PowerMax' });
    expect(rateUnit).toHaveValue('');
    fireEvent.change(rateUnit, { target: { value: 'oz' } });

    fireEvent.click(productInput);
    fireEvent.change(productInput, { target: { value: 'Atraz' } });
    const option = await screen.findByRole('option', { name: /Atrazine 4L/i });
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    expect(await screen.findByRole('combobox', { name: 'Rate unit per acre for Atrazine 4L' })).toHaveValue('');
  });

  // Switching the unit fields from free text to a picker made a failed unit load
  // unrecoverable: the list is empty, so the only option is the disabled '--' and
  // the operator cannot type a unit the way they used to. The failure has to be
  // visible, and it must not be able to ride through into a saved ticket.
  it('surfaces a failed unit_conversions load and blocks a save that left a unit blank', async () => {
    mocks.from.mockImplementation((table: string) => chainable(
      table === 'products'
        ? { data: TEST_PRODUCTS, error: null }
        : table === 'unit_conversions'
          ? { data: null, error: { message: 'connection lost' } }
          : { data: [], error: null },
    ));

    render(<ManualTicketCreate {...defaultProps} />);
    expect(await screen.findByText('Failed to load Units. Retry before creating this ticket.'))
      .toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /add product/i }));
    await chooseSearchOption('Select Product', 'Roundup PowerMax');
    await chooseSearchOption('Select Customer', 'Smith Farm');

    const quantityUnit = await screen.findByRole('combobox', {
      name: 'Quantity unit for Roundup PowerMax',
    }) as HTMLSelectElement;
    expect(Array.from(quantityUnit.options, (option) => option.value)).toEqual(['']);

    fireEvent.click(screen.getByRole('button', { name: /create ticket/i }));
    expect(await screen.findByText(
      'Units could not be loaded, so a unit is still blank. Refresh and retry before saving.',
    )).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(defaultProps.onComplete).not.toHaveBeenCalled();
  });

  it('a failed product catalog read blocks adding products and creating the ticket (Goal 4)', async () => {
    mocks.from.mockImplementation((table: string) => chainable(
      table === 'products'
        ? { data: null, error: { message: 'catalog read failed' } }
        : table === 'unit_conversions'
          ? { data: TEST_UNIT_CONVERSIONS, error: null }
          : { data: [], error: null },
    ));

    render(<ManualTicketCreate {...defaultProps} />);
    expect(await screen.findByText('Failed to load Products. Close this window and open it again to retry.'))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add product/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /create ticket/i })).toBeDisabled();
    expect(screen.queryByRole('combobox', { name: /Quantity unit for/ })).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['a failed catalog read', 'products', 'oz'],
    ['a failed unit list and a blank rate unit', 'unit_conversions', null],
  ])('%s still lets a recovered uncertain attempt retry its frozen payload', async (_case, failedTable, rateUnit) => {
    const persistedAttempt = {
      version: 1,
      userId: 'user-1',
      ticketId: UUIDS[3],
      idempotencyKey: 'manual-idem-persisted',
      // Stored by the older form and long past its two hours: still offered, never dropped.
      expiresAt: 1,
      ticketPayload: {
        customer_id: 'c1',
        ticket_date: '2026-07-15',
        ticket_time: null,
        job_number: null,
        invoice_number: null,
        driver_name: 'Recovered Driver',
        applicator_name: null,
        mixer_name: null,
        tank_number: null,
        vehicle_info: null,
        field_names: null,
        total_acres: null,
        application_rate: null,
        total_volume: null,
        total_volume_unit: null,
        notes: 'Recovered exact intent',
      },
      products: [{
        product_id: 'p1',
        product_name: 'Roundup PowerMax',
        quantity: 2,
        unit: 'Gal',
        rate_per_acre: 4,
        rate_per_acre_unit: rateUnit,
        lot_number: null,
        sequence_order: 1,
      }],
    };
    window.sessionStorage.setItem(
      'crx:blend-ticket-manual:uncertain:v1:user-1',
      JSON.stringify(persistedAttempt),
    );
    mocks.from.mockImplementation((table: string) => chainable(
      table === failedTable
        ? { data: null, error: { message: 'read failed' } }
        : table === 'products'
          ? { data: TEST_PRODUCTS, error: null }
          : table === 'unit_conversions'
            ? { data: TEST_UNIT_CONVERSIONS, error: null }
            : { data: [], error: null },
    ));

    render(<ManualTicketCreate {...defaultProps} />);
    expect(await screen.findByText(/previous manual ticket save may have completed/i)).toBeInTheDocument();
    await waitFor(() => expect(mocks.captureException).toHaveBeenCalled());
    // The failed list never replaces the instruction to press Retry Same Ticket.
    expect(screen.getByText(/previous manual ticket save may have completed/i)).toBeInTheDocument();
    expect(screen.queryByText(/failed to load/i)).not.toBeInTheDocument();

    const retry = screen.getByRole('button', { name: /retry same ticket/i });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);

    await waitFor(() => expect(defaultProps.onComplete).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('create_blend_ticket', expect.objectContaining({
      p_ticket_id: persistedAttempt.ticketId,
      p_idempotency_key: persistedAttempt.idempotencyKey,
      p_ticket_payload: persistedAttempt.ticketPayload,
      p_products: persistedAttempt.products,
    }));
    // The recovered attempt carries its own identity; a fresh key is never minted.
    expect(mocks.getKey).not.toHaveBeenCalled();
  });
});
