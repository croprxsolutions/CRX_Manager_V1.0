import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UnbilledApplicationsPanel from './UnbilledApplicationsPanel';
import { Sentry } from '../../lib/sentry';

const {
  mockFrom,
  mockRpc,
  mockBills,
  mockNavigate,
  mockToast,
  mockSanitizeError,
  mockResetKey,
  transferIdemState,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockBills: vi.fn(),
  mockNavigate: vi.fn(),
  mockToast: vi.fn(),
  mockSanitizeError: vi.fn(),
  mockResetKey: vi.fn(),
  transferIdemState: { generation: 0 },
}));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: (name: string, args: unknown) => (name === 'get_hand_made_bills_for_job' ? mockBills(name, args) : mockRpc(name, args)) },
    supabaseUntyped: { from: mockFrom, rpc: mockRpc },
    sanitizeError: mockSanitizeError,
  };
});

const denied = vi.hoisted(() => ({ value: [] as string[] }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'profile-transfer', role: 'sales_rep' }, deniedPages: denied.value }),
}));

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../../hooks/useIdempotencyKey', async () => {
  const { useCallback, useRef } = await vi.importActual<typeof import('react')>('react');

  return {
    useIdempotencyKey: () => {
      const keyRef = useRef<string | null>(null);
      const getKey = useCallback(() => {
        if (keyRef.current === null) {
          transferIdemState.generation += 1;
          keyRef.current = `transfer-key-${transferIdemState.generation}`;
        }
        return keyRef.current;
      }, []);
      const resetKey = useCallback(() => {
        keyRef.current = null;
        mockResetKey();
      }, []);

      return { getKey, resetKey };
    },
  };
});

vi.mock('../../lib/sentry', () => ({
  Sentry: { captureException: vi.fn() },
}));

const completedJob = {
  id: 'job-transfer',
  job_number: 'J-TRANSFER-4004',
  job_date: '2026-09-08',
  total_acres: 80,
  total_price_cents: 125000,
  customer: { farm_name: 'Safe Retry Farms' },
};

function queryResult(data: unknown[], error: unknown = null) {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'order']) {
    chain[method] = vi.fn(() => chain);
  }
  // Resolves within microtasks on purpose: React 19 then merges the loading
  // true→false pair into one render, so a fresh key after reconciliation must
  // come from the explicit row-action remount, not from the loading boundary.
  chain.range = vi.fn(() => Promise.resolve({ data, error, count: error ? null : data.length }));
  return chain;
}

function confirmCreateInvoice() {
  const dialog = screen.getByRole('alertdialog', { name: 'Create Invoice' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create Invoice' }));
}

describe('UnbilledApplicationsPanel transfer intent recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transferIdemState.generation = 0;
    mockBills.mockResolvedValue({ data: [], error: null });
    mockSanitizeError.mockReturnValue('sanitized fallback');
    mockFrom.mockImplementation((table: string) => queryResult(table === 'jobs' ? [completedJob] : []));
  });

  it('names a hand-made invoice for the same work in the question, for that job', async () => {
    mockBills.mockResolvedValue({ data: [{ invoice_id: 'hand-1', invoice_number: 'INV-HAND', invoice_date: '2027-01-02', status: 'draft' }], error: null });
    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    await waitFor(() => expect(screen.getByRole('alertdialog', { name: 'Create Invoice' })).toHaveTextContent('INV-HAND'));
    expect(mockBills.mock.calls).toEqual([['get_hand_made_bills_for_job', { p_job_id: completedJob.id }]]);
  });

  it('allows the cutover refusal to retry immediately with the same request key', async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'TRANSFER_INVOICE_INTENT_CUTOVER_RETRY', details: null, hint: null },
    });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'The invoice safety update finished during this transfer. Try Transfer to Invoice again — the app will safely reuse the same request.',
    ));
    expect(mockResetKey).not.toHaveBeenCalled();

    confirmCreateInvoice();
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    const firstKey = mockRpc.mock.calls[0][1].p_idempotency_key;
    const secondKey = mockRpc.mock.calls[1][1].p_idempotency_key;
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
    expect(mockResetKey).not.toHaveBeenCalled();
  });

  it.each([
    'TRANSFER_INVOICE_RESULT_INVALID',
    'IDEMPOTENCY_RESULT_INVALID',
    'IDEMPOTENCY_RECEIPT_MISSING',
  ])('refreshes the backlog before allowing a new confirmed request for %s', async (token) => {
    let jobReads = 0;
    let ticketReads = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobReads += 1;
        return queryResult([completedJob]);
      }
      if (table === 'blend_tickets') ticketReads += 1;
      return queryResult([]);
    });
    let transferAttempts = 0;
    mockRpc.mockImplementation(() => {
      transferAttempts += 1;
      return Promise.resolve(transferAttempts === 1
        ? { data: null, error: { code: 'P0001', message: token, details: null, hint: null } }
        : { data: { job_id: 'job-transfer', invoice_id: 'b1b2c3d4-0000-4000-8000-000000000001', invoice_number: 'INV-1' }, error: null });
    });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    const recoveryMessage = 'The server could not verify the invoice result. Refresh this job and confirm whether an invoice was created before trying again.';
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', recoveryMessage));
    await waitFor(() => {
      expect(jobReads).toBe(2);
      expect(ticketReads).toBe(2);
    });
    expect(screen.queryByRole('alertdialog', { name: 'Create Invoice' })).toBeNull();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockResetKey).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    expect(screen.getByRole('alertdialog', { name: 'Create Invoice' })).toBeInTheDocument();
    confirmCreateInvoice();

    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    const firstKey = mockRpc.mock.calls[0][1].p_idempotency_key;
    const secondKey = mockRpc.mock.calls[1][1].p_idempotency_key;
    expect(firstKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);
    expect(mockResetKey).toHaveBeenCalledTimes(1);
  });

  // Sol, PR #638: a legacy receipt replay is not bound to a job. A successful
  // response for another job (or none) must not retire the key or report success.
  it.each([
    ['another job', { job_id: 'job-other', invoice_id: 'b1b2c3d4-0000-4000-8000-0000000000ff', invoice_number: 'INV-OTHER' }],
    ['no job', { invoice_id: 'b1b2c3d4-0000-4000-8000-0000000000ff', invoice_number: 'INV-OTHER' }],
    ['this job with no invoice id', { job_id: 'job-transfer', invoice_number: 'INV-1' }],
    ['no data at all', null],
  ])('treats a transfer result for %s as unverified and reconciles before a new key', async (_label, wrongResult) => {
    let jobReads = 0;
    let ticketReads = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobReads += 1;
        return queryResult([completedJob]);
      }
      if (table === 'blend_tickets') ticketReads += 1;
      return queryResult([]);
    });
    let transferAttempts = 0;
    mockRpc.mockImplementation(() => {
      transferAttempts += 1;
      return Promise.resolve(transferAttempts === 1
        ? { data: wrongResult, error: null }
        : { data: { job_id: 'job-transfer', invoice_id: 'b1b2c3d4-0000-4000-8000-000000000001', invoice_number: 'INV-1' }, error: null });
    });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    const recoveryMessage = 'The server could not verify the invoice result. Refresh this job and confirm whether an invoice was created before trying again.';
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', recoveryMessage));
    await waitFor(() => {
      expect(jobReads).toBe(2);
      expect(ticketReads).toBe(2);
    });
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(mockResetKey).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(mockRpc.mock.calls[1][1].p_idempotency_key).not.toBe(mockRpc.mock.calls[0][1].p_idempotency_key);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Invoice INV-1 created'));
    expect(mockResetKey).toHaveBeenCalledTimes(1);
  });

  it('removes an already-invoiced job from the backlog after invalid-result reconciliation', async () => {
    let jobReads = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'jobs') return queryResult([]);
      jobReads += 1;
      return queryResult(jobReads === 1 ? [completedJob] : []);
    });
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'TRANSFER_INVOICE_RESULT_INVALID', details: null, hint: null },
    });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    await waitFor(() => expect(jobReads).toBe(2));
    await waitFor(() => expect(screen.queryByText('J-TRANSFER-4004')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Create Invoice' })).toBeNull();
    expect(screen.queryByRole('alertdialog', { name: 'Create Invoice' })).toBeNull();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockResetKey).not.toHaveBeenCalled();
  });

  it('keeps the job blocked until a failed reconciliation is followed by a successful refresh', async () => {
    let jobReads = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'jobs') return queryResult([]);
      jobReads += 1;
      return jobReads === 2
        ? queryResult([], { code: 'PGRST500', message: 'refresh failed' })
        : queryResult([completedJob]);
    });
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'IDEMPOTENCY_RESULT_INVALID', details: null, hint: null },
    });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load unbilled applications'));
    // To-Do 10.5: the failed refresh shows "could not be loaded", never the older rows.
    expect(await screen.findByText('Unbilled applications could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('J-TRANSFER-4004')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create Invoice' })).toBeNull();
    expect(screen.queryByRole('alertdialog', { name: 'Create Invoice' })).toBeNull();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockResetKey).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create Invoice' })).not.toBeDisabled());
    expect(jobReads).toBe(3);
    expect(mockResetKey).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  // CodeRabbit (PR #668, round 5): a successful invoice leaves "Bill next" showing. If the
  // NEXT job's result cannot be verified and the reconciling refresh fails, that job stays
  // first in the backlog, and the banner must not offer a new transfer for it before a
  // successful refresh settles whether an invoice already exists.
  it('blocks Bill next for a job whose unverified result has not been reconciled', async () => {
    const secondJob = {
      ...completedJob,
      id: 'job-transfer-next',
      job_number: 'J-TRANSFER-4005',
    };
    let jobReads = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'jobs') return queryResult([]);
      jobReads += 1;
      if (jobReads === 2) return queryResult([], { code: 'PGRST500', message: 'refresh failed' });
      return queryResult(jobReads === 1 ? [completedJob, secondJob] : [secondJob]);
    });
    mockRpc.mockImplementation((_name: string, args: { p_job_id: string }) => Promise.resolve(
      args.p_job_id === completedJob.id
        ? { data: { job_id: completedJob.id, invoice_id: 'b1b2c3d4-0000-4000-8000-000000000001', invoice_number: 'INV-1' }, error: null }
        : { data: null, error: { code: 'P0001', message: 'TRANSFER_INVOICE_RESULT_INVALID', details: null, hint: null } },
    ));

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Invoice' })[0]);
    confirmCreateInvoice();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Invoice INV-1 created'));

    fireEvent.click(screen.getByRole('button', { name: 'Bill next (1 left)' }));
    confirmCreateInvoice();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load unbilled applications'));
    // To-Do 10.5: the failed refresh shows "could not be loaded" with no rows and no Bill next.
    expect(await screen.findByText('Unbilled applications could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('J-TRANSFER-4005')).toBeNull();
    expect(screen.queryByRole('button', { name: /Bill next/ })).toBeNull();
    expect(screen.queryByRole('alertdialog', { name: 'Create Invoice' })).toBeNull();
    expect(mockRpc).toHaveBeenCalledTimes(2);

    // A successful refresh reconciles the job and lifts the block.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Bill next (1 left)' })).not.toBeDisabled());
    expect(jobReads).toBe(3);
    expect(mockRpc).toHaveBeenCalledTimes(2);
  });

  it('preserves the existing sanitizer fallback for unrelated failures', async () => {
    const unrelatedError = { code: 'P0001', message: 'SPLIT_OVERRIDE_UNSUPPORTED' };
    mockRpc.mockResolvedValue({ data: null, error: unrelatedError });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();

    await waitFor(() => expect(mockSanitizeError).toHaveBeenCalledWith(unrelatedError));
    expect(mockToast).toHaveBeenCalledWith('error', 'sanitized fallback');
    expect(mockResetKey).not.toHaveBeenCalled();
  });
});

// Goal 4: the backlog was cut at 500 rows per list. Every completed, unbilled job must show,
// read page by page, and the headline count must be the full number.
describe('UnbilledApplicationsPanel reads the whole backlog', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows all 1,234 unbilled jobs, not the first 500', async () => {
    const jobs = Array.from({ length: 1234 }, (_, i) => ({
      ...completedJob,
      id: `job-${String(i).padStart(4, '0')}`,
      job_number: `J-${String(i).padStart(4, '0')}`,
    }));
    mockFrom.mockImplementation((table: string) => {
      const rows = table === 'jobs' ? jobs : [];
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'is', 'order']) chain[method] = () => chain;
      chain.range = (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null, count: rows.length });
      return chain;
    });

    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-1233');
    expect(screen.getByText('J-0000')).toBeInTheDocument();
    expect(screen.getByText('1234')).toBeInTheDocument();
  });

  it('opens the billing of a tank-stock job instead of creating an invoice, from its row and from Bill next', async () => {
    const tankJob = { ...completedJob, id: 'job-tank', job_number: 'J-TANK', stock_path: 'batch' };
    mockFrom.mockImplementation((table: string) => queryResult(table === 'jobs' ? [{ ...completedJob, stock_path: 'at_completion' }, tankJob] : []));
    answer({ start_date: null, jobs: [] });
    render(<UnbilledApplicationsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open billing: J-TANK' }));
    expect(mockNavigate).toHaveBeenCalledWith('/jobs/job-tank?tab=billing');
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();
    fireEvent.click(await screen.findByRole('button', { name: 'Bill next (1 left)' }));
    expect(mockNavigate).toHaveBeenLastCalledWith('/jobs/job-tank?tab=billing');
    expect(mockRpc.mock.calls.filter(([name]) => name === 'transfer_job_to_invoice')).toHaveLength(1);
  });

  it("calls a job's acres and dollars planned, and leaves a blend ticket's own acres alone", async () => {
    mockFrom.mockImplementation((table: string) => queryResult(table === 'jobs'
      ? [completedJob, { ...completedJob, id: 'job-tank', job_number: 'J-TANK', stock_path: 'batch' }]
      : [{ id: 'bt-1', ticket_number: 'BT-1', ticket_date: '2026-09-08', total_acres: 50, customer: null }]));
    mockRpc.mockResolvedValue({ data: { start_date: null, jobs: [] }, error: null });
    render(<UnbilledApplicationsPanel />);
    const headings = (ref: string) => within(screen.getByText(ref).closest('table')!).getAllByRole('columnheader').map((cell) => cell.textContent);
    await screen.findByText('J-TANK');
    expect(headings('J-TANK')).toEqual(['Job #', 'Customer', 'Date', 'Planned acres', 'Sprayed acres', 'Planned products $', 'Waiting', 'Action']);
    expect(headings('BT-1')).toEqual(['Ticket #', 'Customer', 'Date', 'Acres', 'Est. $', 'Waiting']);
  });

  const tank = (id: string) => ({ ...completedJob, id, job_number: `J-${id}`, stock_path: 'batch' });
  /** The holds read, and a job's Create Invoice. */
  const answer = (holds: unknown) => mockRpc.mockImplementation(async (name: string) => (name === 'get_field_jobs_on_hold'
    ? (holds instanceof Error ? { data: null, error: holds } : { data: holds, error: null })
    : { data: { job_id: 'job-transfer', invoice_id: '11111111-1111-4111-8111-111111111111', invoice_number: 'FI-1' }, error: null }));
  const listed = (...jobs: unknown[]) => mockFrom.mockImplementation((table: string) => queryResult(table === 'jobs' ? jobs : []));

  it('says why a job on hold is not billed, keeps its link, and passes it by in Bill next', async () => {
    listed(tank('EARLY'), tank('DRY'), completedJob, tank('OPEN'));
    answer({ start_date: '2026-10-01', jobs: [
      { job_id: 'EARLY', first_spray_day: '2026-02-10', hold: 'BEFORE_START_DATE' }, { job_id: 'DRY', first_spray_day: null, hold: 'NOTHING_SPRAYED' }] });
    render(<UnbilledApplicationsPanel />);
    const row = (await screen.findByText('J-EARLY')).closest('tr')!;
    expect(row).toHaveTextContent('Before CRX billing');
    expect(row).toHaveTextContent('First sprayed Feb 10, 2026');
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('J-DRY').closest('tr')).toHaveTextContent('Nothing was sprayed');
    expect(screen.getAllByRole('button', { name: /^Open billing/ })).toHaveLength(1);
    fireEvent.click(screen.getByText('Before CRX billing'));
    expect(mockNavigate).toHaveBeenLastCalledWith('/jobs/EARLY');
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();
    fireEvent.click(await screen.findByRole('button', { name: 'Bill next (1 left)' }));
    expect(mockNavigate).toHaveBeenLastCalledWith('/jobs/OPEN?tab=billing');
  });

  it('offers no Bill next when only jobs on hold are left', async () => {
    listed(completedJob, tank('EARLY'));
    answer({ start_date: '2026-10-01', jobs: [{ job_id: 'EARLY', first_spray_day: '2026-02-10', hold: 'BEFORE_START_DATE' }] });
    render(<UnbilledApplicationsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Invoice' }));
    confirmCreateInvoice();
    expect(await screen.findByText('Invoice FI-1 created')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Bill next/ })).not.toBeInTheDocument();
  });

  it.each([['a failed read', new Error('down')], ['a hold it does not know', { start_date: null, jobs: [{ job_id: 'OPEN', first_spray_day: null, hold: 'NEW_ONE' }] }],
    ['no answer', null]])('offers the job as before on %s', async (_, holds) => {
    listed(tank('OPEN'));
    answer(holds);
    render(<UnbilledApplicationsPanel />);
    expect(await screen.findByRole('button', { name: 'Open billing: J-OPEN' })).toBeEnabled();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(screen.queryByText(/NEW_ONE/)).not.toBeInTheDocument();
  });

  it('reports a failed holds read, but not the refusal of someone who may not see jobs', async () => {
    listed(tank('OPEN'));
    answer(Object.assign(new Error('FIELD_WORK_OFFICE_ONLY: Only the office can view this.'), { code: 'P0001' }));
    const { unmount } = render(<UnbilledApplicationsPanel />);
    await screen.findByRole('button', { name: 'Open billing: J-OPEN' });
    expect(Sentry.captureException).not.toHaveBeenCalled();
    unmount();
    // Once for each fault, however often the list is opened.
    answer(new Error('no such function'));
    for (let round = 0; round < 2; round += 1) {
      const shown = render(<UnbilledApplicationsPanel />);
      await screen.findByRole('button', { name: 'Open billing: J-OPEN' });
      shown.unmount();
    }
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('without the Jobs page: a tank-stock job has no button, and Bill next goes past it', async () => {
    denied.value = ['jobs'];
    try {
      listed(completedJob, tank('OPEN'), { ...completedJob, id: 'job-later', job_number: 'J-LATER' });
      answer({ start_date: null, jobs: [] });
      render(<UnbilledApplicationsPanel />);
      const row = (await screen.findByText('J-OPEN')).closest('tr')!;
      expect(row).toHaveTextContent('Billed on the Jobs page');
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
      mockNavigate.mockClear();
      fireEvent.click(row);
      fireEvent.click(screen.getByText('J-LATER'));
      expect(mockNavigate).not.toHaveBeenCalled();
      // The blend tickets' own.
      expect(screen.getAllByRole('button', { name: 'View all' })).toHaveLength(1);
      expect(mockRpc).not.toHaveBeenCalledWith('get_field_jobs_on_hold');
      fireEvent.click(screen.getAllByRole('button', { name: 'Create Invoice' })[0]);
      confirmCreateInvoice();
      expect(await screen.findByRole('button', { name: 'Bill next (1 left)' })).toBeInTheDocument();
    } finally { denied.value = []; }
  });

  describe('sprayed acres', () => {
    const record = (job: string, acres: number[], more: object = {}) => ({
      id: `${job}-${acres.join('-')}`, source_id: job, job_applied_record_id: null, sprayed_revision: 1, being_corrected: false,
      application_record_fields: acres.map((a) => ({ acres: a })), ...more });
    const pass = (job: string, acres: number[], more: object = {}) => record(job, acres, { job_applied_record_id: `pass-${acres[0]}`, sprayed_revision: null, ...more });
    const withRecords = (jobs: unknown[], records: unknown[], error: unknown = null) => mockFrom.mockImplementation((table: string) => (
      table === 'application_records' ? queryResult(records, error) : queryResult(table === 'jobs' ? jobs : [])));
    const cells = async (ref: string) => {
      const row = (await screen.findByText(ref)).closest('tr')!;
      await waitFor(() => expect(row).not.toHaveTextContent('…'));
      return within(row).getAllByRole('cell').slice(3, 5).map((cell) => cell.textContent);
    };
    const plain = (id: string) => ({ ...completedJob, id, job_number: `J-${id}` });
    beforeEach(() => answer({ start_date: null, jobs: [] }));

    it("shows an ordinary job's billing record, and adds up a tank-stock job's passes", async () => {
      withRecords([plain('ORD'), tank('TANK')], [
        record('ORD', [99], { sprayed_revision: null }), record('ORD', [40.1, 31.9]), record('ORD', [5]), pass('ORD', [12]),
        pass('TANK', [0.1]), pass('TANK', [0.2, 30]), record('TANK', [77])]);
      render(<UnbilledApplicationsPanel />);
      expect(await cells('J-ORD')).toEqual(['80', '72']);
      expect(await cells('J-TANK')).toEqual(['80', '30.3']);
    });

    it('asks for the records oldest first, as the invoice picks the one it bills from', async () => {
      const records = queryResult([]);
      mockFrom.mockImplementation((table: string) => (table === 'application_records' ? records : queryResult(table === 'jobs' ? [completedJob] : [])));
      render(<UnbilledApplicationsPanel />);
      expect(await cells('J-TRANSFER-4004')).toEqual(['80', '—']);
      expect(records.order.mock.calls).toEqual([['created_at'], ['id']]);
    });

    it('lists the jobs, with their buttons, while the spray records are still being read', async () => {
      const slow = queryResult([]);
      slow.range = vi.fn(() => new Promise(() => {}));
      mockFrom.mockImplementation((table: string) => (table === 'application_records' ? slow : queryResult(table === 'jobs' ? [completedJob] : [])));
      render(<UnbilledApplicationsPanel />);
      expect((await screen.findByText('J-TRANSFER-4004')).closest('tr')).toHaveTextContent('80…');
      expect(screen.getByRole('button', { name: 'Create Invoice' })).toBeEnabled();
    });

    it('keeps the newest answer when an older one comes late', async () => {
      const answers: Array<(rows: unknown[]) => void> = [];
      const reads = queryResult([]);
      reads.range = vi.fn(() => new Promise((resolve) => { answers.push((rows) => resolve({ data: rows, error: null, count: rows.length })); }));
      mockFrom.mockImplementation((table: string) => (table === 'application_records' ? reads : queryResult(table === 'jobs' ? [completedJob] : [])));
      render(<UnbilledApplicationsPanel />);
      await waitFor(() => expect(answers).toHaveLength(1));
      fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () => answers[1]([record('job-transfer', [72])]));
      expect(await cells('J-TRANSFER-4004')).toEqual(['80', '72']);
      await act(async () => answers[0]([record('job-transfer', [40])]));
      expect(await cells('J-TRANSFER-4004')).toEqual(['80', '72']);
    });

    it('shows 0 for a job recorded at 0 acres, and a dash when the records do not say or are being corrected', async () => {
      withRecords([plain('ZERO'), plain('NONE'), plain('OLD'), tank('FIXING'), tank('EMPTY')], [
        record('ZERO', [0]), record('OLD', [60], { sprayed_revision: null }), pass('FIXING', [20]), pass('FIXING', [21], { being_corrected: true }),
        pass('EMPTY', [10]), pass('EMPTY', [])]);
      render(<UnbilledApplicationsPanel />);
      expect(await cells('J-ZERO')).toEqual(['80', '0']);
      for (const ref of ['J-NONE', 'J-OLD', 'J-FIXING', 'J-EMPTY']) expect(await cells(ref)).toEqual(['80', '—']);
    });

    it('keeps the list and its buttons when the spray records cannot be read, and reports it', async () => {
      withRecords([completedJob], [], { message: 'records down' });
      render(<UnbilledApplicationsPanel />);
      expect(await cells('J-TRANSFER-4004')).toEqual(['80', '—']);
      expect(screen.getByRole('button', { name: 'Create Invoice' })).toBeEnabled();
      expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
      expect(screen.getByText('The sprayed acres could not be read. Refresh to try again.')).toBeInTheDocument();
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });
  });

  it('asks for no holds when no tank-stock job is listed', async () => {
    listed(completedJob);
    render(<UnbilledApplicationsPanel />);
    await screen.findByText('J-TRANSFER-4004');
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
