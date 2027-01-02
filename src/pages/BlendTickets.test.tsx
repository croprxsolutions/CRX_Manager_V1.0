import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Column } from '../components/ui/DataTable';
import type { BlendTicket } from '../types';

const {
  mockFrom,
  mockInvoke,
  mockToast,
  mockCheckMutationResult,
  mockDownloadReportPdf,
  mockAuth,
  selectedTicket,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockInvoke: vi.fn(),
  mockDownloadReportPdf: vi.fn(),
  mockToast: vi.fn(),
  mockCheckMutationResult: vi.fn(),
  mockAuth: { role: 'admin', profile: { id: 'admin-1' } },
  selectedTicket: {
    id: 'ticket-1',
    ticket_number: 'BT-DELETE-1',
    ticket_date: '2026-11-26',
    status: 'completed',
    review_status: 'approved',
    order_link_status: 'unlinked',
    payment_status: 'unbilled',
    ocr_confidence_score: 100,
    customer: null,
    driver_name: null,
    uploaded_by: null,
    reviewed_by: null,
    salesman_id: null,
  },
}));

type QueryChain = Record<string, ReturnType<typeof vi.fn>> & PromiseLike<{ data: unknown; error: unknown }>;

// Like the real server: any single request returns at most this many rows.
const SERVER_ROW_CAP = 1000;

function buildChain(result: { data: unknown; error: unknown; count?: number }): QueryChain {
  const self: Record<string, unknown> = {};
  let limitN: number | null = null;
  for (const method of [
    'select', 'update', 'eq', 'is', 'in', 'order',
  ]) {
    self[method] = vi.fn(() => self);
  }
  // .limit(n) caps the response at n rows, as the server does.
  self.limit = vi.fn((n: number) => {
    limitN = n;
    return self;
  });
  const capped = (rows: unknown[]) => rows.slice(0, Math.min(SERVER_ROW_CAP, limitN ?? Infinity));
  // The list reads page by page with .range(from, to); serve each page as a slice
  // of the rows, so any number of page requests ends on an empty page.
  self.range = vi.fn((from: number, to: number) => Promise.resolve(
    Array.isArray(result.data)
      ? { data: capped(result.data.slice(from, to + 1)), error: result.error }
      : result,
  ));
  // An unpaged read (awaited without .range) is cut off at the server row cap,
  // so a single-request read cannot pass for a full one.
  self.then = (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => Promise.resolve(
    Array.isArray(result.data) ? { ...result, data: capped(result.data) } : result,
  ).then(onFulfilled, onRejected);
  return self as QueryChain;
}

/** The blend_tickets table: list reads page through the rows; an update goes to `mutation`. */
function ticketTable(rows: unknown[], mutation: QueryChain): QueryChain {
  const table = buildChain({ data: rows, error: null });
  table.update = vi.fn(() => mutation);
  return table;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: vi.fn(), functions: { invoke: mockInvoke } },
  checkMutationResult: mockCheckMutationResult,
  assertRpcResult: vi.fn((data) => data),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => mockAuth,
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('../hooks/useOCRThresholds', () => ({
  useOCRThresholds: () => ({ needs_review: 70 }),
}));

vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'idem-1', resetKey: vi.fn() }),
}));
vi.mock('../components/ui/PageHeader', () => ({
  default: ({ actions }: { actions?: ReactNode }) => <div>{actions}</div>,
}));
vi.mock('../components/ui/DataTable', () => ({
  default: ({ data, columns }: { data: BlendTicket[]; columns: Column<BlendTicket>[] }) => (
    <>
      <div>ticket table: {data.length} rows</div>
      {data.slice(0, 3).map(row => (
        <div key={row.id}>
          {columns.find(column => column.key === '_select')?.render?.(row)}
          <div aria-label={`Uploader for ${row.ticket_number}`}>
            {columns.find(column => column.key === 'uploaded_by')?.render?.(row)}
          </div>
        </div>
      ))}
    </>
  ),
}));
vi.mock('../components/ui/BulkDeleteConfirmModal', () => ({
  default: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) => open
    ? <button onClick={onConfirm}>Confirm bulk delete</button>
    : null,
}));
vi.mock('../components/blendtickets/ManualTicketCreate', () => ({
  ManualTicketCreate: ({ customers, onLateSave }: { customers: unknown[]; onLateSave: () => void }) => (
    <div>manual create: {customers.length} customers<button onClick={onLateSave}>late save</button></div>
  ),
}));
vi.mock('../lib/reportPdf', () => ({ downloadReportPdf: mockDownloadReportPdf }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/errorSanitizer', () => ({
  sanitizeError: (error: unknown) => error instanceof Error ? error.message : 'Request failed',
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import { BlendTickets } from './BlendTickets';
import { supabase } from '../lib/db';

function renderPage() {
  return render(<MemoryRouter><BlendTickets /></MemoryRouter>);
}

async function selectAllTickets() {
  fireEvent.click(await screen.findByRole('button', { name: 'Select All' }));
}

describe('BlendTickets bulk-delete downstream guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckMutationResult.mockImplementation(({ data, error }: { data: unknown[] | null; error: unknown }) => {
      if (error) throw error;
      if (!data?.length) throw new Error('No rows affected');
    });
  });

  it('refuses deletion with a friendly message when a selected ticket has an application record', async () => {
    const customerLoad = buildChain({ data: [], error: null });
    const applicationRecordLookup = buildChain({ data: [{ source_id: 'ticket-1' }], error: null });
    const deleteMutation = buildChain({ data: [{ id: 'ticket-1' }], error: null });
    const tickets = ticketTable([selectedTicket], deleteMutation);
    mockFrom.mockImplementation((table: string) => {
      if (table === 'customers') return customerLoad;
      if (table === 'application_records') return applicationRecordLookup;
      if (table === 'blend_tickets') return tickets;
      return buildChain({ data: [], error: null });
    });

    renderPage();
    await selectAllTickets();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tickets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk delete' }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        'error',
        'Reverse the application records linked to the selected blend tickets before deleting them.',
      );
    });
    expect(applicationRecordLookup.select).toHaveBeenCalledWith('source_id');
    expect(applicationRecordLookup.eq).toHaveBeenCalledWith('source_type', 'blend_ticket');
    expect(applicationRecordLookup.in).toHaveBeenCalledWith('source_id', ['ticket-1']);
    expect(applicationRecordLookup.limit).toHaveBeenCalledWith(1);
    expect(tickets.update).not.toHaveBeenCalled();
  });

  it('continues to the soft delete when no selected ticket has an application record', async () => {
    const customerLoad = buildChain({ data: [], error: null });
    const applicationRecordLookup = buildChain({ data: [], error: null });
    const deleteMutation = buildChain({ data: [{ id: 'ticket-1' }], error: null });
    const tickets = ticketTable([selectedTicket], deleteMutation);
    mockFrom.mockImplementation((table: string) => {
      if (table === 'customers') return customerLoad;
      if (table === 'application_records') return applicationRecordLookup;
      if (table === 'blend_tickets') return tickets;
      return buildChain({ data: [], error: null });
    });

    renderPage();
    await selectAllTickets();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tickets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk delete' }));

    await waitFor(() => {
      expect(tickets.update).toHaveBeenCalledWith({ deleted_at: expect.any(String) }, { count: 'exact' });
      expect(mockToast).toHaveBeenCalledWith('success', 'Deleted 1 ticket(s)');
    });
    expect(mockCheckMutationResult).toHaveBeenCalledWith(
      { data: [{ id: 'ticket-1' }], error: null },
      'Delete blend tickets',
    );
  });

  it.each([
    { count: 3, returned: [{ id: 'ticket-1' }], error: null, toast: 'warning', message: 'Deleted 3 of 5; 2 could not be deleted' },
    { count: 0, returned: [], error: null, toast: 'error', message: 'Deleted 0 of 5; 5 could not be deleted' },
    { count: 0, returned: [], error: new Error('Request failed'), toast: 'error', message: 'Request failed' },
  ])('reports the mutation outcome as "$message"', async ({ count, returned, error, toast, message }) => {
    const ids = ['ticket-1', 'ticket-2', 'ticket-3', 'ticket-4', 'ticket-5'];
    const mutation = buildChain({ count, data: returned, error });
    const tickets = ticketTable(ids.map(id => ({ ...selectedTicket, id })), mutation);
    mockFrom.mockImplementation((table: string) => table === 'blend_tickets' ? tickets : buildChain({ data: [], error: null }));
    renderPage();
    await selectAllTickets();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tickets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk delete' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith(toast, message));
    expect(mutation.in).toHaveBeenCalledExactlyOnceWith('id', ids);
  });

  it('keeps the remaining ticket selected after a partial delete with a capped response', async () => {
    const rows = [1, 2, 3, 4].map(n => ({ ...selectedTicket, id: `ticket-${n}`, ticket_number: `BT-${n}` }));
    const mutation = buildChain({ count: 2, data: [{ id: 'ticket-1' }], error: null });
    const tickets = ticketTable(rows, mutation);
    tickets.range.mockResolvedValueOnce({ data: rows, count: 4, error: null })
      .mockResolvedValueOnce({ data: rows.slice(2), count: 2, error: null });
    const empty = buildChain({ data: [], error: null });
    mockFrom.mockImplementation((table: string) => table === 'blend_tickets' ? tickets : empty);
    renderPage();

    for (const number of [1, 2, 3]) {
      fireEvent.click(await screen.findByRole('checkbox', { name: `Select ticket BT-${number}` }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tickets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk delete' }));

    expect(await screen.findByText('ticket table: 2 rows')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select ticket BT-3' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select ticket BT-4' })).not.toBeChecked();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith('warning', 'Deleted 2 of 3; 1 could not be deleted');
  });
});

/** The read began at row 0 and requested a later page that reaches rows 1,000-1,499. */
function expectReadPastServerCap(calls: unknown[][]) {
  expect(calls[0]).toEqual([0, SERVER_ROW_CAP - 1]);
  expect(calls.length).toBeGreaterThanOrEqual(2);
  const [from, to] = calls[1] as [number, number];
  expect(from).toBeGreaterThan(0);
  expect(from).toBeLessThanOrEqual(SERVER_ROW_CAP);
  expect(to).toBeGreaterThanOrEqual(1499);
}

describe("BlendTickets with another rep's tickets selected (#3419)", () => {
  const rows = [
    { ...selectedTicket, id: 'mine', ticket_number: 'BT-MINE', review_status: 'unreviewed', uploaded_by: 'rep-b' },
    { ...selectedTicket, id: 'shared', ticket_number: 'BT-SHARED', review_status: 'unreviewed', uploaded_by: 'boss' },
    { ...selectedTicket, id: 'theirs', ticket_number: 'BT-THEIRS', review_status: 'unreviewed', uploaded_by: 'rep-a' },
  ];
  function loadAs(role: string, profileError: Error | null = null, salesman: string | null = null,
    deletion: { data: unknown[]; count: number; error: null } = { data: [], count: 0, error: null }) {
    Object.assign(mockAuth, { role, profile: { id: 'rep-b' } });
    const tickets = ticketTable(rows.map(r => r.id === 'mine' ? { ...r, salesman_id: salesman } : r), buildChain(deletion));
    mockFrom.mockImplementation((table: string) => {
      if (table === 'blend_tickets') return tickets;
      if (table === 'profile_public_view') return buildChain({ data: profileError ? null : [
        { id: 'rep-a', full_name: 'A', role: 'sales_rep' }, { id: 'rep-b', full_name: 'B', role: 'sales_rep' }, { id: 'boss', full_name: 'C', role: 'admin' },
      ], error: profileError });
      return buildChain({ data: [], error: null });
    });
    renderPage();
  }
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { Object.assign(mockAuth, { role: 'admin', profile: { id: 'admin-1' } }); });

  it('counts only the tickets the rep may change, blocks Delete and says why', async () => {
    loadAs('sales_rep');
    await selectAllTickets();
    expect(screen.getByRole('button', { name: /Approve.*2/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete Tickets' })).toBeDisabled();
    expect(screen.getByRole('status', { name: 'Selection limits' })).toHaveTextContent('1 selected ticket belongs to another sales rep.');
    fireEvent.click(screen.getByRole('button', { name: /Approve.*2/ }));
    const rpc = supabase.rpc as unknown as ReturnType<typeof vi.fn>;
    rpc.mockResolvedValue({ data: { approved_count: 2 }, error: null });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /approve/i }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('batch_approve_blend_tickets', expect.objectContaining({ p_ticket_ids: ['mine', 'shared'] })));
  });

  it('allows Delete again once the other ticket is unselected', async () => {
    loadAs('sales_rep');
    await selectAllTickets();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select ticket BT-THEIRS' }));
    expect(screen.getByRole('button', { name: 'Delete Tickets' })).toBeEnabled();
    expect(screen.queryByText(/belongs to another/)).not.toBeInTheDocument();
  });

  it('does not count a ticket the rep entered that names someone else', async () => {
    loadAs('sales_rep', null, 'rep-a');
    await selectAllTickets();
    expect(screen.getByRole('button', { name: /Approve.*1/ })).toBeEnabled();
    expect(screen.getByRole('status', { name: 'Selection limits' })).toHaveTextContent('2 selected tickets belong to another sales rep.');
  });

  it('leaves the buttons on when names could not be loaded, and explains a delete the database refused', async () => {
    loadAs('sales_rep', new Error('Profile lookup failed'));
    await selectAllTickets();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tickets' }));
    mockCheckMutationResult.mockImplementationOnce(() => { throw new Error('No rows affected'); });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk delete' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error',
      'Deleted 0 of 3; 3 could not be deleted. A ticket that belongs to another sales rep can only be deleted by them or an admin'));
  });

  it('explains the rest when only some of the tickets were deleted', async () => {
    loadAs('sales_rep', new Error('Profile lookup failed'), null, { data: [{ id: 'mine' }], count: 1, error: null });
    await selectAllTickets();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tickets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk delete' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning',
      'Deleted 1 of 3; 2 could not be deleted. A ticket that belongs to another sales rep can only be deleted by them or an admin'));
  });

  it('leaves an admin unrestricted', async () => {
    loadAs('admin');
    await selectAllTickets();
    expect(screen.getByRole('button', { name: /Approve.*3/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete Tickets' })).toBeEnabled();
  });
});

describe('BlendTickets list reads every row', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads all 1,500 tickets and 1,500 active customers, past the 1,000-row server cap', async () => {
    const manyTickets = Array.from({ length: 1500 }, (_, i) => ({
      ...selectedTicket,
      id: `ticket-${i}`,
      ticket_number: `BT-${i}`,
    }));
    const manyCustomers = Array.from({ length: 1500 }, (_, i) => ({ id: `customer-${i}`, farm_name: `Farm ${i}` }));
    const tickets = ticketTable(manyTickets, buildChain({ data: [], error: null }));
    const customers = buildChain({ data: manyCustomers, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'blend_tickets') return tickets;
      if (table === 'customers') return customers;
      return buildChain({ data: [], error: null });
    });

    renderPage();

    expect(await screen.findByText('ticket table: 1500 rows')).toBeInTheDocument();
    // The first page stops at the server cap, so the read must ask again for rows
    // past row 1,000 (exact later ranges are pagedRead's business: seam overlap).
    expectReadPastServerCap(tickets.range.mock.calls);
    expect(tickets.order).toHaveBeenCalledWith('id');
    expect(tickets.limit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Create Manual/ }));
    expect(await screen.findByText('manual create: 1500 customers')).toBeInTheDocument();
    // The customer read pages too: an unpaged or .limit(500) read would stop at
    // 1,000 or 500 rows in this mock, exactly as the server does.
    expectReadPastServerCap(customers.range.mock.calls);
    expect(customers.limit).not.toHaveBeenCalled();
    expect(customers.order).toHaveBeenCalledWith('farm_name');
    expect(customers.order).toHaveBeenCalledWith('id');
    expect(mockToast).not.toHaveBeenCalled();
  }, 30000);
});

describe('BlendTickets manual entry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers Create Manual and no Upload Tickets, also on the empty list', async () => {
    mockFrom.mockImplementation(() => buildChain({ data: [], error: null }));

    renderPage();

    expect(await screen.findByText('No blend tickets found')).toBeInTheDocument();
    expect(screen.getByText('Create your first blend ticket to get started')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upload Tickets/ })).not.toBeInTheDocument();
    expect(mockFrom).not.toHaveBeenCalledWith('ocr_processing_queue');
    expect(screen.getAllByRole('button', { name: /Create Manual/ })).toHaveLength(2);
    // The empty-state button opens the manual form.
    fireEvent.click(screen.getAllByRole('button', { name: /Create Manual/ })[1]);
    expect(await screen.findByText(/manual create:/)).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

describe('BlendTickets office list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function loadTickets(rows: unknown[]) {
    const tickets = buildChain({ data: rows, error: null });
    const empty = buildChain({ data: [], error: null });
    mockFrom.mockImplementation((table: string) => table === 'blend_tickets' ? tickets : empty);
  }

  it.each([
    { profiles: null, error: new Error('Uploader lookup failed'), label: 'Uploader name could not be loaded' },
    { profiles: [], error: null, label: '-' },
    { profiles: [{ id: 'uploader-1', full_name: 'Pat User' }], error: null, label: 'Pat User' },
  ])('distinguishes an unavailable uploader lookup from a missing or present name ($label)', async ({ profiles, error, label }) => {
    const tickets = buildChain({ data: [
      { ...selectedTicket, uploaded_by: 'uploader-1' },
      { ...selectedTicket, id: 'ticket-2', ticket_number: 'BT-NO-UPLOADER' },
    ], error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'blend_tickets') return tickets;
      if (table === 'profile_public_view') return buildChain({ data: profiles, error });
      return buildChain({ data: [], error: null });
    });
    renderPage();

    expect(await screen.findByLabelText('Uploader for BT-DELETE-1')).toHaveTextContent(label);
    expect(screen.getByLabelText('Uploader for BT-NO-UPLOADER')).toHaveTextContent(/^-$/);
    expect(screen.getByText('ticket table: 2 rows')).toBeInTheDocument();
  });

  it('keeps the office list usable when a reviewer and salesperson lookup fails on a ticket with no uploader', async () => {
    const tickets = buildChain({
      data: [{ ...selectedTicket, reviewed_by: 'reviewer-1', salesman_id: 'salesperson-1' }],
      error: null,
    });
    const profiles = buildChain({ data: null, error: new Error('Profile lookup failed') });
    const empty = buildChain({ data: [], error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'blend_tickets') return tickets;
      if (table === 'profile_public_view') return profiles;
      return empty;
    });
    renderPage();

    expect(await screen.findByText('ticket table: 1 rows')).toBeInTheDocument();
    expect(profiles.in).toHaveBeenCalledWith('id', ['reviewer-1', 'salesperson-1']);
    expect(screen.getByLabelText('Uploader for BT-DELETE-1')).toHaveTextContent(/^-$/);
    expect(screen.getByRole('searchbox', { name: 'Search tickets' })).toBeEnabled();
  });

  it('refreshes the list after a late save, and a failed refresh leaves the open form and the list alone', async () => {
    loadTickets([selectedTicket]);
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Create Manual' }))[0]);

    loadTickets([selectedTicket, { ...selectedTicket, id: 'b', ticket_number: 'LATE' }]);
    fireEvent.click(screen.getByRole('button', { name: 'late save' }));
    expect(await screen.findByText('ticket table: 2 rows')).toBeInTheDocument();

    const broken = buildChain({ data: null, error: new Error('read failed') });
    mockFrom.mockClear();
    mockFrom.mockImplementation(() => broken);
    fireEvent.click(screen.getByRole('button', { name: 'late save' }));
    await waitFor(() => expect(mockFrom).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByText(/manual create/)).toBeInTheDocument();
    expect(screen.getByText('ticket table: 2 rows')).toBeInTheDocument();
  });

  it('filters as the user types and only announces the final count after a pause', async () => {
    loadTickets([selectedTicket, { ...selectedTicket, id: 'b', ticket_number: 'OTHER' }]);
    renderPage();
    const search = await screen.findByRole('searchbox', { name: 'Search tickets' });
    const announcement = screen.getByRole('status', { name: '' });
    await waitFor(() => expect(announcement).toHaveTextContent('Showing 2 of 2 tickets'));

    vi.useFakeTimers();
    try {
      fireEvent.change(search, { target: { value: 'OTHER' } });
      expect(screen.getByText('ticket table: 1 rows')).toBeInTheDocument();
      expect(announcement).toHaveTextContent('Showing 2 of 2 tickets');
      act(() => { vi.advanceTimersByTime(250); });
      fireEvent.change(search, { target: { value: 'OTHERZ' } });
      expect(screen.getByText('No blend tickets found')).toBeInTheDocument();
      expect(screen.getByText('Showing 0 of 2 tickets')).toBeVisible();
      act(() => { vi.advanceTimersByTime(250); });
      expect(announcement).toHaveTextContent('Showing 2 of 2 tickets');
      act(() => { vi.advanceTimersByTime(50); });
      expect(announcement).toHaveTextContent('Showing 0 of 2 tickets');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { chip: /Low Confidence/, count: 1 },
    { chip: /Duplicates/, count: 2 },
    { chip: /Needs Review/, count: 1 },
  ])('shows the full queue named by $chip and clears the filter', async ({ chip, count }) => {
    loadTickets([
      { ...selectedTicket, id: 'a', ticket_number: 'DUP-1' },
      { ...selectedTicket, id: 'b', ticket_number: 'DUP-1', ocr_confidence_score: 40 },
      { ...selectedTicket, id: 'c', ticket_number: 'UNIQUE', review_status: 'unreviewed' },
      { ...selectedTicket, id: 'd', ticket_number: 'MANUAL', ocr_confidence_score: 0 },
    ]);
    renderPage();

    const quickFilter = await screen.findByRole('button', { name: chip });
    fireEvent.change(screen.getByPlaceholderText(/Search tickets/i), { target: { value: 'no match' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by payment status' }), { target: { value: 'billed' } });
    fireEvent.click(quickFilter);

    expect(quickFilter).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('ticket table: ' + count + ' rows')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(quickFilter).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('ticket table: 4 rows')).toBeInTheDocument();
  });

  it('finds job and field references with a trimmed search and offers a reset', async () => {
    loadTickets([
      { ...selectedTicket, id: 'a', job_number: 'WO-42', field_names: 'North Prairie' },
      { ...selectedTicket, id: 'b', ticket_number: 'OTHER', field: { field_name: 'South Prairie' } },
    ]);
    renderPage();

    const search = await screen.findByRole('searchbox', { name: 'Search tickets' });
    for (const value of ['  wo-42  ', 'north prairie', 'south prairie']) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getByText('ticket table: 1 rows')).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(search).toHaveValue('');
    expect(screen.getByText('ticket table: 2 rows')).toBeInTheDocument();
  });

  it('shows a retry for an unavailable list and recovers after the next successful read', async () => {
    loadTickets([selectedTicket]);
    mockFrom.mockReturnValueOnce(buildChain({ data: null, error: new Error('offline') }));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Blend tickets could not be loaded');
    expect(screen.queryByText('No blend tickets found')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('ticket table: 1 rows')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('exports the saved calendar date to PDF in the office time zone', async () => {
    loadTickets([selectedTicket]);
    renderPage();

    await selectAllTickets();
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Downloaded PDF with 1 ticket(s)'));
    const [{ columns }] = mockDownloadReportPdf.mock.calls[0];
    const dateColumn = columns.find((column: { key: string }) => column.key === 'ticket_date');
    expect(dateColumn.format(selectedTicket.ticket_date)).toBe(new Date(2026, 10, 26).toLocaleDateString());
  });
});
