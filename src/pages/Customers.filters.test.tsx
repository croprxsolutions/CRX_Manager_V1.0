import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
import { exportToCSV } from '../lib/csvExport';
import { downloadReportPdf } from '../lib/reportPdf';

vi.mock('../lib/csvExport', () => ({ exportToCSV: vi.fn(), fmtDateCSV: vi.fn() }));
vi.mock('../lib/reportPdf', () => ({ downloadReportPdf: vi.fn() }));

const {
  mockFrom,
  mockRpc,
  mockToast,
  mockCheckMutationResult,
  mockGetAssignmentKey,
  mockResetAssignmentKey,
  mockAuth,
  capturedChains,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockCheckMutationResult: vi.fn(),
  mockGetAssignmentKey: vi.fn(),
  mockResetAssignmentKey: vi.fn(),
  mockAuth: { profile: { id: 'admin-1', role: 'admin' } as { id: string; role: string } | null },
  capturedChains: [] as Array<{ table: string; chain: Record<string, unknown> }>,
}));

type QueryResult = { data: unknown; error: { message: string } | null; count?: number | null };

function buildChain(result: QueryResult): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  for (const method of ['select', 'update', 'eq', 'gt', 'is', 'in', 'order', 'limit', 'range']) {
    self[method] = vi.fn(() => self);
  }
  // The customer list pages with fetchAllRows; a reply that holds every counted
  // row ends the read in one request, as a small book does on the live server.
  const counted = result.count == null && Array.isArray(result.data) ? { ...result, count: result.data.length } : result;
  const promise = Promise.resolve(counted);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom },
  supabaseUntyped: { rpc: mockRpc },
  assertRpcResult: (data: unknown, rpcName: string) => {
    if (data === null || data === undefined) throw new Error(`${rpcName} returned no data`);
    return data;
  },
  checkMutationResult: mockCheckMutationResult,
  RpcErrorCodes: {
    ASSIGNMENT_SALES_REP_INACTIVE: 'ASSIGNMENT_SALES_REP_INACTIVE',
    ASSIGNMENT_CUSTOMER_SET_CHANGED: 'ASSIGNMENT_CUSTOMER_SET_CHANGED',
    ASSIGNMENT_REPLAY_PAYLOAD_MISMATCH: 'ASSIGNMENT_REPLAY_PAYLOAD_MISMATCH',
  },
  hasRpcCode: (error: unknown, code: string) => {
    const message = error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : String(error ?? '');
    return message === code || message.startsWith(`${code}:`) || message.startsWith(`${code} `);
  },
}));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: mockGetAssignmentKey, resetKey: mockResetAssignmentKey }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => mockAuth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/customers/BulkCustomerImport', () => ({
  default: ({ open, onSuccess }: { open: boolean; onSuccess: () => void }) =>
    open ? <button onClick={onSuccess}>Finish test import</button> : null,
}));

import Customers from './Customers';

const REP_A = '11111111-1111-4111-8111-111111111111';
const REP_B = '22222222-2222-4222-8222-222222222222';

function customer(overrides: Record<string, unknown>) {
  return {
    id: 'c-default', farm_name: 'Farm', contact_name: 'Contact', phone: '555-0000', email: null,
    crops: ['corn'], assigned_tier: 1, assigned_sales_rep: null, total_acres: 100, is_active: true,
    created_at: '2026-01-01T00:00:00Z', ...overrides,
  };
}

const book = [
  customer({ id: 'c-1', farm_name: 'Active Assigned Farm', assigned_sales_rep: REP_A }),
  customer({ id: 'c-2', farm_name: 'Active Unassigned Farm', assigned_sales_rep: null }),
  customer({ id: 'c-3', farm_name: 'Retired Farm', is_active: false, assigned_sales_rep: REP_B }),
];

const profileRows = [
  { id: REP_A, full_name: 'Dana Rep', role: 'sales_rep', is_active: true },
  { id: REP_B, full_name: 'Sam Rep', role: 'sales_rep', is_active: false },
  { id: '33333333-3333-4333-8333-333333333333', full_name: 'Alex Admin', role: 'admin', is_active: true },
];

function mockTables(
  customers: unknown[],
  count: number | null = null,
  customerResults: QueryResult[] = [{ data: customers, error: null, count }],
  profileResults: QueryResult[] = [{ data: profileRows, error: null }],
  invoiceResults: QueryResult[] = [{ data: [], error: null }],
) {
  const queues: Record<string, QueryResult[]> = {
    customers: [...customerResults],
    profile_public_view: [...profileResults],
    invoices: [...invoiceResults],
  };
  mockFrom.mockImplementation((table: string) => {
    const queue = queues[table] ?? [{ data: [], error: null }];
    const result = queue.length > 1 ? queue.shift()! : queue[0];
    const chain = buildChain(result);
    capturedChains.push({ table, chain });
    return chain;
  });
}

function renderCustomers() {
  return render(<MemoryRouter><Customers /></MemoryRouter>);
}

async function selectCustomer(farmName: string) {
  const farm = await screen.findByText(farmName);
  const row = farm.closest('tr');
  const checkbox = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(checkbox).toBeTruthy();
  fireEvent.click(checkbox!);
}

describe('Customers list filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedChains.splice(0);
    mockAuth.profile = { id: 'admin-1', role: 'admin' };
    mockGetAssignmentKey.mockReturnValue('assignment-key-1');
    mockCheckMutationResult.mockImplementation((result: QueryResult) => {
      if (result.error) throw result.error;
      if (result.data === null || result.data === undefined || (Array.isArray(result.data) && result.data.length === 0)) {
        throw new Error('Assign sales rep failed: no rows were affected. You may not have permission.');
      }
    });
    mockRpc.mockImplementation((_rpcName: string, args: { p_customer_ids: string[]; p_sales_rep_id: string }) => Promise.resolve({
      data: {
        success: true,
        assigned_count: args.p_customer_ids.length,
        customer_ids: [...args.p_customer_ids].sort(),
        sales_rep_id: args.p_sales_rep_id,
      },
      error: null,
    }));
    mockTables(book);
  });

  it('exports only the eligible search results to both CSV and PDF', async () => {
    renderCustomers();
    await screen.findByText('Active Assigned Farm');
    fireEvent.change(screen.getByPlaceholderText('Search customers...'), { target: { value: 'Unassigned' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    const onlyMatch = [expect.objectContaining({ id: 'c-2' })];
    expect(exportToCSV).toHaveBeenCalledWith(onlyMatch, expect.any(Array), 'customers');
    expect(downloadReportPdf).toHaveBeenCalledWith(expect.objectContaining({ data: onlyMatch }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Downloaded PDF with 1 customer(s)'));
  });

  it('assigns only the search match within the selected rep and profile filters', async () => {
    const rows = [
      customer({ id: 'a', farm_name: 'Test Plains', assigned_sales_rep: REP_A, phone: null }),
      customer({ id: 'b', farm_name: 'Test Prairie', assigned_sales_rep: REP_A, phone: null }),
      customer({ id: 'c', farm_name: 'Test Plains West', assigned_sales_rep: REP_A }),
      customer({ id: 'd', farm_name: 'Test Plains East', phone: null }),
    ];
    mockTables(rows);
    render(<MemoryRouter initialEntries={[`/customers?rep=${REP_A}&needs=missing-phone&q=test+plains`]}><Customers /></MemoryRouter>);
    await screen.findByText('Test Plains');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    expect(screen.getByText('Assign 1 selected customer to Dana Rep?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('assign_customers_sales_rep', expect.objectContaining({
      p_customer_ids: ['a'],
    })));
  });

  it('drops hidden checks when narrowing and clearing search, and deactivates only the remaining selection', async () => {
    renderCustomers();
    await screen.findByText('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));
    const search = screen.getByPlaceholderText('Search customers...');
    fireEvent.change(search, { target: { value: 'Unassigned' } });
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Sort by Farm Name/ }));
    expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate 1 customer' }));
    await waitFor(() => expect(mockCheckMutationResult).toHaveBeenCalled());
    const calls = capturedChains.filter(({ table }) => table === 'customers');
    expect(calls[1].chain.in).toHaveBeenCalledWith('id', ['c-2']);
  });

  // #4090: an unanswered open-invoice check is not the same as "no open invoices".
  describe('the open-invoice check before deactivating', () => {
    const okBook: QueryResult[] = [{ data: book, error: null }];
    const customerUpdates = () => capturedChains
      .filter(({ table, chain }) => table === 'customers' && vi.mocked(chain.update as () => void).mock.calls.length > 0);
    const confirmDeactivate = async () => {
      renderCustomers();
      await selectCustomer('Active Assigned Farm');
      fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
      fireEvent.click(screen.getByRole('button', { name: 'Deactivate 1 customer' }));
    };

    it.each([
      ['an error', { data: null, error: { message: 'invoice read failed' } }],
      ['no list', { data: null, error: null }],
    ])('stops when the check comes back with %s, and the same question retries it', async (_label, failure) => {
      mockTables(book, null, okBook, undefined, [failure, { data: [], error: null }]);
      await confirmDeactivate();
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/could not check for open invoices.*nothing was deactivated/i)));
      expect(customerUpdates()).toHaveLength(0);
      expect(screen.getByText('1 selected')).toBeInTheDocument();

      const retry = screen.getByRole('button', { name: 'Deactivate 1 customer' });
      await waitFor(() => expect(retry).toBeEnabled());
      fireEvent.click(retry);
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Deactivated 1 customer(s)'));
      expect(customerUpdates()).toHaveLength(1);
      expect(customerUpdates()[0].chain.in).toHaveBeenCalledWith('id', ['c-1']);
    });

    it('keeps the question open while the check runs, so "Keep active" never looks like a cancel', async () => {
      let answer!: (result: QueryResult) => void;
      const pending = new Promise<QueryResult>((resolve) => { answer = resolve; });
      const tables = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        const chain = tables(table);
        if (table === 'invoices') chain.then = pending.then.bind(pending);
        return chain;
      });
      await confirmDeactivate();
      fireEvent.click(screen.getByRole('button', { name: 'Keep customer active' }));
      expect(screen.getByRole('button', { name: 'Keep customer active' })).toBeInTheDocument();
      answer({ data: null, error: { message: 'invoice read failed' } });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/nothing was deactivated/i)));
      fireEvent.click(screen.getByRole('button', { name: 'Keep customer active' }));
      expect(screen.queryByRole('button', { name: 'Keep customer active' })).not.toBeInTheDocument();
      expect(customerUpdates()).toHaveLength(0);
    });

    it('refuses when a selected customer has an open invoice', async () => {
      mockTables(book, null, okBook, undefined, [{ data: [{ id: 'inv-1', customer_id: 'c-1' }], error: null }]);
      await confirmDeactivate();
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/have open invoices/i)));
      expect(customerUpdates()).toHaveLength(0);
    });

    it('deactivates when the check answers that there are none', async () => {
      await confirmDeactivate();
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Deactivated 1 customer(s)'));
      expect(customerUpdates()).toHaveLength(1);
    });
  });

  // #4089: rows the app has just called out of date must not be selectable until a fresh read succeeds.
  it.each([
    ['a refused assignment', { data: null, error: { message: 'ASSIGNMENT_CUSTOMER_SET_CHANGED: 0 of 1 active customers matched' } }],
    ['a saved assignment', undefined],
  ])('keeps bulk actions off after %s whose refresh failed, until a reload succeeds', async (_label, rpcResult) => {
    const failed: QueryResult = { data: null, error: { message: 'refresh failed' } };
    mockTables(book, null, [{ data: book, error: null }, failed, failed, { data: book, error: null }]);
    if (rpcResult) mockRpc.mockResolvedValue(rpcResult);
    renderCustomers();
    await selectCustomer('Active Unassigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    const noBulk = () => {
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      for (const name of ['Select All', 'Deactivate', 'Assign sales rep', 'Export CSV', 'Download PDF']) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      }
    };
    const reload = await screen.findByRole('button', { name: 'Reload customers' });
    expect(screen.getByText('Active Unassigned Farm')).toBeInTheDocument();
    noBulk();

    // A reload that fails too still leaves them off.
    fireEvent.click(reload);
    const tryAgain = await screen.findByRole('button', { name: 'Try again' });
    noBulk();

    fireEvent.click(tryAgain);
    fireEvent.click(await screen.findByRole('button', { name: 'Select All' }));
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload customers' })).not.toBeInTheDocument();
    // Reloading the list never sends the assignment again.
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it('offers no bulk selection on empty or inactive results and does not restore hidden checks', async () => {
    renderCustomers();
    await screen.findByText('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Search customers...'), { target: { value: 'nothing matches' } });
    expect(screen.queryByRole('button', { name: /select all/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getAllByRole('checkbox', { checked: false })).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'inactive' } });
    expect(screen.getByText('Retired Farm')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /select all/i })).not.toBeInTheDocument();
  });

  it('drops a checked customer that becomes inactive after an import refresh', async () => {
    const updated = book.map((c) => ({ ...c, is_active: false }));
    mockTables(book, null, [{ data: book, error: null }, { data: updated, error: null }]);
    renderCustomers();
    await screen.findByText('Active Assigned Farm');
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } });
    await selectCustomer('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Bulk Import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish test import' }));
    await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });

  it('defaults to the active book and can switch to inactive and all', async () => {
    renderCustomers();
    expect(await screen.findByText('Active Assigned Farm')).toBeInTheDocument();
    // Deactivated customers used to stay mixed into the list forever.
    expect(screen.queryByText('Retired Farm')).not.toBeInTheDocument();

    const statusFilter = screen.getByLabelText('Filter by status');
    fireEvent.change(statusFilter, { target: { value: 'inactive' } });
    expect(await screen.findByText('Retired Farm')).toBeInTheDocument();
    expect(screen.queryByText('Active Assigned Farm')).not.toBeInTheDocument();

    fireEvent.change(statusFilter, { target: { value: 'all' } });
    expect(await screen.findByText('Retired Farm')).toBeInTheDocument();
    expect(screen.getByText('Active Assigned Farm')).toBeInTheDocument();
  });

  it('filters by assigned rep and by unassigned, resolving rep names in the column', async () => {
    renderCustomers();
    // Rendered twice on purpose: once as the row's resolved rep name, once as
    // the filter option for that rep.
    await waitFor(() => expect(screen.getAllByText('Dana Rep')).toHaveLength(2));

    const repFilter = screen.getByLabelText('Filter by sales rep');
    fireEvent.change(repFilter, { target: { value: REP_A } });
    expect(await screen.findByText('Active Assigned Farm')).toBeInTheDocument();
    expect(screen.queryByText('Active Unassigned Farm')).not.toBeInTheDocument();

    fireEvent.change(repFilter, { target: { value: '__unassigned__' } });
    expect(await screen.findByText('Active Unassigned Farm')).toBeInTheDocument();
    expect(screen.queryByText('Active Assigned Farm')).not.toBeInTheDocument();
  });

  it('surfaces active customers with no sales rep and jumps to them', async () => {
    renderCustomers();
    expect(await screen.findByText(/1 active customer has no assigned sales rep/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
    await waitFor(() => expect(screen.queryByText('Active Assigned Farm')).not.toBeInTheDocument());
    expect(screen.getByText('Active Unassigned Farm')).toBeInTheDocument();
  });

  // Rendering 1,005 rows is heavy (~10x slower on a busy CI runner), so the test waits on the row count.
  const FULL_PAGE_TIMEOUT_MS = 20_000;

  // KI-32: the list was one request, which the server stops at 1,000 rows. The
  // in-memory server caps every reply the same way, so only a paged read shows all.
  it('shows every customer past the 1,000-row server cap', async () => {
    const big = Array.from({ length: 1005 }, (_, i) => customer({ id: `c-${String(i).padStart(4, '0')}`, farm_name: `Farm ${String(i).padStart(4, '0')}` }));
    mockFrom.mockImplementation((table: string) => (table === 'customers'
      ? buildInMemoryQuery(big)
      : buildChain({ data: profileRows, error: null })));
    renderCustomers();
    await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(1005), { timeout: FULL_PAGE_TIMEOUT_MS });
    expect(document.body).toHaveTextContent('Farm 1004');
  }, FULL_PAGE_TIMEOUT_MS);

  it('shows the bulk assignment action to admins only', async () => {
    mockAuth.profile = { id: REP_A, role: 'sales_rep' };
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    expect(screen.queryByRole('button', { name: 'Assign sales rep' })).not.toBeInTheDocument();
  });

  it('offers only active sales reps and confirms the selected count and target', async () => {
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));

    const dialog = screen.getByRole('dialog', { name: 'Assign sales representative' });
    const repSelect = within(dialog).getByLabelText('Sales representative');
    expect(within(repSelect).getByRole('option', { name: 'Dana Rep' })).toBeInTheDocument();
    expect(within(repSelect).queryByRole('option', { name: /Sam Rep/ })).not.toBeInTheDocument();
    expect(within(repSelect).queryByRole('option', { name: 'Alex Admin' })).not.toBeInTheDocument();

    fireEvent.change(repSelect, { target: { value: REP_A } });
    expect(within(dialog).getByText('Assign 1 selected customer to Dana Rep?')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Assign sales representative' })).not.toBeInTheDocument();
    expect(capturedChains
      .filter(({ table }) => table === 'customers')
      .some(({ chain }) => (chain.update as ReturnType<typeof vi.fn>).mock.calls.length > 0))
      .toBe(false);
  });

  it.each([
    ['query error', { data: null, error: { message: 'directory unavailable' } }],
    ['no-data response', { data: null, error: null }],
  ])('fails closed and retries when the active sales-rep directory returns a %s', async (_case, failedResult) => {
    mockTables(book, book.length, [{ data: book, error: null, count: book.length }], [
      failedResult,
      { data: profileRows, error: null },
    ]);
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));

    const dialog = screen.getByRole('dialog', { name: 'Assign sales representative' });
    const repSelect = within(dialog).getByLabelText('Sales representative');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/could not be loaded/i);
    expect(repSelect).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Assign customers' })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry loading sales reps' }));

    await waitFor(() => expect(within(repSelect).getByRole('option', { name: 'Dana Rep' })).toBeInTheDocument());
    expect(repSelect).toBeEnabled();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('assigns the selected active customers, verifies the mutation, refetches, and clears selection', async () => {
    const assignedBook = book.map((row) => (
      row.id === 'c-2' ? { ...row, assigned_sales_rep: REP_A } : row
    ));
    mockTables(book, book.length, [
      { data: book, error: null, count: book.length },
      { data: assignedBook, error: null, count: assignedBook.length },
    ]);
    renderCustomers();
    await selectCustomer('Active Unassigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Assigned 1 customer to Dana Rep'));
    expect(mockRpc).toHaveBeenCalledWith('assign_customers_sales_rep', {
      p_customer_ids: ['c-2'],
      p_sales_rep_id: REP_A,
      p_idempotency_key: 'assignment-key-1',
    });
    const customerChains = capturedChains.filter(({ table }) => table === 'customers');
    expect(customerChains).toHaveLength(2);
    expect(mockCheckMutationResult).not.toHaveBeenCalled();
    expect(mockResetAssignmentKey).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  });

  it('keeps the assignment retryable when the atomic RPC rejects an inactive rep', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'ASSIGNMENT_SALES_REP_INACTIVE' } });
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    const repSelect = screen.getByLabelText('Sales representative');
    await waitFor(() => expect(within(repSelect).getByRole('option', { name: 'Dana Rep' })).toBeInTheDocument());
    fireEvent.change(repSelect, { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/no longer active/i)));
    expect(capturedChains.filter(({ table }) => table === 'customers')).toHaveLength(1);
    expect(mockResetAssignmentKey).not.toHaveBeenCalled();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Assign sales representative' })).toBeInTheDocument();
  });

  it('does not report success or leave stale ownership when the post-assignment refetch fails', async () => {
    mockTables(book, book.length, [
      { data: book, error: null, count: book.length },
      { data: null, error: { message: 'refresh failed' } },
    ]);
    renderCustomers();
    await selectCustomer('Active Unassigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/saved.*refresh/i)));
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.any(String));
    expect(within(screen.getByText('Active Unassigned Farm').closest('tr')!).getByText('Dana Rep')).toBeInTheDocument();
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
    expect(mockResetAssignmentKey).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['empty RPC response', { data: null, error: null }],
    ['network failure', { data: null, error: { message: 'network failed' } }],
  ])('keeps the selection retryable and never reports success after %s', async (_label, mutationResult) => {
    mockRpc.mockResolvedValue(mutationResult);
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.any(String)));
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.any(String));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Assign sales representative' })).toBeInTheDocument();
    expect(capturedChains.filter(({ table }) => table === 'customers')).toHaveLength(1);
    expect(mockResetAssignmentKey).not.toHaveBeenCalled();
  });

  it('clears an ambiguous selection after an exact-set change so an inactive row cannot poison retries', async () => {
    const refreshedBook = book.map((row) => (
      row.id === 'c-2' ? { ...row, is_active: false } : row
    ));
    mockTables(book, book.length, [
      { data: book, error: null, count: book.length },
      { data: refreshedBook, error: null, count: refreshedBook.length },
    ]);
    mockRpc.mockResolvedValue({
      data: null,
      error: { message: 'ASSIGNMENT_CUSTOMER_SET_CHANGED: 1 of 2 active customers matched; no assignments were saved' },
    });
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    await selectCustomer('Active Unassigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/nothing was assigned.*reselect active customers.*refreshed list/i),
    ));
    expect(mockRpc).toHaveBeenCalledWith('assign_customers_sales_rep', {
      p_customer_ids: ['c-1', 'c-2'],
      p_sales_rep_id: REP_A,
      p_idempotency_key: 'assignment-key-1',
    });
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.any(String));
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Assign sales representative' })).not.toBeInTheDocument();
    expect(screen.queryByText('Active Unassigned Farm')).not.toBeInTheDocument();
    expect(capturedChains.filter(({ table }) => table === 'customers')).toHaveLength(2);
    expect(mockResetAssignmentKey).toHaveBeenCalledTimes(1);
  });

  it('reports a required reload instead of claiming a refreshed selection when set-change recovery fails', async () => {
    mockTables(book, book.length, [
      { data: book, error: null, count: book.length },
      { data: null, error: { message: 'refresh failed' } },
    ]);
    mockRpc.mockResolvedValue({
      data: null,
      error: { message: 'ASSIGNMENT_CUSTOMER_SET_CHANGED: 1 of 2 active customers matched; no assignments were saved' },
    });
    renderCustomers();
    await selectCustomer('Active Assigned Farm');
    await selectCustomer('Active Unassigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/could not refresh.*reload/i),
    ));
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.stringMatching(/reselect.*refreshed/i));
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Assign sales representative' })).not.toBeInTheDocument();
    expect(capturedChains.filter(({ table }) => table === 'customers')).toHaveLength(2);
    expect(mockResetAssignmentKey).toHaveBeenCalledTimes(1);
  });

  it('rotates the rejected key after a replay-payload mismatch so the same intent can retry', async () => {
    const assignedBook = book.map((row) => (
      row.id === 'c-2' ? { ...row, assigned_sales_rep: REP_A } : row
    ));
    mockTables(book, book.length, [
      { data: book, error: null, count: book.length },
      { data: assignedBook, error: null, count: assignedBook.length },
    ]);
    mockGetAssignmentKey
      .mockReturnValueOnce('assignment-key-rejected')
      .mockReturnValue('assignment-key-retry');
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'ASSIGNMENT_REPLAY_PAYLOAD_MISMATCH: key belongs to another assignment' },
    });
    renderCustomers();
    await selectCustomer('Active Unassigned Farm');
    fireEvent.click(screen.getByRole('button', { name: 'Assign sales rep' }));
    fireEvent.change(screen.getByLabelText('Sales representative'), { target: { value: REP_A } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/selection changed/i)));
    expect(mockResetAssignmentKey).toHaveBeenCalledTimes(1);
    expect(screen.getByText('1 selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Assign customers' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Assigned 1 customer to Dana Rep'));
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'assign_customers_sales_rep', expect.objectContaining({
      p_idempotency_key: 'assignment-key-rejected',
    }));
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'assign_customers_sales_rep', expect.objectContaining({
      p_idempotency_key: 'assignment-key-retry',
    }));
    expect(mockResetAssignmentKey).toHaveBeenCalledTimes(2);
  });

  it('labels every core profile gap without implying compliance or credit checks', async () => {
    const readinessBook = [
      customer({ id: 'gap-rep', farm_name: 'Missing Rep Farm', assigned_sales_rep: null, email: 'rep@example.com' }),
      customer({ id: 'gap-phone', farm_name: 'Missing Phone Farm', assigned_sales_rep: REP_A, phone: null, email: 'phone@example.com' }),
      customer({ id: 'gap-email', farm_name: 'Missing Email Farm', assigned_sales_rep: REP_A, email: null }),
      customer({ id: 'gap-crops', farm_name: 'Missing Crops Farm', assigned_sales_rep: REP_A, email: 'crops@example.com', crops: [] }),
      customer({ id: 'ready', farm_name: 'Ready Farm', assigned_sales_rep: REP_A, email: 'ready@example.com' }),
    ];
    mockTables(readinessBook, readinessBook.length);
    renderCustomers();

    const expectations = [
      ['Missing Rep Farm', 'Missing rep'],
      ['Missing Phone Farm', 'Missing phone'],
      ['Missing Email Farm', 'Missing email'],
      ['Missing Crops Farm', 'Missing crops'],
      ['Ready Farm', 'Core profile ready'],
    ];
    for (const [farmName, label] of expectations) {
      const farm = await screen.findByText(farmName);
      expect(within(farm.closest('tr')!).getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText(/license|compliance|credit checked/i)).not.toBeInTheDocument();
  });

  it('filters independently for each core profile gap and ready records', async () => {
    const readinessBook = [
      customer({ id: 'gap-rep', farm_name: 'Missing Rep Farm', assigned_sales_rep: null, email: 'rep@example.com' }),
      customer({ id: 'gap-phone', farm_name: 'Missing Phone Farm', assigned_sales_rep: REP_A, phone: null, email: 'phone@example.com' }),
      customer({ id: 'gap-email', farm_name: 'Missing Email Farm', assigned_sales_rep: REP_A, email: null }),
      customer({ id: 'gap-crops', farm_name: 'Missing Crops Farm', assigned_sales_rep: REP_A, email: 'crops@example.com', crops: [] }),
      customer({ id: 'ready', farm_name: 'Ready Farm', assigned_sales_rep: REP_A, email: 'ready@example.com' }),
    ];
    mockTables(readinessBook, readinessBook.length);
    renderCustomers();
    await screen.findByText('Ready Farm');

    const needsFilter = screen.getByLabelText('Filter by profile needs');
    expect(needsFilter).toHaveClass('min-h-11');
    const cases = [
      ['missing-rep', 'Missing Rep Farm'],
      ['missing-phone', 'Missing Phone Farm'],
      ['missing-email', 'Missing Email Farm'],
      ['missing-crops', 'Missing Crops Farm'],
      ['ready', 'Ready Farm'],
    ];
    for (const [value, visibleFarm] of cases) {
      fireEvent.change(needsFilter, { target: { value } });
      expect(await screen.findByText(visibleFarm)).toBeInTheDocument();
      for (const [, otherFarm] of cases) {
        if (otherFarm !== visibleFarm) expect(screen.queryByText(otherFarm)).not.toBeInTheDocument();
      }
    }
  });

  it('an empty list says the search or filters hide the customers, and Clear filters restores the default view', async () => {
    renderCustomers();
    await screen.findByText('Active Assigned Farm');

    fireEvent.change(screen.getByLabelText('Filter by tier'), { target: { value: '3' } });
    fireEvent.change(screen.getByPlaceholderText('Search customers...'), { target: { value: 'Active' } });
    expect(await screen.findByText('No customers match your search or filters')).toBeInTheDocument();
    expect(screen.queryByText('No customers yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Active Assigned Farm')).toBeInTheDocument();
    expect(screen.getByText('Active Unassigned Farm')).toBeInTheDocument();
    // The default view stays the active book.
    expect(screen.queryByText('Retired Farm')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Filter by tier')).toHaveValue('');
    expect(screen.getByPlaceholderText('Search customers...')).toHaveValue('');
  });

  it('says "No customers yet" only when there are none on file', async () => {
    mockTables([]);
    renderCustomers();
    expect(await screen.findByText('No customers yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('Back from a customer brings back the search, filters and sort', async () => {
    function CustomerPage() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate(-1)}>Back to list</button>;
    }
    render(
      <MemoryRouter initialEntries={['/customers']}>
        <Routes>
          <Route path="/customers" element={<Customers />} />
          <Route path="/customers/:id" element={<CustomerPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Active Assigned Farm');
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } });
    fireEvent.change(screen.getByPlaceholderText('Search customers...'), { target: { value: 'Farm' } });
    fireEvent.click(screen.getByRole('button', { name: /Sort by Farm Name/ }));
    fireEvent.click(screen.getByRole('button', { name: /Sort by Farm Name/ }));

    fireEvent.click(await screen.findByText('Retired Farm'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to list' }));

    expect(await screen.findByText('Retired Farm')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter by status')).toHaveValue('all');
    expect(screen.getByPlaceholderText('Search customers...')).toHaveValue('Farm');
    expect(screen.getByRole('button', { name: /Sort by Farm Name, sorted descending/ })).toBeInTheDocument();
    const farms = screen.getAllByText(/ Farm$/).map((el) => el.textContent);
    expect(farms).toEqual(['Retired Farm', 'Active Unassigned Farm', 'Active Assigned Farm']);
  });

  it('opens with the filters a link or Back put in the address', async () => {
    render(<MemoryRouter initialEntries={['/customers?status=inactive']}><Customers /></MemoryRouter>);
    expect(await screen.findByText('Retired Farm')).toBeInTheDocument();
    expect(screen.queryByText('Active Assigned Farm')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Filter by status')).toHaveValue('inactive');
  });

  it('a phone number dials when tapped, without opening the customer', async () => {
    renderCustomers();
    await screen.findByText('Active Assigned Farm');
    const links = screen.getAllByRole('link', { name: '555-0000' });
    expect(links[0]).toHaveAttribute('href', 'tel:5550000');
  });

  describe('on a phone', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 767px)', media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      }));
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('shows each customer as a card with the phone one tap away, not a wide table', async () => {
      renderCustomers();
      const name = await screen.findByText('Active Assigned Farm');
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      const card = name.closest('li')!;
      expect(within(card).getByText('Dana Rep')).toBeInTheDocument();
      expect(within(card).getByText('Tier 1')).toBeInTheDocument();
      expect(within(card).getByRole('link', { name: '555-0000' })).toHaveAttribute('href', 'tel:5550000');
    });
  });
});
