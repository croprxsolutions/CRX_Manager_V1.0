/**
 * Quotes.test.tsx: the redesigned quotes list keeps today's filters, row actions
 * and bulk selection (Quotes UI redesign, Task 7). Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, rpcs: [] as string[], role: 'admin', dup: null as Promise<unknown> | null, dupCalls: 0, convertError: null as string | null, toast: vi.fn(), approval: [] as Array<{ isCurrent?: () => boolean } | undefined> }));

// A query that ignores its filters and answers with the table's rows.
function fixedQuery(rows: unknown, error: unknown = null): Record<string, unknown> {
  const reply = { data: rows, error, count: Array.isArray(rows) ? rows.length : null };
  const q: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(reply);
      return () => q;
    },
  });
  return q;
}

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const client = {
    from: (table: string) => fixedQuery(H.tables[table] ?? []),
    rpc: (name: string) => {
      H.rpcs.push(name);
      if (name === 'duplicate_quote') H.dupCalls += 1;
      if (name === 'convert_quote_to_order' && H.convertError) return fixedQuery(null, { message: H.convertError });
      return name === 'duplicate_quote' && H.dup ? H.dup : fixedQuery({ success: true, bookings: [] });
    },
  };
  return { ...actual, supabase: client, supabaseUntyped: client };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../lib/notificationTriggers', () => ({ notifyLargeOrder: vi.fn(), notifyCreditLimitExceeded: vi.fn() }));
vi.mock('../lib/metrics', () => ({ trackBusinessEvent: vi.fn() }));
vi.mock('../lib/orderConfirmedEmail', () => ({ sendOrderConfirmedEmail: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: H.role, full_name: 'Signed-in user' }, role: H.role, deniedPages: [] }),
}));
vi.mock('../contexts/BelowCostApprovalContext', () => ({
  useBelowCostApproval: () => ({
    runWithBelowCostApproval: (run: (reason: string | null) => unknown, options?: { isCurrent?: () => boolean }) => {
      H.approval.push(options);
      return run(null);
    },
  }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'idem', resetKey: vi.fn(), getKeyFor: () => 'idem', resetKeyFor: vi.fn() }),
}));

import Quotes from './Quotes';

const quote = (n: number, status: string, over: Row = {}): Row => ({
  id: `q${n}`,
  quote_number: `Q-TEST-${n}`,
  status,
  quote_sections: [{ confidence: 'firm' }],
  tier: 1,
  is_planned: false,
  customer_id: 'c1',
  created_at: '2026-10-01T12:00:00Z',
  expires_at: null,
  deleted_at: null,
  total_price: 100 * n,
  customer: { farm_name: `Test Farm ${n}` },
  ...over,
});

const at = (path: string) => render(<MemoryRouter initialEntries={[path]}><Quotes /></MemoryRouter>);

beforeEach(() => { H.tables = {}; H.rpcs = []; H.role = 'admin'; });
afterEach(cleanup);

describe('Quotes list', () => {
  it('keeps old status sort links working with the displayed levels', async () => {
    H.tables.quotes = [quote(1, 'sent', { quote_sections: [] }), quote(2, 'sent')];
    at('/quotes?sort=status:asc');
    await screen.findByText('Q-TEST-1');
    expect(screen.getAllByText(/^Q-TEST-/).map((el) => el.textContent)).toEqual(['Q-TEST-2', 'Q-TEST-1']);
  });

  it('filters sent quotes by level and reveals cancelled quotes without losing the others', async () => {
    H.tables.quotes = [
      quote(1, 'sent', { quote_sections: [{ confidence: null }] }),
      quote(2, 'sent', { quote_sections: [{ confidence: 'maybe' }] }),
      quote(3, 'sent'), quote(4, 'cancelled'), quote(5, 'cancelled'),
    ];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.queryByText('Q-TEST-4')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show cancelled (2)' })).toBeVisible();
    const search = screen.getByRole('textbox', { name: 'Search by quote number, customer or product' });
    fireEvent.change(search, { target: { value: 'Farm 4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show cancelled (1)' }));
    expect(screen.queryByText('Q-TEST-5')).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Q-TEST-4')).toBeInTheDocument();
    expect(screen.getByText('Q-TEST-1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide cancelled (2)' }));
    expect(screen.queryByText('Q-TEST-4')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Presented' }));
    expect(screen.getByText('Q-TEST-1')).toBeInTheDocument();
    expect(screen.queryByText('Q-TEST-2')).not.toBeInTheDocument();
    expect(screen.queryByText('Q-TEST-3')).not.toBeInTheDocument();
  });

  it('Planned programs chip toggles the filter', async () => {
    H.tables.quotes = [quote(1, 'draft', { is_planned: true }), quote(2, 'sent')];
    at('/quotes');
    await screen.findByText('Q-TEST-2');
    const chip = screen.getByRole('button', { name: 'Planned programs' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Q-TEST-1')).toBeInTheDocument();
    expect(screen.queryByText('Q-TEST-2')).not.toBeInTheDocument();

    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Q-TEST-2')).toBeInTheDocument();
  });

  it('?filter=planned turns the chip on', async () => {
    H.tables.quotes = [quote(1, 'draft', { is_planned: true }), quote(2, 'sent')];
    at('/quotes?filter=planned');
    await screen.findByText('Q-TEST-1');
    expect(screen.getByRole('button', { name: 'Planned programs' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Q-TEST-2')).not.toBeInTheDocument();
  });

  it('Duplicate does not jump to the copy when the rep already left the page (#4209)', async () => {
    let finish: (v: unknown) => void = () => {};
    H.dup = new Promise((resolve) => { finish = resolve; });
    H.dupCalls = 0;
    H.tables.quotes = [quote(1, 'draft')];
    render(
      <MemoryRouter initialEntries={['/quotes']}>
        <Routes>
          <Route path="/quotes" element={<Quotes />} />
          <Route path="/quotes/:id" element={<p>Quote page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }));

    await waitFor(() => expect(H.dupCalls).toBe(1));
    const before = window.location.href;
    window.history.pushState({}, '', '/deliveries'); // the browser address moves before the next page shows
    try {
      finish({ data: { quote_id: 'q-copy', quote_number: 'Q-COPY' }, error: null });
      await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Quote duplicated as Q-COPY. Open it from Quotes.'));
      expect(screen.queryByText('Quote page')).not.toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', before);
      H.dup = null;
    }
  });

  it('Duplicate does not jump when the rep left and came back to Quotes before it finished (#4209)', async () => {
    let finish: (v: unknown) => void = () => {};
    H.dup = new Promise((resolve) => { finish = resolve; });
    H.dupCalls = 0;
    H.toast.mockClear();
    H.tables.quotes = [quote(1, 'draft')];
    const before = window.location.href;
    const beforeState = window.history.state;
    window.history.replaceState({ key: 'visit-1' }, '', '/quotes');
    render(
      <MemoryRouter initialEntries={['/quotes']}>
        <Routes>
          <Route path="/quotes" element={<Quotes />} />
          <Route path="/quotes/:id" element={<p>Quote page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(H.dupCalls).toBe(1));
    window.history.pushState({ key: 'visit-2' }, '', '/quotes'); // a later visit to the same address
    try {
      finish({ data: { quote_id: 'q-copy', quote_number: 'Q-COPY' }, error: null });
      await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Quote duplicated as Q-COPY. Open it from Quotes.'));
      expect(screen.queryByText('Quote page')).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(beforeState, '', before);
      H.dup = null;
    }
  });

  it('Duplicate does not jump when the rep left and pressed Back before it finished (#4223)', async () => {
    let finish: (v: unknown) => void = () => {};
    H.dup = new Promise((resolve) => { finish = resolve; });
    H.dupCalls = 0;
    H.toast.mockClear();
    H.tables.quotes = [quote(1, 'draft')];
    render(
      <MemoryRouter initialEntries={['/quotes']}>
        <Routes>
          <Route path="/quotes" element={<Quotes />} />
          <Route path="/quotes/:id" element={<p>Quote page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(H.dupCalls).toBe(1));
    // Back returns to the same entry, so the address and key match again; only the history move tells.
    window.dispatchEvent(new PopStateEvent('popstate'));
    try {
      finish({ data: { quote_id: 'q-copy', quote_number: 'Q-COPY' }, error: null });
      await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Quote duplicated as Q-COPY. Open it from Quotes.'));
      expect(screen.queryByText('Quote page')).not.toBeInTheDocument();
    } finally {
      H.dup = null;
    }
  });

  it('a late Duplicate reloads the list so the saved copy shows (#4223 Luna)', async () => {
    let finish: (v: unknown) => void = () => {};
    H.dup = new Promise((resolve) => { finish = resolve; });
    H.dupCalls = 0;
    H.tables.quotes = [quote(1, 'draft')];
    render(
      <MemoryRouter initialEntries={['/quotes']}>
        <Routes>
          <Route path="/quotes" element={<Quotes />} />
          <Route path="/quotes/:id" element={<p>Quote page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(H.dupCalls).toBe(1));
    window.dispatchEvent(new PopStateEvent('popstate'));
    H.tables.quotes = [quote(1, 'draft'), quote(2, 'draft')]; // the copy is now saved
    try {
      finish({ data: { quote_id: 'q2', quote_number: 'Q-TEST-2' }, error: null });
      expect(await screen.findByText('Q-TEST-2')).toBeInTheDocument();
    } finally {
      H.dup = null;
    }
  });

  it('a second Duplicate click while the first is running sends no second request (#4226)', async () => {
    let finish: (v: unknown) => void = () => {};
    H.dup = new Promise((resolve) => { finish = resolve; });
    H.dupCalls = 0;
    H.tables.quotes = [quote(1, 'draft')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }));
    }
    await waitFor(() => expect(H.dupCalls).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(H.dupCalls).toBe(1);
    finish({ data: { quote_id: 'q-copy', quote_number: 'Q-COPY' }, error: null });
    H.dup = null;
  });

  it('tells the below-cost prompt the rep has left, so a late refusal never prompts on the next screen (#4224)', async () => {
    H.dup = new Promise(() => {});
    H.approval.length = 0;
    H.tables.quotes = [quote(1, 'draft')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(H.approval).toHaveLength(1));
    const isCurrent = H.approval[0]?.isCurrent;
    expect(isCurrent?.()).toBe(true);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(isCurrent?.()).toBe(false);
    H.dup = null;
  });

  it('row menu offers Draw whole booking only for sent (Booked) and revised', async () => {
    H.tables.quotes = [quote(1, 'draft'), quote(2, 'sent'), quote(3, 'revised'), quote(4, 'accepted')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    const itemsFor = (n: number) => {
      fireEvent.click(screen.getByRole('button', { name: `Actions for Q-TEST-${n}` }));
      const names = within(screen.getByRole('menu')).getAllByRole('menuitem').map((el) => el.textContent);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      return names;
    };
    expect(itemsFor(1)).toEqual(['Duplicate']);
    expect(itemsFor(2)).toEqual(['Draw whole booking', 'Duplicate']);
    expect(itemsFor(3)).toEqual(['Draw whole booking', 'Duplicate']);
    expect(itemsFor(4)).toEqual(['Duplicate']);
  });

  // The whole booking is converted by admins only, the same as "Convert whole booking" on the quote.
  it("a sales rep's row menu has no Draw whole booking; Duplicate stays", async () => {
    H.role = 'sales_rep';
    H.tables.quotes = [quote(1, 'sent', { salesman_id: 'user-1' }), quote(2, 'revised', { salesman_id: 'user-1' })];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    for (const n of [1, 2]) {
      fireEvent.click(screen.getByRole('button', { name: `Actions for Q-TEST-${n}` }));
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Duplicate']);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    }
  });

  it("an admin's Draw whole booking still converts the booking", async () => {
    H.tables.quotes = [quote(1, 'sent')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Draw whole booking' }));
    await screen.findByText('Draw the whole booking?');
    const confirm = await screen.findByRole('button', { name: /^Create order/ });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(H.rpcs).toContain('convert_quote_to_order'));
  });

  it.each([['sent', 'Open Q-TEST-1. Press Revise quote first. '], ['revised', 'Open Q-TEST-1. ']])('a price refusal from the list stays until closed and says where to go (%s)', async (status, lead) => {
    H.convertError = 'QUOTE_RESEND_REQUIRED: This quote\'s prices ended Dec 01, 2026 and Product is now $11 (quoted $10). Choose "Use today\'s prices", save and send the quote again, then try again.';
    try {
      H.tables.quotes = [quote(1, status)];
      at('/quotes');
      await screen.findByText('Q-TEST-1');
      fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Draw whole booking' }));
      const confirm = await screen.findByRole('button', { name: /^Create order/ });
      await waitFor(() => expect(confirm).toBeEnabled());
      fireEvent.click(confirm);
      await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', `${lead}This quote's prices ended Dec 01, 2026 and Product is now $11 (quoted $10). Choose "Use today's prices", save and send the quote again, then try again.`, { sticky: true, key: 'price-refusal' }));
    } finally { H.convertError = null; }
  });

  it('header checkbox selects only draft, sent and revised rows', async () => {
    H.tables.quotes = [quote(1, 'draft'), quote(2, 'sent'), quote(3, 'revised'), quote(4, 'accepted'), quote(5, 'declined')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.queryByRole('button', { name: /Select All/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select Q-TEST-4' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select Q-TEST-5' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all quotes' }));
    for (const n of [1, 2, 3]) expect(screen.getByRole('checkbox', { name: `Select Q-TEST-${n}` })).toBeChecked();
    expect(screen.getByText('3 selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all quotes' }));
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
  });

  describe('bulk selection covers visible quotes only', () => {
    const SEARCH = { name: 'Search by quote number, customer or product' };
    const seed = () => {
      H.tables.quotes = [quote(1, 'draft'), quote(2, 'sent'), quote(3, 'revised'), quote(4, 'accepted')];
      // Search "Test Farm 1" hides everything but Q-TEST-1; use a shared term instead.
      H.tables.quotes[0].customer = { farm_name: 'Hidden Acres' };
    };
    const search = (v: string) => fireEvent.change(screen.getByRole('textbox', SEARCH), { target: { value: v } });

    it('Select all selects only selectable rows that pass the search', async () => {
      seed();
      at('/quotes');
      await screen.findByText('Q-TEST-1');
      search('Test Farm');
      expect(screen.queryByText('Q-TEST-1')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select all quotes' }));
      expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-2' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-3' })).toBeChecked();
      expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent('2 selected');
      search('');
      expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' })).not.toBeChecked();
    });

    it('a selected row that a search hides leaves the selection and the bar', async () => {
      seed();
      at('/quotes');
      await screen.findByText('Q-TEST-1');
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-2' }));
      expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent('2 selected');
      search('Test Farm');
      expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent('1 selected');
      search('Hidden Acres');
      expect(screen.getByText('Q-TEST-1')).toBeInTheDocument();
      search('Test Farm 3');
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });

    it('a row hidden by search is not selected again when the search is cleared', async () => {
      seed();
      at('/quotes');
      await screen.findByText('Q-TEST-1');
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' }));
      search('Test Farm');
      search('');
      expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' })).not.toBeChecked();
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });

    it('the delete confirm counts only visible selected quotes', async () => {
      seed();
      at('/quotes');
      await screen.findByText('Q-TEST-1');
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-2' }));
      search('Test Farm');
      fireEvent.click(within(screen.getByRole('region', { name: 'Bulk actions' })).getByRole('button', { name: 'Delete quotes' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toMatch(/\b1 quote\b/);
      expect(dialog.textContent).not.toMatch(/\b2 quotes\b/);
    });
  });

  it('Clear filters appears only when a filter is active', async () => {
    H.tables.quotes = [quote(1, 'draft', { is_planned: true }), quote(2, 'sent')];
    at('/quotes');
    await screen.findByText('Q-TEST-2');
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Planned programs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Planned programs' })).toHaveAttribute('aria-pressed', 'false');

    // The status filter counts too.
    fireEvent.click(screen.getByRole('button', { name: 'All Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Booked' }));
    expect(screen.queryByText('Q-TEST-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('desktop keeps the planned-programs tip in the toolbar and uses brand-green checkboxes', async () => {
    H.tables.quotes = [quote(1, 'sent')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(within(screen.getByTestId('quote-results')).queryByRole('button', { name: 'More info' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select all quotes' })).toHaveClass('accent-crx-green');
    expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' })).toHaveClass('accent-crx-green');
  });

  it('the results strip is always there: count, then "N of M", then the selection bar with the same actions', async () => {
    H.tables.quotes = [quote(1, 'draft', { is_planned: true }), quote(2, 'sent'), quote(3, 'accepted')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    const strip = () => screen.getByTestId('quote-results');
    expect(strip().textContent).toBe('3 quotesClear filters');
    // Clear filters keeps its space while no filter is on: in the strip, just hidden.
    const clear = within(strip()).getByText('Clear filters');
    expect(clear).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Planned programs' }));
    expect(strip().textContent).toBe('1 of 3 quotesClear filters');
    expect(within(strip()).getByRole('button', { name: 'Clear filters' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    // Search narrows the count the same way (no rows found still keeps the strip).
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' }), { target: { value: 'nothing matches' } });
    expect(strip().textContent).toBe('0 of 3 quotesClear filters');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' }), { target: { value: '' } });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-2' }));
    const bar = within(strip()).getByRole('region', { name: 'Bulk actions' });
    expect(bar).toHaveTextContent('1 selected');
    // Short labels show below lg (narrow card with the sidebar open); the full names stay the accessible names.
    expect(within(bar).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Deselect', 'Export CSV', 'Download PDF', 'Delete quotes']);
    // The bar is the strip, so it sits after the search, never above it.
    expect(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' }).compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(within(bar).getByRole('button', { name: 'Delete quotes' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /^Keep / }));

    fireEvent.click(within(strip()).getByRole('button', { name: 'Deselect' }));
    expect(strip().textContent).toBe('3 quotesClear filters');
  });

  it('status filter options use the plain labels, and the row badge keeps their casing', async () => {
    H.tables.quotes = [quote(1, 'closed_short')];
    at('/quotes');
    // The status Dropdown also renders a hidden native <select>, so look for the badge span.
    expect(await screen.findByText('Closed short', { selector: 'span' })).not.toHaveClass('capitalize');
    fireEvent.click(screen.getByRole('button', { name: 'All Status' }));
    const options = screen.getAllByRole('option').map((el) => el.textContent);
    expect(options).toEqual(['All', 'Draft', 'Presented', 'Maybe', 'Booked', 'All sent', 'Revised', 'Accepted', 'Declined', 'Expired', 'Cancelled', 'Fulfilled', 'Closed short']);
  });

  it('desktop search uses the long board placeholder, and Import quotes is reachable on phone too', async () => {
    H.tables.quotes = [quote(1, 'draft')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' })).toHaveAttribute('placeholder', 'Search by quote number, customer or product');
    // Desktop button, plus a ⋯ next to New quote for phones (CSS picks one).
    expect(screen.getByRole('button', { name: 'Import quotes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More quote actions' }));
    expect(screen.getByRole('menuitem', { name: 'Import quotes' })).toBeInTheDocument();
  });

  it('the status filter is green-tinted only while a status is picked', async () => {
    H.tables.quotes = [quote(1, 'draft'), quote(2, 'sent')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.getByRole('button', { name: 'All Status' })).not.toHaveClass('bg-crx-green-light');
    fireEvent.click(screen.getByRole('button', { name: 'All Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Booked' }));
    expect(screen.getByRole('button', { name: 'Booked Status' })).toHaveClass('bg-crx-green-light');
  });

  it('row badges use the quote palette (Revised violet, Fulfilled teal, Closed short orange)', async () => {
    H.tables.quotes = [quote(1, 'revised'), quote(2, 'closed_by_application'), quote(3, 'closed_short')];
    at('/quotes');
    expect(await screen.findByText('Revised', { selector: 'span' })).toHaveClass('bg-violet-100');
    expect(screen.getByText('Fulfilled', { selector: 'span' })).toHaveClass('bg-teal-100');
    expect(screen.getByText('Closed short', { selector: 'span' })).toHaveClass('bg-orange-100');
  });
});

describe('Quotes list on a phone', () => {
  beforeEach(() => {
    // DataTable switches to mobileRow cards below 768px.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)', media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const atWithQuotePage = (path: string) => render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/quotes" element={<Quotes />} />
        <Route path="/quotes/:id" element={<p>Quote page</p>} />
      </Routes>
    </MemoryRouter>,
  );

  it('a card checkbox tap selects without opening the quote, the menu opens, and the card opens the quote', async () => {
    H.tables.quotes = [quote(1, 'sent')];
    atWithQuotePage('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.queryByRole('columnheader')).not.toBeInTheDocument(); // the card layout, not the table

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' }));
    expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' })).toBeChecked();
    expect(screen.queryByText('Quote page')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Q-TEST-1' }));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Draw whole booking', 'Duplicate']);
    expect(screen.queryByText('Quote page')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Q-TEST-1' }));
    expect(await screen.findByText('Quote page')).toBeInTheDocument();
  });

  it('the results line stays in every state, and Select all is disabled (not removed) when nothing is selectable', async () => {
    H.tables.quotes = [quote(1, 'accepted', { is_planned: true }), quote(2, 'sent'), quote(3, 'draft')];
    atWithQuotePage('/quotes');
    await screen.findByText('Q-TEST-1');
    const line = () => screen.getByTestId('quote-results');
    const selectAll = () => within(line()).getByRole('checkbox', { name: 'Select all quotes' });
    expect(line().textContent).toBe('3 quotesClear filters');
    expect(within(line()).getByText('Clear filters')).not.toBeVisible();
    expect(selectAll()).toBeEnabled();

    // Planned on leaves only an accepted quote: the box stays, disabled.
    fireEvent.click(screen.getByRole('button', { name: 'Planned programs' }));
    expect(line().textContent).toBe('1 of 3 quotesClear filters');
    expect(selectAll()).toBeDisabled();
    expect(within(line()).getByRole('button', { name: 'Clear filters' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    // Selects the same rows as before (draft, sent, revised) and says so in the same line.
    fireEvent.click(selectAll());
    expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-2' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Q-TEST-3' })).toBeChecked();
    expect(line().textContent).toBe('2 of 2 selectedClear filters');
  });

  it('the planned-programs tip sits in the results line, checkboxes are brand green, and a selected card is outlined', async () => {
    H.tables.quotes = [quote(1, 'sent'), quote(2, 'draft')];
    atWithQuotePage('/quotes');
    await screen.findByText('Q-TEST-1');
    const line = screen.getByTestId('quote-results');
    expect(within(line).getByRole('button', { name: 'More info' })).toBeInTheDocument();
    // The tip is no longer in the chip row (only the open-bookings tip and this one exist).
    expect(screen.getByRole('button', { name: 'Planned programs' }).parentElement).not.toContainElement(within(line).getByRole('button', { name: 'More info' }));
    expect(within(line).getByRole('checkbox', { name: 'Select all quotes' })).toHaveClass('accent-crx-green');

    const box = screen.getByRole('checkbox', { name: 'Select Q-TEST-1' });
    expect(box).toHaveClass('accent-crx-green');
    const card = screen.getByRole('button', { name: 'Q-TEST-1' }).closest('[data-selected]')!;
    expect(card).toHaveAttribute('data-selected', 'false');
    expect(card).not.toHaveClass('ring-crx-green');
    fireEvent.click(box);
    expect(card).toHaveAttribute('data-selected', 'true');
    expect(card).toHaveClass('ring-2', 'ring-crx-green', 'bg-crx-green-tint');
  });

  it('the bulk bar docks at the bottom, after the list, with Deselect and all three actions', async () => {
    H.tables.quotes = [quote(1, 'sent'), quote(2, 'draft')];
    atWithQuotePage('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Q-TEST-1' }));

    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(bar).toHaveClass('fixed');
    expect(bar).toHaveTextContent('1 selected');
    // Not above the search: after the search and after the last card.
    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' }), bar)).toBe(true);
    expect(follows(screen.getByRole('button', { name: 'Q-TEST-2' }), bar)).toBe(true);
    expect(within(bar).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Deselect', 'Export CSV', 'Download PDF', 'Delete quotes']);
    expect(within(bar).getByRole('button', { name: 'Export CSV' })).toHaveTextContent(/^CSV$/);

    fireEvent.click(within(bar).getByRole('button', { name: 'Delete quotes' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /^Keep / }));

    fireEvent.click(within(bar).getByRole('button', { name: 'Deselect' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
  });

  it('the Sort chip replaces the native select and sorts like it did', async () => {
    H.tables.quotes = [quote(2, 'sent'), quote(5, 'draft'), quote(3, 'revised')];
    atWithQuotePage('/quotes');
    await screen.findByText('Q-TEST-2');
    expect(screen.queryByRole('combobox', { name: 'Sort by' })).not.toBeInTheDocument();
    const cards = () => screen.getAllByRole('button', { name: /^Q-TEST-/ }).map((el) => el.textContent);
    expect(cards()).toEqual(['Q-TEST-2', 'Q-TEST-5', 'Q-TEST-3']);

    // One "Sort" in the name, not "Sort Sort ...".
    const chip = screen.getByRole('button', { name: 'Sort order' });
    expect(chip).toHaveTextContent(/^Sort$/);
    expect(chip).not.toHaveClass('bg-crx-green-light');
    fireEvent.click(chip);
    expect(screen.getAllByRole('option').map((el) => el.textContent)).toEqual([
      'As listed',
      'Quote number, A to Z', 'Quote number, Z to A',
      'Status, A to Z', 'Status, Z to A',
      'Tier, 1 to 3', 'Tier, 3 to 1',
      'Total, low to high', 'Total, high to low',
      'Created, oldest first', 'Created, newest first',
      'Expires, soonest first', 'Expires, latest first',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Total, high to low' }));
    // total_price desc: the same order the native select's "Total ↓" gave.
    expect(cards()).toEqual(['Q-TEST-5', 'Q-TEST-3', 'Q-TEST-2']);
    expect(screen.getByRole('button', { name: /^Total, high to low/ })).toHaveClass('bg-crx-green-light');

    fireEvent.click(screen.getByRole('button', { name: /^Total, high to low/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Status, A to Z' }));
    expect(cards()).toEqual(['Q-TEST-2', 'Q-TEST-5', 'Q-TEST-3']); // Booked, Draft, Revised

    fireEvent.click(screen.getByRole('button', { name: /^Status, A to Z/ }));
    fireEvent.click(screen.getByRole('option', { name: 'As listed' }));
    expect(cards()).toEqual(['Q-TEST-2', 'Q-TEST-5', 'Q-TEST-3']);
    expect(screen.getByRole('button', { name: 'Sort order' })).toHaveTextContent(/^Sort$/);
  });

  it('phone search has the short placeholder, long names wrap, and expiry shows a year only when it differs', async () => {
    const thisYear = new Date().getFullYear();
    const longName = 'Synthetic Extraordinarily Long Farm Name Partnership Holdings';
    H.tables.quotes = [
      quote(1, 'sent', { expires_at: `${thisYear}-12-31`, customer: { farm_name: longName } }),
      quote(2, 'sent', { expires_at: `${thisYear + 1}-09-30` }),
    ];
    atWithQuotePage('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' })).toHaveAttribute('placeholder', 'Quote, customer or product');
    const name = screen.getByText(longName);
    expect(name).not.toHaveClass('truncate');
    expect(name).toHaveClass('break-words');
    expect(screen.getByText('Expires Dec 31')).toBeInTheDocument();
    expect(screen.getByText(`Expires Sep 30, ${thisYear + 1}`)).toBeInTheDocument();
  });
});

describe('Quotes list remembers the view and offers Mine to a sales rep', () => {
  function QuotePage() {
    const navigate = useNavigate();
    return <button type="button" onClick={() => navigate(-1)}>Back to quotes</button>;
  }
  const withQuotePage = () => render(
    <MemoryRouter initialEntries={['/quotes']}>
      <Routes>
        <Route path="/quotes" element={<Quotes />} />
        <Route path="/quotes/:id" element={<QuotePage />} />
      </Routes>
    </MemoryRouter>,
  );

  it('Back from a quote brings back the search and status filter', async () => {
    H.tables.quotes = [quote(1, 'draft'), quote(2, 'sent'), quote(3, 'sent')];
    withQuotePage();
    await screen.findByText('Q-TEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'All Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Booked' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' }), { target: { value: 'Farm 3' } });
    expect(screen.queryByText('Q-TEST-2')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Q-TEST-3'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to quotes' }));

    expect(await screen.findByText('Q-TEST-3')).toBeInTheDocument();
    expect(screen.queryByText('Q-TEST-1')).not.toBeInTheDocument();
    expect(screen.queryByText('Q-TEST-2')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search by quote number, customer or product' })).toHaveValue('Farm 3');
  });

  it('the office sees no Mine / All toggle', async () => {
    H.tables.quotes = [quote(1, 'draft')];
    at('/quotes');
    await screen.findByText('Q-TEST-1');
    expect(screen.queryByRole('group', { name: 'Show my quotes or all quotes' })).not.toBeInTheDocument();
  });

  it('a sales rep starts on All; Mine keeps quotes they sell, created, or whose grower is theirs', async () => {
    H.role = 'sales_rep';
    H.tables.quotes = [
      quote(1, 'draft', { salesman_id: 'user-1' }),
      quote(2, 'draft', { created_by: 'user-1', salesman_id: 'rep-2' }),
      quote(3, 'draft', { salesman_id: 'rep-2', customer: { farm_name: 'My Grower', assigned_sales_rep: 'user-1' } }),
      quote(4, 'draft', { salesman_id: 'rep-2', created_by: 'rep-2', customer: { farm_name: 'Their Grower', assigned_sales_rep: 'rep-2' } }),
    ];
    at('/quotes');
    await screen.findByText('Q-TEST-4');
    const group = screen.getByRole('group', { name: 'Show my quotes or all quotes' });
    expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(group).getByRole('button', { name: 'Mine' }));
    expect(within(group).getByRole('button', { name: 'Mine' })).toHaveAttribute('aria-pressed', 'true');
    for (const n of [1, 2, 3]) expect(screen.getByText(`Q-TEST-${n}`)).toBeInTheDocument();
    expect(screen.queryByText('Q-TEST-4')).not.toBeInTheDocument();

    fireEvent.click(within(group).getByRole('button', { name: 'All' }));
    expect(screen.getByText('Q-TEST-4')).toBeInTheDocument();
  });

  it('?mine=1 opens a sales rep on Mine, and is ignored for the office', async () => {
    H.role = 'sales_rep';
    H.tables.quotes = [quote(1, 'draft', { salesman_id: 'user-1' }), quote(2, 'draft', { salesman_id: 'rep-2' })];
    at('/quotes?mine=1');
    await screen.findByText('Q-TEST-1');
    expect(screen.queryByText('Q-TEST-2')).not.toBeInTheDocument();
    cleanup();

    H.role = 'admin';
    at('/quotes?mine=1');
    expect(await screen.findByText('Q-TEST-2')).toBeInTheDocument();
  });
});
