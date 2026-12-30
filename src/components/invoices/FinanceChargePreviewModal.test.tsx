/**
 * FinanceChargePreviewModal.test.tsx — Tests for finance charge preview + generation modal
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import FinanceChargePreviewModal from './FinanceChargePreviewModal';
import type { FinanceChargePreview } from '../../types';
import { pagedRpcReply } from '../../test-utils/inMemoryQuery';

// ── Mocks ────────────────────────────────────────────────────────────────

const { mockRpc, mockToast } = vi.hoisted(() => {
  const mockRpc = vi.fn().mockResolvedValue({ data: [], error: null });
  const mockToast = vi.fn();
  return { mockRpc, mockToast };
});

vi.mock('../../lib/db', async () => ({
  // The preview is read page by page; pagedRpcReply serves the mocked reply like the server.
  supabase: { rpc: (...args: unknown[]) => pagedRpcReply(mockRpc(...args)) },
  assertRpcResult: (data: unknown) => data,
  // The REAL sanitizeError, never a stub. A stub shaped
  // `e instanceof Error ? e.message : …` would re-implement the defect this
  // screen was fixed for and pass against a regressed product.
  sanitizeError: (await vi.importActual<typeof import('../../lib/errorSanitizer')>(
    '../../lib/errorSanitizer',
  )).sanitizeError,
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1' }, role: 'admin' }),
}));

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

// ── Helpers ──────────────────────────────────────────────────────────────

const makePreviews = (): FinanceChargePreview[] => [
  {
    customer_id: 'c1',
    customer_name: 'Green Acres Farm',
    account_number: 'GA-100',
    overdue_balance_cents: 500000,
    charge_rate: 1.5,
    grace_days: 30,
    days_overdue: 45,
    charge_amount_cents: 7500,
    finance_charge_enabled: true,
    open_credit_cents: 40000,
    prepay_available_cents: 0,
    base_amount_cents: 460000,
  },
  {
    customer_id: 'c2',
    customer_name: 'Blue Sky Ranch',
    account_number: 'BS-200',
    overdue_balance_cents: 200000,
    charge_rate: 1.5,
    grace_days: 30,
    days_overdue: 120,
    charge_amount_cents: 3000,
    finance_charge_enabled: true,
    open_credit_cents: 0,
    prepay_available_cents: 0,
    base_amount_cents: 200000,
  },
];

// ── Tests ────────────────────────────────────────────────────────────────

describe('FinanceChargePreviewModal', () => {
  const defaultProps = {
    open: true,
    onClose: vi.fn(),
    onSuccess: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Finance charges run as of today (America/Chicago): noon there on 2026-01-15.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-15T18:00:00Z'));
    // Default: preview returns empty (no charges)
    mockRpc.mockResolvedValue({ data: [], error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Sol r3 HIGH 1: the run is as of today only, so the modal says so and never follows the AR Aging date.
  it('says charges are calculated as of today and previews today', async () => {
    render(<FinanceChargePreviewModal {...defaultProps} />);
    expect(await screen.findByText(`Charges are calculated as of today (${new Date(2026, 0, 15).toLocaleDateString()}).`)).toBeInTheDocument();
    expect(mockRpc).toHaveBeenCalledWith('preview_finance_charges', { p_as_of_date: '2026-01-15' }, { count: 'exact' });
  });

  it('takes today in America/Chicago, not the UTC day', async () => {
    vi.setSystemTime(new Date('2026-01-16T03:00:00Z')); // 9 pm on the 15th in Chicago
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('preview_finance_charges', { p_as_of_date: '2026-01-15' }, { count: 'exact' }));
  });

  it('renders when open=true', async () => {
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByText(/Finance Charge/)).toBeInTheDocument();
    });
  });

  it('does not render when open=false', () => {
    render(<FinanceChargePreviewModal {...defaultProps} open={false} />);
    expect(screen.queryByText(/Finance Charge/)).not.toBeInTheDocument();
  });

  it('fetches preview data on open', async () => {
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith('preview_finance_charges', {
        p_as_of_date: '2026-01-15',
      }, { count: 'exact' });
    });
  });

  it('shows empty state when no charges, saying customers already charged this month are not shown', async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByText('No customers to charge for January 2026.')).toBeInTheDocument();
      expect(screen.getByText('Customers already charged this month are not shown.')).toBeInTheDocument();
    });
  });

  // Sol r1 MED 10: a preview from an older or newer database (no netted base) never renders $NaN or offers Generate.
  it.each([['undefined', undefined], ['null', null]])('a preview row with base_amount_cents %s shows "being updated", never $NaN', async (_l, base) => {
    const row = { ...makePreviews()[0], base_amount_cents: base } as unknown as FinanceChargePreview;
    mockRpc.mockResolvedValueOnce({ data: [row], error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    expect(await screen.findByText('Finance charges are being updated. Try again in a minute.')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
    expect(screen.queryByText('Green Acres Farm')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Generate/ })).not.toBeInTheDocument();
  });

  // Sol r1 MED 8: the server re-works the figures at Generate; its own total is what the toast says.
  it('says the total the server charged in the success toast', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 2, total_charged_cents: 10815, details: [] }, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Generated 2 finance charge invoice(s), $108.15 total'));
  });

  // Task review r1 minor 6: the preview said $105.00; the server charged one customer only ($30.00). The toast follows
  // the server, never the preview.
  it('says the server total, not the preview total, when the run charged less than previewed', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 1, total_charged_cents: 3000, details: [] }, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => expect(screen.getByText(/\$105\.00/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Generated 1 finance charge invoice(s), $30.00 total'));
    expect(mockToast.mock.calls.some(([, text]) => String(text).includes('$105.00'))).toBe(false);
  });

  it('renders customer rows in table', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByText('Green Acres Farm')).toBeInTheDocument();
      expect(screen.getByText('Blue Sky Ranch')).toBeInTheDocument();
    });
  });

  it('renders account numbers', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByText('GA-100')).toBeInTheDocument();
      expect(screen.getByText('BS-200')).toBeInTheDocument();
    });
  });

  it('renders charge rate as badge', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      const badges = screen.getAllByText('1.5% APR (per year)');
      expect(badges.length).toBeGreaterThan(0);
    });
  });

  it('shows overdue, credits + prepay, charged-on and charge for a netted row', async () => {
    const row = {
      ...makePreviews()[0],
      overdue_balance_cents: 100000,
      open_credit_cents: 15000,
      prepay_available_cents: 5000,
      base_amount_cents: 80000,
      charge_amount_cents: 807,
    };
    mockRpc.mockResolvedValueOnce({ data: [row], error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    const cells = within(screen.getByText('Green Acres Farm').closest('tr') as HTMLElement)
      .getAllByRole('cell').map((c) => c.textContent);
    expect(cells).toEqual(expect.arrayContaining(['$1,000.00', '\u2212$200.00', '$800.00', '$8.07']));
    for (const h of ['Overdue', 'Credits + prepay', 'Charged on', 'Charge']) {
      expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument();
    }
  });

  it('toasts the already-charged count with the month of the run date', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 0, already_charged: 3, skipped_already_charged: 3, details: [] }, error: null });
    vi.setSystemTime(new Date('2026-12-31T18:00:00Z'));
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', 'Finance charges for December 2026 were already generated for 3 customers'));
  });

  it('reads the old skipped_already_charged key from a replayed older result', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 0, skipped_already_charged: 1, details: [] }, error: null });
    vi.setSystemTime(new Date('2026-12-31T18:00:00Z'));
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', 'Finance charges for December 2026 were already generated for 1 customer'));
  });

  it('selects all customers by default', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByText(/2 of 2 customer/)).toBeInTheDocument();
    });
  });

  it('shows total charges for selected', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      // Total = $75.00 + $30.00 = $105.00
      expect(screen.getByText(/\$105\.00/)).toBeInTheDocument();
    });
  });

  it('shows generate all and generate selected buttons', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate all/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /generate selected/i })).toBeInTheDocument();
    });
  });

  it('calls generate_finance_charges RPC for selected customers', async () => {
    const previews = makePreviews();
    mockRpc
      .mockResolvedValueOnce({ data: previews, error: null }) // preview
      .mockResolvedValueOnce({ data: { charges_generated: 2, details: [] }, error: null }); // generate

    render(<FinanceChargePreviewModal {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText('Green Acres Farm')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /generate selected/i }));

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith('generate_finance_charges', {
        p_as_of_date: '2026-01-15',
        p_performed_by: 'user-1',
        p_customer_ids: expect.arrayContaining(['c1', 'c2']),
        p_idempotency_key: expect.stringContaining('generate_finance_charges'),
        p_expected_charges: { c1: '7500', c2: '3000' },
      });
    });
  });

  it('calls generate_finance_charges with all previewed customer_ids for Generate All', async () => {
    const previews = makePreviews();
    mockRpc
      .mockResolvedValueOnce({ data: previews, error: null }) // preview
      .mockResolvedValueOnce({ data: { charges_generated: 2, details: [] }, error: null }); // generate

    render(<FinanceChargePreviewModal {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText('Green Acres Farm')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith('generate_finance_charges', {
        p_as_of_date: '2026-01-15',
        p_performed_by: 'user-1',
        p_customer_ids: expect.arrayContaining(['c1', 'c2']),
        p_idempotency_key: expect.stringContaining('generate_finance_charges'),
        p_expected_charges: { c1: '7500', c2: '3000' },
      });
    });
  });

  // Sol r4: the run carries each amount the admin saw (as strings, no number arithmetic) for the customers it sends.
  it('sends the previewed amount of each selected customer only', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 1, details: [] }, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Blue Sky Ranch'));
    fireEvent.click(screen.getByText('Blue Sky Ranch').closest('tr') as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /generate selected/i }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('generate_finance_charges', expect.objectContaining({
      p_customer_ids: ['c1'], p_expected_charges: { c1: '7500' },
    })));
  });

  it('on a changed total says so, stays open and previews again', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.', details: null, hint: null, code: '40001' } })
      .mockResolvedValueOnce({ data: [makePreviews()[1]], error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Balances changed since the preview. Preview again.'));
    await waitFor(() => expect(screen.queryByText('Green Acres Farm')).not.toBeInTheDocument());
    expect(screen.getByText('Blue Sky Ranch')).toBeInTheDocument();
    expect(mockRpc.mock.calls.filter(([name]) => name === 'preview_finance_charges')).toHaveLength(2);
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    expect(defaultProps.onSuccess).not.toHaveBeenCalled();
  });

  it('shows success toast and calls onClose + onSuccess after generate', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 2, details: [] }, error: null });

    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));

    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('2 finance charge'));
      expect(defaultProps.onClose).toHaveBeenCalled();
      expect(defaultProps.onSuccess).toHaveBeenCalled();
    });
  });

  it('shows error toast when generate selected with none checked', async () => {
    const previews = makePreviews();
    mockRpc.mockResolvedValueOnce({ data: previews, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);

    // Wait for rows to render
    await waitFor(() => screen.getByText('Green Acres Farm'));

    // Click each row to deselect (all are selected by default)
    const rows = screen.getAllByText(/Farm|Ranch/).map((el) => el.closest('tr')!);
    rows.forEach((row) => fireEvent.click(row));

    fireEvent.click(screen.getByRole('button', { name: /generate selected/i }));

    expect(mockToast).toHaveBeenCalledWith('error', 'Select at least one customer');
  });

  // ASSERTION DELIBERATELY CHANGED (H5 follow-up). This previously asserted
  // `stringContaining('Failed')`, which passed only because the modal was showing
  // its canned literal 'Failed to load finance charge preview' INSTEAD of the
  // server's reason. postgrest-js resolves a non-throwing rpc error as a PLAIN
  // OBJECT, so `err instanceof Error` was false and the old ternary discarded the
  // real explanation. The test agreed with the bug and so could never catch it.
  it('surfaces the server reason verbatim when the preview fetch fails', async () => {
    const reason = 'Finance charge preview is unavailable while the period is closing.';
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: reason, details: null, hint: null, code: 'P0001' },
    });
    render(<FinanceChargePreviewModal {...defaultProps} />);

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith('error', reason);
    });
    expect(mockToast).not.toHaveBeenCalledWith('error', 'Failed to load finance charge preview');
  });

  // To-Do 10.5: a preview read that fails (an error, no list, or not a list) says so with
  // Try again, never "No finance charges to generate", and Try again re-reads it.
  it.each([
    ['an error', { data: null, error: { message: 'connection reset', details: null, hint: null, code: 'XX000' } }],
    ['no list', { data: null, error: null }],
    ['not a list', { data: { unexpected: true }, error: null }],
  ])('a preview read that answers with %s says could not be loaded, and Try again re-reads it', async (_label, reply) => {
    mockRpc.mockResolvedValueOnce(reply).mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);

    expect(await screen.findByText('The finance charge preview could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText(/no customers to charge/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Generate/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByText('Green Acres Farm')).toBeInTheDocument();
    expect(screen.queryByText('The finance charge preview could not be loaded')).not.toBeInTheDocument();
  });

  // Sol r2 LOW 16: a run that charged some and found others already charged says both.
  it('says how many were already charged this month when the run also charged some', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 1, total_charged_cents: 3000, already_charged: 1, details: [] }, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success',
      'Generated 1 finance charge invoice(s), $30.00 total. 1 already charged this month.'));
  });

  it('calls onClose when Cancel clicked', async () => {
    mockRpc.mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });

  // Sol r4 MED: a reload after a changed preview keeps the customers the admin deselected deselected.
  it('keeps a deselected customer deselected after a changed-preview reload', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.', details: null, hint: null, code: '40001' } })
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 1, details: [] }, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Blue Sky Ranch'));
    fireEvent.click(screen.getByText('Blue Sky Ranch').closest('tr') as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /generate selected/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'preview_finance_charges')).toHaveLength(2));
    await waitFor(() => screen.getByText('Blue Sky Ranch'));
    fireEvent.click(screen.getByRole('button', { name: /generate selected/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')).toHaveLength(2));
    const second = mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')[1][1];
    expect(second).toMatchObject({ p_customer_ids: ['c1'], p_expected_charges: { c1: '7500' } });
  });

  // Sol r4 MED: a Generate reply from an earlier opening of the modal never touches the reopened one.
  it('ignores a Generate reply that arrives after the modal was closed and reopened', async () => {
    let answer: (v: unknown) => void = () => {};
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
      .mockResolvedValueOnce({ data: makePreviews(), error: null });
    const { rerender } = render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')).toHaveLength(1));
    rerender(<FinanceChargePreviewModal {...defaultProps} open={false} />);
    rerender(<FinanceChargePreviewModal {...defaultProps} open />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    answer({ data: null, error: { message: 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.', details: null, hint: null, code: '40001' } });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(mockRpc.mock.calls.filter(([name]) => name === 'preview_finance_charges')).toHaveLength(2);
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.anything());
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /generate all/i })).not.toBeDisabled();
  });

  // Sol r4 re-review B2: a late success for an earlier opening still reloads Aging, and the reopened screen has its own
  // key, without touching the reopened screen's rows, selection or open state.
  it('a late success from an earlier opening reloads Aging once and leaves the reopened screen alone', async () => {
    let answer: (v: unknown) => void = () => {};
    const onClose = vi.fn();
    const onSuccess = vi.fn();
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
      .mockResolvedValueOnce({ data: [makePreviews()[1]], error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 1, details: [] }, error: null });
    const props = { open: true, onClose, onSuccess };
    const { rerender } = render(<FinanceChargePreviewModal {...props} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')).toHaveLength(1));
    rerender(<FinanceChargePreviewModal {...props} open={false} />);
    rerender(<FinanceChargePreviewModal {...props} open />);
    await waitFor(() => screen.getByText('Blue Sky Ranch'));
    answer({ data: { charges_generated: 2, total_charged_cents: 10500, details: [] }, error: null });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Blue Sky Ranch')).toBeInTheDocument();
    expect(screen.queryByText('Green Acres Farm')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /generate all/i })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')).toHaveLength(2));
    const [first, second] = mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges').map((c) => c[1]);
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
    expect(second.p_customer_ids).toEqual(['c2']);
  });

  // Sol r4 MED: past midnight the click does not send yesterday's preview; it previews today with a fresh key.
  it('previews again instead of generating when the business date changed since the preview', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: makePreviews(), error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    vi.setSystemTime(new Date('2026-01-16T18:00:00Z'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', 'The date changed. Check the charges and generate again.'));
    expect(mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')).toHaveLength(0);
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('preview_finance_charges', { p_as_of_date: '2026-01-16' }, { count: 'exact' }));
  });

  it('after a date change, the next Generate uses a fresh key for today', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch', details: null, hint: null, code: '' } })
      .mockResolvedValueOnce({ data: makePreviews(), error: null })
      .mockResolvedValueOnce({ data: { charges_generated: 2, details: [] }, error: null });
    render(<FinanceChargePreviewModal {...defaultProps} />);
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.anything()));
    vi.setSystemTime(new Date('2026-01-16T18:00:00Z'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'preview_finance_charges')).toHaveLength(2));
    await waitFor(() => screen.getByText('Green Acres Farm'));
    fireEvent.click(screen.getByRole('button', { name: /generate all/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges')).toHaveLength(2));
    const [first, second] = mockRpc.mock.calls.filter(([name]) => name === 'generate_finance_charges').map((c) => c[1]);
    expect(second.p_as_of_date).toBe('2026-01-16');
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
  });
});
