/**
 * MonthEndClose.test.tsx — Tests for the month-end close page
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockFrom, mockRpc, mockToast, keyResets, mockTie, mockUnbilled } = vi.hoisted(() => ({
  // M9: the prepay balance check has its own mock, so every other test sees customers that tie.
  mockTie: vi.fn(),
  // M7 gap 21: the month's unbilled list has its own mock, so every other test sees nothing unbilled.
  mockUnbilled: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn().mockImplementation(() => Promise.resolve({ data: null, error: null })),
  mockToast: vi.fn(),
  keyResets: new Map<string, number>(),
}));

interface ChainResult {
  data: unknown;
  error: unknown;
  count?: number | null;
}

interface SummaryFixture {
  invoices: {
    posted_count: number;
    total_amount_cents: number;
    total_cost_cents: number;
    draft_count: number;
    voided_count: number;
  };
  payments: { count: number; total_cents: number };
  orders: { count: number; total_cents: number };
  deliveries: { count: number; completed_count: number };
  applications: { count: number; total_acres: number };
  commissions: { earned_cents: number; paid_count: number; basis?: 'billed_share' };
  ar_balance_cents: number;
  review_token?: string;
}

function buildChain(result: ChainResult): Record<string, unknown> {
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

function cleanSummary(): SummaryFixture {
  return {
    invoices: {
      posted_count: 1,
      total_amount_cents: 1000,
      total_cost_cents: 500,
      draft_count: 0,
      voided_count: 0,
    },
    payments: { count: 0, total_cents: 0 },
    orders: { count: 0, total_cents: 0 },
    deliveries: { count: 0, completed_count: 0 },
    applications: { count: 0, total_acres: 0 },
    commissions: { earned_cents: 0, paid_count: 0 },
    ar_balance_cents: 0,
    review_token: 'tok-june',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function mockCleanCloseableSummary() {
  mockRpc.mockImplementation((name: string) => {
    if (name === 'get_monthly_summary') {
      return Promise.resolve({ data: cleanSummary(), error: null });
    }
    return Promise.resolve({ data: null, error: null });
  });
}

async function switchToMonth(monthIndex: number) {
  const monthSelect = await screen.findByLabelText('Month to review');
  fireEvent.change(monthSelect, { target: { value: String(monthIndex) } });
  await waitFor(() => {
    expect(screen.getByLabelText('Month to review')).toHaveValue(String(monthIndex));
  });
}

vi.mock('../lib/db', async () => ({
  supabase: { from: mockFrom, rpc: (name: string, args?: unknown) => (name === 'get_prepay_balance_check' ? mockTie()
    : name === 'get_month_end_unbilled' ? mockUnbilled(args) : mockRpc(name, args)) },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  // The REAL sanitizeError, never a stub. The previous stub invented a `Safe: `
  // prefix the real function never emits, and the assertion below was written
  // against that fiction rather than against what an operator actually sees.
  sanitizeError: (await vi.importActual<typeof import('../lib/errorSanitizer')>(
    '../lib/errorSanitizer',
  )).sanitizeError,
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Test Admin' }, role: 'admin' }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('../hooks/useIdempotencyKey', () => ({
  // Each reset mints a new key per operation, so a test can see whether a key was retired.
  useIdempotencyKey: (op: string) => ({
    getKey: () => `test-idem-key-${op}-${keyResets.get(op) ?? 0}`,
    resetKey: () => { keyResets.set(op, (keyResets.get(op) ?? 0) + 1); },
    getKeyFor: (scope: string) => `test-idem-key-${op}-${scope}`,
    resetKeyFor: () => {},
  }),
}));

vi.mock('../lib/statementPdf', () => ({
  downloadBatchStatements: vi.fn(),
}));

vi.mock('../lib/yearEndSummaryPdf', () => ({
  downloadBatchYearEndSummaries: vi.fn(),
}));

vi.mock('../components/statements/StatementPrintDialog', () => ({ default: () => null }));
vi.mock('../components/reports/YearEndSummaryDialog', () => ({
  default: ({ open, onGenerate }: { open: boolean; onGenerate: (season: number, options: Record<string, boolean>) => void }) => (
    open ? <button onClick={() => onGenerate(2026, {})}>Run year-end test</button> : null
  ),
}));

import MonthEndClose from './MonthEndClose';

function renderMonthEnd() {
  return render(
    <MemoryRouter initialEntries={['/month-end']}>
      <Routes>
        <Route path="/month-end" element={<MonthEndClose />} />
      </Routes>
    </MemoryRouter>,
  );
}

type SelectChangeHandler = (event: { target: { value: string } }) => void;

function getReactSelectChangeHandler(element: HTMLElement): SelectChangeHandler {
  const propsKey = Object.keys(element).find((key) => key.startsWith('__reactProps$'));
  if (!propsKey) throw new Error('React props not found for select');
  const props = (element as unknown as Record<string, unknown>)[propsKey];
  if (!props || typeof props !== 'object') throw new Error('React props are not an object');
  const onChange = (props as { onChange?: unknown }).onChange;
  if (typeof onChange !== 'function') throw new Error('React onChange handler not found');
  return onChange as SelectChangeHandler;
}

describe('MonthEndClose', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-07-10T12:00:00Z'));
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return buildChain({ data: [], count: 0, error: null });
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: null }));
    mockTie.mockImplementation(() => Promise.resolve({ data: [], error: null }));
    mockUnbilled.mockImplementation(() => Promise.resolve({ data: { deliveries: [], rush_orders: [] }, error: null }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders Month-End Close heading', async () => {
    renderMonthEnd();
    await waitFor(() => {
      expect(screen.getByText('Month-End Close')).toBeInTheDocument();
    });
  });

  it('shows current period label', async () => {
    renderMonthEnd();
    await waitFor(() => {
      expect(screen.getByText('July 2026')).toBeInTheDocument();
    });
  });

  it('renders the checklist section', async () => {
    renderMonthEnd();
    await waitFor(() => {
      // Target the section heading specifically. With no summary loaded (mock returns
      // null), the page also renders a "Resolve all checklist items…" fail-closed note
      // (A9 Codex P1), so a broad /checklist/i now matches two elements.
      expect(screen.getByText('Close Checklist')).toBeInTheDocument();
    });
  });

  it('keeps "Roll the Month" unavailable when no summary loaded (fail-closed)', async () => {
    renderMonthEnd();
    await waitFor(() => {
      expect(screen.getByText('Close Checklist')).toBeInTheDocument();
    });
    // With get_monthly_summary returning null, the period cannot be closed: the
    // fail-closed note is shown and the "Roll the Month" button is disabled.
    expect(screen.getByText(/Resolve all checklist items/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Roll the Month' })).toBeDisabled();
  });

  it('renders statements section', async () => {
    renderMonthEnd();
    await waitFor(() => {
      expect(screen.getByText(/statement/i)).toBeInTheDocument();
    });
  });

  it('sanitizes a batch year-end RPC guard error before showing it', async () => {
    let invoicePage = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'invoices') {
        const data = invoicePage++ === 0 ? [{ id: 'invoice-1', customer_id: 'customer-1' }] : [];
        return buildChain({ data, error: null });
      }
      if (table === 'orders') return buildChain({ data: [], count: 0, error: null });
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_batch_year_end_summaries') {
        return Promise.resolve({ data: null, error: { message: 'CUSTOMER_SCOPE_DENIED' } });
      }
      return Promise.resolve({ data: null, error: null });
    });

    renderMonthEnd();
    fireEvent.click(await screen.findByRole('button', { name: 'Year-End Summaries' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run year-end test' }));

    await waitFor(() => {
      // The RPC resolves a PLAIN OBJECT error ({ message: ... }), not an Error --
      // the exact shape postgrest-js returns without `.throwOnError()`. The real
      // sanitizeError reads object-shaped errors and MAPS this guard token to a
      // sentence (errorSanitizer.ts:8). The old stub asserted
      // `Safe: CUSTOMER_SCOPE_DENIED`, which claimed the raw token reached the
      // operator -- the opposite of what this test is named for.
      expect(mockToast).toHaveBeenCalledWith(
        'error',
        'You can only work with customers assigned to you',
      );
    });
  });

  it('keeps the current in-progress month from being closeable', async () => {
    mockCleanCloseableSummary();

    renderMonthEnd();

    await screen.findByText('July 2026');
    await waitFor(() => {
      expect(screen.getByText(/delivery is billed and no rush order is waiting for a price/)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Roll the Month' })).toBeDisabled();
    // The banner, the header hint and the checklist foot all say it.
    expect(screen.getAllByText(/month has not ended yet/i)).toHaveLength(3);
  });

  // NOTE (Codex gate P3): this test only DISCRIMINATES on a host whose timezone differs from
  // America/Chicago (e.g. a UTC CI box) — on a Central workstation the browser clock and the
  // business clock coincide, so a browser-clock regression would still pass here. The
  // host-independent guard is src/lib/dateUtils.test.ts, which pins Intl to America/Chicago.
  it('treats the last evening of the month as still in-progress (Central, not UTC)', async () => {
    vi.setSystemTime(new Date('2026-08-01T02:00:00Z'));
    mockCleanCloseableSummary();

    renderMonthEnd();

    // 02:00Z on Aug 1 is 21:00 Central on Jul 31. The page must default to JULY, not
    // August: the default period is derived from the business clock, not the browser's.
    // (Under TZ=UTC a browser-clock implementation would land on August and fail here.)
    const monthSelect = await screen.findByLabelText('Month to review');
    const yearSelect = await screen.findByLabelText('Year to review');
    expect(monthSelect).toHaveValue('6');
    expect(yearSelect).toHaveValue('2026');

    await screen.findByText('July 2026');
    await waitFor(() => {
      expect(screen.getByText(/delivery is billed and no rush order is waiting for a price/)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Roll the Month' })).toBeDisabled();
    // The banner, the header hint and the checklist foot all say it.
    expect(screen.getAllByText(/month has not ended yet/i)).toHaveLength(3);
  });

  it('keeps an ended month closeable when the checklist is clean', async () => {
    mockCleanCloseableSummary();

    renderMonthEnd();
    await switchToMonth(5);

    await screen.findByText('June 2026');
    await waitFor(() => {
      expect(screen.getByText(/delivery is billed and no rush order is waiting for a price/)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Roll the Month' })).not.toBeDisabled();
  });

  it('keeps a newly-selected period fail-closed when an older summary response resolves late', async () => {
    const slowSummary = deferred<{ data: SummaryFixture; error: null }>();
    let summaryCalls = 0;

    mockRpc.mockImplementation((name: string) => {
      if (name !== 'get_monthly_summary') return Promise.resolve({ data: null, error: null });
      summaryCalls += 1;
      if (summaryCalls === 1) return Promise.resolve({ data: cleanSummary(), error: null });
      if (summaryCalls === 2) return slowSummary.promise;
      return Promise.resolve({ data: null, error: { message: 'summary failed' } });
    });

    renderMonthEnd();
    await screen.findByText('July 2026');

    const monthSelect = await screen.findByLabelText('Month to review');
    const changeMonth = getReactSelectChangeHandler(monthSelect);

    act(() => {
      changeMonth({ target: { value: '5' } });
    });
    await waitFor(() => expect(summaryCalls).toBe(2));

    act(() => {
      changeMonth({ target: { value: '4' } });
    });
    await waitFor(() => expect(summaryCalls).toBe(3));
    await waitFor(() => {
      expect(screen.getByText(/Resolve all checklist items/i)).toBeInTheDocument();
    });

    await act(async () => {
      slowSummary.resolve({ data: cleanSummary(), error: null });
      await slowSummary.promise;
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Roll the Month' })).toBeDisabled();
    });
    expect(screen.getByText(/Resolve all checklist items/i)).toBeInTheDocument();
  });

  it('labels commission as billed-sales commission and AR as today\'s (KI-125, KI-130)', async () => {
    const summary = cleanSummary();
    summary.commissions = { earned_cents: 31500, paid_count: 0, basis: 'billed_share' };
    summary.ar_balance_cents = 1200;
    mockRpc.mockImplementation((name: string) => (name === 'get_monthly_summary'
      ? Promise.resolve({ data: summary, error: null })
      : Promise.resolve({ data: null, error: null })));

    renderMonthEnd();

    expect(await screen.findByText('Current AR (today)')).toBeInTheDocument();
    expect(screen.queryByText('AR Balance')).not.toBeInTheDocument();
    expect(screen.getByText('Commissions on Sales Billed')).toBeInTheDocument();
    expect(screen.getByText(/\$315\.00 on sales billed this period, 0 paid/)).toBeInTheDocument();
  });

  it('keeps the old commission label until the database reports the billed-share basis', async () => {
    const summary = cleanSummary();
    summary.commissions = { earned_cents: 31500, paid_count: 2 };
    mockRpc.mockImplementation((name: string) => (name === 'get_monthly_summary'
      ? Promise.resolve({ data: summary, error: null })
      : Promise.resolve({ data: null, error: null })));

    renderMonthEnd();

    expect(await screen.findByText('Commissions Earned')).toBeInTheDocument();
    expect(screen.queryByText('Commissions on Sales Billed')).not.toBeInTheDocument();
    expect(screen.getByText(/\$315\.00 earned, 2 paid/)).toBeInTheDocument();
  });

  it('asks to confirm a negative commission figure too', async () => {
    const summary = cleanSummary();
    summary.commissions = { earned_cents: -200, paid_count: 0, basis: 'billed_share' };
    mockRpc.mockImplementation((name: string) => (name === 'get_monthly_summary'
      ? Promise.resolve({ data: summary, error: null })
      : Promise.resolve({ data: null, error: null })));

    renderMonthEnd();

    expect(await screen.findByText(/on sales billed this period, 0 paid/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /I have reviewed this and confirm it is correct/i })).toBeInTheDocument();
  });

  it('clears ticked review boxes when switching periods', async () => {
    const paymentSummary = cleanSummary();
    paymentSummary.payments = { count: 2, total_cents: 2500 };
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') {
        return Promise.resolve({ data: paymentSummary, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    renderMonthEnd();

    const checkbox = await screen.findByRole('checkbox', {
      name: /I have reviewed this and confirm it is correct/i,
    });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    await switchToMonth(5);

    const newCheckbox = await screen.findByRole('checkbox', {
      name: /I have reviewed this and confirm it is correct/i,
    });
    expect(newCheckbox).not.toBeChecked();
  });

  it('fails closed when the monthly summary cannot load', async () => {
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') {
        return Promise.resolve({ data: null, error: { message: 'summary failed' } });
      }
      return Promise.resolve({ data: null, error: null });
    });

    renderMonthEnd();

    await waitFor(() => {
      expect(screen.getByText(/Resolve all checklist items/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Roll the Month' })).toBeDisabled();
  });

  it('disables the month/year selects while a close is in flight (Codex R6 structural guard)', async () => {
    // A closeable period (all checklist items pass) + a close RPC that never resolves,
    // so `closing` stays true. The period selects must be disabled while closing, so an
    // admin can't switch months mid-close and have the post-close refresh clobber the
    // newly-selected period.
    const validSummary = {
      invoices: { posted_count: 1, total_amount_cents: 1000, total_cost_cents: 500, draft_count: 0, voided_count: 0 },
      payments: { count: 0, total_cents: 0 },
      orders: { count: 0, total_cents: 0 },
      deliveries: { count: 0, completed_count: 0 },
      applications: { count: 0, total_acres: 0 },
      commissions: { earned_cents: 0, paid_count: 0 },
      ar_balance_cents: 0,
      review_token: 'tok-june',
    };
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') return Promise.resolve({ data: validSummary, error: null });
      if (name === 'close_accounting_period') return new Promise(() => {}); // pending forever -> closing stays true
      return Promise.resolve({ data: null, error: null });
    });

    renderMonthEnd();

    await switchToMonth(5);
    await screen.findByText('June 2026');

    // Period is closeable -> selects enabled, "Roll the Month" enabled.
    const rollBtn = await screen.findByRole('button', { name: 'Roll the Month' });
    await waitFor(() => expect(rollBtn).not.toBeDisabled());
    expect(screen.getByLabelText('Month to review')).not.toBeDisabled();

    // Open the confirm modal and start the (never-resolving) close.
    fireEvent.click(rollBtn);
    const confirmBtn = await screen.findByRole('button', { name: /^Close Period$/i });
    fireEvent.click(confirmBtn);

    // Now closing is in flight -> both period selects are disabled.
    await waitFor(() => {
      expect(screen.getByLabelText('Month to review')).toBeDisabled();
      expect(screen.getByLabelText('Year to review')).toBeDisabled();
    });
  });

  // #2175: the database re-checks the figures this page showed; the page sends what it reviewed.
  async function openCloseModal() {
    renderMonthEnd();
    await switchToMonth(5);
    await screen.findByText('June 2026');
    const rollBtn = await screen.findByRole('button', { name: 'Roll the Month' });
    await waitFor(() => expect(rollBtn).not.toBeDisabled());
    fireEvent.click(rollBtn);
    fireEvent.click(await screen.findByRole('button', { name: /^Close Period$/i }));
  }

  it('sends the review token and both review ticks with the close (#2175)', async () => {
    mockCleanCloseableSummary();
    await openCloseModal();
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('close_accounting_period', expect.objectContaining({
      p_period_end: '2026-06-30',
      p_reviewed_token: 'tok-june',
      p_payments_reviewed: false,
      p_commissions_reviewed: false,
    })));
  });

  it('sends true for the payments and commission ticks the admin ticked (#2175)', async () => {
    const summary = cleanSummary();
    summary.payments = { count: 2, total_cents: 2500 };
    summary.commissions = { earned_cents: 300, paid_count: 0, basis: 'billed_share' };
    mockRpc.mockImplementation((name: string) => Promise.resolve({ data: name === 'get_monthly_summary' ? summary : null, error: null }));
    renderMonthEnd();
    await switchToMonth(5);
    await screen.findByText('June 2026');
    const boxes = await screen.findAllByRole('checkbox', { name: /I have reviewed this and confirm it is correct/i });
    expect(boxes).toHaveLength(2);
    boxes.forEach((box) => fireEvent.click(box));
    const rollBtn = screen.getByRole('button', { name: 'Roll the Month' });
    await waitFor(() => expect(rollBtn).not.toBeDisabled());
    fireEvent.click(rollBtn);
    fireEvent.click(await screen.findByRole('button', { name: /^Close Period$/i }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('close_accounting_period', expect.objectContaining({
      p_reviewed_token: 'tok-june',
      p_payments_reviewed: true,
      p_commissions_reviewed: true,
    })));
  });

  it('keeps Close off and says to reload when the summary has no review token (#2175)', async () => {
    const summary = cleanSummary();
    delete summary.review_token;
    mockRpc.mockImplementation((name: string) => Promise.resolve({ data: name === 'get_monthly_summary' ? summary : null, error: null }));
    renderMonthEnd();
    await switchToMonth(5);
    await screen.findByText('Figures ready to close');
    expect(screen.getByRole('button', { name: 'Roll the Month' })).toBeDisabled();
    // Sol r2 #18: the foot never says the month is ready while the close is off.
    expect(screen.queryByText(/is ready to close\./)).toBeNull();
    expect(screen.getAllByText('Reload this page before closing: it needs the latest update.').length).toBeGreaterThan(0);
  });

  it('reloads the figures and says they changed when the close is refused as stale (#2175)', async () => {
    let summaryCalls = 0;
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') { summaryCalls += 1; return Promise.resolve({ data: cleanSummary(), error: null }); }
      if (name === 'close_accounting_period') {
        return Promise.resolve({ data: null, error: { message: "CLOSE_FIGURES_CHANGED: this month's figures changed since you reviewed them; review them again before closing" } });
      }
      return Promise.resolve({ data: null, error: null });
    });
    await openCloseModal();
    const before = summaryCalls;
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/figures changed since you reviewed them/)));
    await waitFor(() => expect(summaryCalls).toBeGreaterThan(before));
  });

  it('closes again with a fresh key after a lost close reply and a reopen (Sol r5)', async () => {
    let juneStatus: 'open' | 'closed' = 'open';
    mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return buildChain({ data: [], count: 0, error: null });
      if (table === 'accounting_periods') {
        return buildChain({ data: juneStatus === 'open' ? [] : [{
          id: 'period-june', period_start: '2026-06-01', period_end: '2026-06-30',
          status: juneStatus, closed_at: '2026-07-10T12:00:00Z',
        }], error: null });
      }
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') return Promise.resolve({ data: cleanSummary(), error: null });
      if (name === 'close_accounting_period') {
        // The close commits, but its reply is lost.
        juneStatus = 'closed';
        return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
      }
      if (name === 'reopen_accounting_period') {
        juneStatus = 'open';
        return Promise.resolve({ data: { success: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    await openCloseModal();
    const reopenBtn = await screen.findByRole('button', { name: /^Reopen$/i });
    fireEvent.click(reopenBtn);
    fireEvent.change(await screen.findByPlaceholderText(/Explain why this period needs to be reopened/i), { target: { value: 'fix a payment' } });
    fireEvent.click(screen.getByRole('button', { name: /^Reopen Period$/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Reopen$/i })).not.toBeInTheDocument());
    const rollBtn = await screen.findByRole('button', { name: 'Roll the Month' });
    await waitFor(() => expect(rollBtn).not.toBeDisabled());
    fireEvent.click(rollBtn);
    fireEvent.click(await screen.findByRole('button', { name: /^Close Period$/i }));
    await waitFor(() => expect(mockRpc.mock.calls.filter(([n]) => n === 'close_accounting_period')).toHaveLength(2));
    const [first, second] = mockRpc.mock.calls
      .filter(([n]) => n === 'close_accounting_period')
      .map(([, args]) => (args as { p_idempotency_key: string }).p_idempotency_key);
    expect(second).not.toBe(first);
  });

  it('starts a fresh key and says to close again when the month was reopened elsewhere (Sol r6)', async () => {
    let closeCalls = 0;
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') return Promise.resolve({ data: cleanSummary(), error: null });
      if (name === 'close_accounting_period') {
        closeCalls += 1;
        // 1: reply lost (another tab reopens before this tab refreshes); 2: the database refuses the old receipt.
        if (closeCalls === 1) return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
        if (closeCalls === 2) return Promise.resolve({ data: null, error: { message: 'CLOSE_REOPENED_SINCE: this month was reopened after this close; review it and close again' } });
        return Promise.resolve({ data: { success: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    const closeOnce = async () => {
      const rollBtn = await screen.findByRole('button', { name: 'Roll the Month' });
      await waitFor(() => expect(rollBtn).not.toBeDisabled());
      fireEvent.click(rollBtn);
      fireEvent.click(await screen.findByRole('button', { name: /^Close Period$/i }));
    };
    await openCloseModal();
    await waitFor(() => expect(closeCalls).toBe(1));
    await closeOnce();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/reopened since your last close attempt/)));
    await closeOnce();
    await waitFor(() => expect(closeCalls).toBe(3));
    const keys = mockRpc.mock.calls
      .filter(([n]) => n === 'close_accounting_period')
      .map(([, args]) => (args as { p_idempotency_key: string }).p_idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('checklist lines that need work link to the lists holding those items', async () => {
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_monthly_summary') {
        return Promise.resolve({
          data: {
            ...cleanSummary(),
            invoices: { ...cleanSummary().invoices, draft_count: 3 },
            payments: { count: 2, total_cents: 5000 },
            deliveries: { count: 4, completed_count: 3 },
          },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });
    renderMonthEnd();
    expect(await screen.findByText('3 unposted invoice(s) remain')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open chemical invoices' })).toHaveAttribute('href', '/invoices');
    expect(screen.getByRole('link', { name: 'Open field invoice drafts' })).toHaveAttribute('href', '/field-invoices?tab=drafts');
    expect(screen.getByRole('link', { name: 'Open payment history' }))
      .toHaveAttribute('href', '/payment-history?from=2026-07-01&to=2026-07-31');
    expect(screen.getByText(/includes checks entered on Prepay Credits/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open deliveries' })).toHaveAttribute('href', '/deliveries');
    expect(screen.getByRole('link', { name: 'Open AR Aging' })).toHaveAttribute('href', '/ar-aging');
    // Nothing to open where nothing is left: no commissions and no unpriced rush orders this month.
    expect(screen.queryByRole('link', { name: 'Open commission payments' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open orders' })).toBeNull();
  });

  it('choosing the month already shown keeps the page (no blank, no stuck loading)', async () => {
    mockCleanCloseableSummary();
    renderMonthEnd();
    expect(await screen.findByText('Period Summary')).toBeInTheDocument();
    const changeMonth = getReactSelectChangeHandler(screen.getByLabelText('Month to review'));
    act(() => {
      changeMonth({ target: { value: String((screen.getByLabelText('Month to review') as HTMLSelectElement).value) } });
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText('Period Summary')).toBeInTheDocument();
    expect(screen.getByLabelText('Month to review')).not.toBeDisabled();
  });

  describe('M9: prepay balances tie', () => {
    const off = (name: string, stored: number, credits: number) => ({
      customer_id: `id-${name}`, farm_name: name, stored_cents: stored, credits_cents: credits, expected_cents: credits,
      difference_cents: stored - credits, ok: false,
    });

    it('lists each customer that does not tie with stored, credits and difference, and blocks the close', async () => {
      mockCleanCloseableSummary();
      mockTie.mockImplementation(() => Promise.resolve({ data: [off('Cedar Bend Ag', 121000, 109250), off('Prairie Ridge Farms', 52500, 50000), { ...off('Fine Farm', 100, 100), ok: true }], error: null }));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText("Prepay balances don't tie · 2 customers")).toBeInTheDocument();
      expect(screen.getByText('$142.50 in total. Open the history to find the cause.')).toBeInTheDocument();
      expect(screen.getByText('+$117.50')).toBeInTheDocument();
      expect(screen.getByText('$1,092.50')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open Prairie Ridge Farms prepay history' })).toHaveAttribute('href', '/customers/id-Prairie Ridge Farms?section=financials');
      expect(screen.queryByText('Fine Farm')).not.toBeInTheDocument();
      expect(screen.getByText('Resolve all checklist items before closing the period.')).toBeInTheDocument();
    });

    it('says all customers tie when they do', async () => {
      mockCleanCloseableSummary();
      mockTie.mockImplementation(() => Promise.resolve({ data: [{ ...off('A', 1, 1), ok: true }, { ...off('B', 2, 2), ok: true }], error: null }));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('All 2 customers with prepay tie.')).toBeInTheDocument();
    });

    it('fails closed when the check cannot run', async () => {
      mockCleanCloseableSummary();
      mockTie.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'INSUFFICIENT_ROLE' } }));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('The prepay balance check could not run. Reload the page to try again')).toBeInTheDocument();
      expect(screen.getByText('Resolve all checklist items before closing the period.')).toBeInTheDocument();
    });

    it('a month whose only money event is a returned check or an outside refund still needs the payments review (audit X2)', async () => {
      mockRpc.mockImplementation((name: string) => (name === 'get_monthly_summary'
        ? Promise.resolve({ data: { ...cleanSummary(), payments: { count: 0, total_cents: -170000 }, refunds: { count: 1, total_cents: 12000 }, returned_checks: { count: 1, total_cents: 170000 } }, error: null })
        : Promise.resolve({ data: null, error: null })));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('0 payments, less 1 returned check ($1,700.00), totaling -$1,700.00. Also 1 refund paid outside CRX ($120.00). Verify and check the box to confirm.')).toBeInTheDocument();
      expect(screen.queryByText('No payments this period')).not.toBeInTheDocument();
      expect(screen.getByText('Resolve all checklist items before closing the period.')).toBeInTheDocument();
      const tick = screen.getAllByRole('checkbox', { name: /I have reviewed this and confirm it is correct/ })[0];
      fireEvent.click(tick);
      await waitFor(() => expect(screen.queryByText('Resolve all checklist items before closing the period.')).not.toBeInTheDocument());
    });

    it('shows prepay refunded and checks returned in the Period Summary', async () => {
      mockRpc.mockImplementation((name: string) => (name === 'get_monthly_summary'
        ? Promise.resolve({ data: { ...cleanSummary(), refunds: { count: 2, total_cents: 45000 }, returned_checks: { count: 1, total_cents: 40000 } }, error: null })
        : Promise.resolve({ data: null, error: null })));
      renderMonthEnd();
      expect(await screen.findByText('Prepay refunded')).toBeInTheDocument();
      expect(screen.getByText('2 · $450.00')).toBeInTheDocument();
      expect(screen.getByText('Checks returned')).toBeInTheDocument();
      expect(screen.getByText('1 · $400.00')).toBeInTheDocument();
    });

    it('says Payments Received the way Payment History does: counted payments, less the returned checks (X3/X7)', async () => {
      mockRpc.mockImplementation((name: string) => (name === 'get_monthly_summary'
        ? Promise.resolve({ data: { ...cleanSummary(), payments: { count: 11, total_cents: 191800 }, refunds: { count: 2, total_cents: 35000 }, returned_checks: { count: 3, total_cents: 310000 } }, error: null })
        : Promise.resolve({ data: null, error: null })));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('11 payments, less 3 returned checks ($3,100.00)')).toBeInTheDocument();
      expect(screen.getByText('11 payments, less 3 returned checks ($3,100.00), totaling $1,918.00 (includes checks entered on Prepay Credits). Also 2 refunds paid outside CRX ($350.00). Verify and check the box to confirm.')).toBeInTheDocument();
    });
  });

  describe('M7 gap 21: Delivered, not billed yet (a warning the admin reviews)', () => {
    const delivery = (n: number, extra: Record<string, unknown> = {}) => ({
      delivery_id: `del-${n}`, delivery_number: `D-${10480 + n}`, farm_name: `Synthetic Farm ${n}`, completed_on: '2026-06-1' + (n % 10),
      delivered_qty: 10, unbilled_qty: 10, unit: 'Gal', unbilled_cents: 40000, nothing_billed: true, ...extra,
    });
    const rush = (n: number) => ({ order_id: `ord-${n}`, order_number: `ORD-${2290 + n}`, farm_name: `Synthetic Farm R${n}`, order_date: '2026-06-09' });
    const lists = (deliveries: unknown[], rushOrders: unknown[] = []) => () => Promise.resolve({ data: { deliveries, rush_orders: rushOrders }, error: null });
    const tick = () => screen.getByRole('checkbox', { name: /I have reviewed these\. June can close with them unbilled\./ });
    const roll = () => screen.getByRole('button', { name: 'Roll the Month' });

    it('needs review: lists each delivery and rush order, asks for the June period, and keeps the close off', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(lists([delivery(1), delivery(2, { nothing_billed: false, unbilled_qty: 4, unbilled_cents: 16000 })], [rush(1)]));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('Delivered, not billed yet')).toBeInTheDocument();
      expect(mockUnbilled).toHaveBeenLastCalledWith({ p_period_start: '2026-06-01', p_period_end: '2026-06-30' });
      expect(screen.getByText('Needs review (1)')).toBeInTheDocument();
      expect(screen.getByText(/Closing does not bill these\. .* They stay on the Unbilled list for July\./)).toBeInTheDocument();
      expect(screen.getByText('2 June deliveries not fully billed')).toBeInTheDocument();
      expect(screen.getByText('$560.00')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Delivery D-10482, Synthetic Farm 2, .*4 of 10 gal not billed, \$160\.00/ })).toHaveAttribute('href', '/deliveries/del-2');
      expect(screen.getByRole('link', { name: /Order ORD-2291, Synthetic Farm R1, Jun 9, waiting for a price/ })).toHaveAttribute('href', '/orders/ord-1');
      expect(screen.getByRole('link', { name: 'Open the Unbilled list' })).toHaveAttribute('href', '/office-cockpit#cockpit-exceptions');
      expect(tick()).not.toBeChecked();
      expect(roll()).toBeDisabled();
      // Said by the header button and again at the foot of the checklist.
      expect(screen.getAllByText('1 checklist item needs your review before June can close.')).toHaveLength(2);
    });

    it('reviewed: the tick lets June close; the row stays in place, keeps its box and can be unticked', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(lists([delivery(1)], [rush(1)]));
      renderMonthEnd();
      await switchToMonth(5);
      fireEvent.click(await screen.findByRole('checkbox', { name: /I have reviewed these\. June can close/ }));
      await waitFor(() => expect(roll()).not.toBeDisabled());
      expect(screen.getByText('1 delivery ($400.00) and 1 rush order stay unbilled.')).toBeInTheDocument();
      expect(screen.getByText('Needs review (1)')).toBeInTheDocument();
      expect(tick()).toBeChecked();
      expect(screen.queryByText('June ready to close.')).toBeNull();
      expect(screen.getByText('June is ready to close.')).toBeInTheDocument();
      fireEvent.click(tick());
      await waitFor(() => expect(roll()).toBeDisabled());
    });

    it('nothing unbilled: the row is done, has no box and does not hold the close', async () => {
      mockCleanCloseableSummary();
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('Every June delivery is billed and no rush order is waiting for a price.')).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /I have reviewed these/ })).toBeNull();
      expect(screen.getByText(/^Done \(\d\)$/)).toBeInTheDocument();
      await waitFor(() => expect(roll()).not.toBeDisabled());
    });

    it('long list: shows the first 5 of each and links to all of them', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(lists(Array.from({ length: 23 }, (_, i) => delivery(i + 1)), Array.from({ length: 7 }, (_, i) => rush(i + 1))));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('23 June deliveries not fully billed')).toBeInTheDocument();
      expect(screen.getAllByRole('link', { name: /^Delivery D-/ })).toHaveLength(5);
      expect(screen.getAllByRole('link', { name: /^Order ORD-/ })).toHaveLength(5);
      expect(screen.getByRole('link', { name: 'Show all 23 deliveries in the Unbilled list' })).toHaveAttribute('href', '/office-cockpit#cockpit-exceptions');
    });

    it('rush orders only: the overflow link names the rush orders and opens Orders (Sol r2 #17)', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(lists([], Array.from({ length: 7 }, (_, i) => rush(i + 1))));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText('7 rush orders waiting for a price')).toBeInTheDocument();
      expect(screen.getAllByRole('link', { name: /^Order ORD-/ })).toHaveLength(5);
      expect(screen.getByRole('link', { name: 'Show all 7 rush orders' })).toHaveAttribute('href', '/orders');
      expect(screen.queryByText(/Show all 0 deliveries/)).toBeNull();
    });

    it('mixed units show no quantities; a tiny remainder still shows; an unknown amount is never counted as $0 (Sol r2 #12, #13, #20)', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(lists([
        delivery(1, { nothing_billed: false, unit: null, unbilled_qty: 5, delivered_qty: 60, unbilled_cents: 16000 }),
        delivery(2, { nothing_billed: false, unit: 'Gal', unbilled_qty: 0.004, delivered_qty: 10, unbilled_cents: 2 }),
        delivery(3, { unbilled_cents: null }),
      ]));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByRole('link', { name: /Delivery D-10481, .*partly billed, \$160\.00/ })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Delivery D-10482, .*0\.004 of 10 gal not billed, \$0\.02/ })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Delivery D-10483, .*nothing billed, amount not known/ })).toBeInTheDocument();
      expect(screen.getByText('$160.02 + amount not known')).toBeInTheDocument();
      fireEvent.click(tick());
      expect(await screen.findByText('3 deliveries ($160.02 + amount not known) stay unbilled.')).toBeInTheDocument();
    });

    it('a malformed list is handled as could-not-load, not a crash (Sol r2 #19)', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(() => Promise.resolve({ data: { deliveries: [null], rush_orders: [] }, error: null }));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText(/Could not check for unbilled deliveries/)).toBeInTheDocument();
      expect(roll()).toBeDisabled();
    });

    it.each([
      ['a number unit', { unit: 123 }],
      ['an object farm name', { farm_name: { name: 'x' } }],
      ['a string amount', { unbilled_cents: '100' }],
      ['a fractional cent amount', { unbilled_cents: 100.5 }],
      ['a missing amount field', { unbilled_cents: undefined }],
    ])('a row with %s is handled as could-not-load, not a crash (Sol r3 #11)', async (_label, bad) => {
      mockCleanCloseableSummary();
      const row = { delivery_id: 'd1', delivery_number: 'D-1', farm_name: 'Farm', completed_on: '2026-06-10', delivered_qty: 10, unbilled_qty: 4, unit: 'Gal', unbilled_cents: 100, nothing_billed: false, ...bad };
      mockUnbilled.mockImplementation(() => Promise.resolve({ data: { deliveries: [row], rush_orders: [] }, error: null }));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText(/Could not check for unbilled deliveries/)).toBeInTheDocument();
    });

    it('could not load: never read as empty; the row stays open until an admin checks and ticks it', async () => {
      mockCleanCloseableSummary();
      mockUnbilled.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'Permission denied: requires admin' } }));
      renderMonthEnd();
      await switchToMonth(5);
      expect(await screen.findByText(/Could not check for unbilled deliveries\. Reload the page, or open the Unbilled list/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open the Unbilled list' })).toBeInTheDocument();
      expect(roll()).toBeDisabled();
      fireEvent.click(tick());
      await waitFor(() => expect(roll()).not.toBeDisabled());
    });
  });
});
