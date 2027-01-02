/**
 * JobsCustomerFilter.paging.test.tsx — Goal 4 part 3: the Jobs list's Customers filter offers
 * every active customer.
 *
 * The filter's customer list was one request, which the server silently stops at 1,000 rows,
 * so a customer past the cap could not be chosen; a failed read was ignored and the filter
 * just said "No customers". The fake server caps every reply at 1,000 rows like the real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery, pagedRpcReply, SERVER_ROW_CAP } from '../test-utils/inMemoryQuery';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failing: new Set<string>(),
  // Set by a test that answers the vehicles reads itself.
  held: null as Array<(v: unknown) => void> | null,
  toast: vi.fn(),
}));

// A query whose every method chains and whose answer is a read error.
function failingQuery(): Record<string, unknown> {
  const q: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown) => resolve({ data: null, error: { message: 'connection reset' }, count: null });
      }
      return () => q;
    },
  });
  return q;
}

// A query whose every method chains and whose answer comes when the test gives it.
function heldQuery(answers: Array<(v: unknown) => void>): Record<string, unknown> {
  const reply = new Promise((resolve) => { answers.push(resolve); });
  const q: Record<string, unknown> = new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? reply.then.bind(reply) : () => q),
  });
  return q;
}

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return {
    ...actual,
    supabase: {
      from: (table: string) => (H.held && table === 'vehicles' ? heldQuery(H.held) : H.failing.has(table) ? failingQuery() : buildInMemoryQuery(H.tables[table] ?? [])),
      rpc: () => pagedRpcReply({ data: [], error: null }),
    },
  };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin', profile: { id: 'user-1', role: 'admin' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
// Each filter picker shows how many options it was given, its last option, and its empty text.
vi.mock('../components/jobs/MultiSelectDropdown', () => ({
  default: ({ label, options, emptyText }: { label: string; options: Array<{ label: string }>; emptyText?: string }) => (
    <div data-testid={`picker-${label}`}>
      <span>{options.length} options</span>
      <span>last: {options[options.length - 1]?.label ?? ''}</span>
      {options.length === 0 && <span>{emptyText}</span>}
    </div>
  ),
}));

import Jobs from './Jobs';

const TOTAL = SERVER_ROW_CAP + 5;
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 20_000 });
const pad = (i: number) => String(i).padStart(4, '0');

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  H.failing = new Set();
  H.held = null;
  H.tables = {
    customers: [
      ...Array.from({ length: TOTAL }, (_, i) => ({ id: `c${pad(i)}`, farm_name: `Farm ${pad(i)}`, is_active: true })),
      { id: 'c-inactive', farm_name: 'Zz Inactive Farm', is_active: false },
    ],
  };
});
afterEach(cleanup);

describe('Jobs filters whose choices could not be loaded (#4789)', () => {
  it('names each one, and Try again loads them', async () => {
    H.tables.vehicles = [{ id: 'v1', vehicle_name: 'Sprayer 1', status: 'active' }];
    H.tables.application_services_crew = [{ id: 's1', name: 'Ground', is_active: true, sort_order: 1 }];
    for (const table of ['vehicles', 'application_services_crew']) H.failing.add(table);
    render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /More/ }));
    expect(await screen.findByText('Some filter choices could not be loaded: Types, Vehicles.')).toBeInTheDocument();
    expect(screen.getByTestId('picker-Vehicle')).toHaveTextContent('Vehicles could not be loaded. Reload to try again.');
    H.failing.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('picker-Vehicle')).toHaveTextContent('last: Sprayer 1'));
    expect(screen.getByTestId('picker-Type')).toHaveTextContent('last: Ground');
    expect(screen.queryByText(/Some filter choices could not be loaded/)).not.toBeInTheDocument();
  });

  it('an older load that answers after a newer one failed does not hide the failure', async () => {
    H.failing.add('application_services_crew');
    H.held = [];
    render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /More/ }));
    H.held[0]({ data: null, error: { message: 'connection reset' } });
    const again = await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(again);
    fireEvent.click(again);
    await waitFor(() => expect(H.held).toHaveLength(3));
    await act(async () => H.held![2]({ data: null, error: { message: 'connection reset' } }));
    await act(async () => H.held![1]({ data: [{ id: 'v1', vehicle_name: 'Sprayer 1' }], error: null }));
    expect(screen.getByText('Some filter choices could not be loaded: Types, Vehicles.')).toBeInTheDocument();
    // The list it brought is still better than none.
    expect(screen.getByTestId('picker-Vehicle')).toHaveTextContent('last: Sprayer 1');
  });
});

describe('Jobs crop column (#4328)', () => {
  const job = (id: string, over: Row) => ({ id, job_number: id, status: 'scheduled', job_date: '2027-05-01', total_acres: 40, remaining_acres: 40, deleted_at: null,
    customer: { farm_name: 'Test Farm' }, job_chemicals: [], job_tag_assignments: [], job_location_dispatches: [],
    job_fields: [{ crop: null, field: { field_name: 'North', crop_type: 'Soybeans', county: null, state: null } }], ...over });
  it.each([
    { name: 'planned', over: {}, shows: true },
    { name: 'partly sprayed', over: { status: 'in_progress', remaining_acres: 10 }, shows: false },
    { name: 'invoiced', over: { status: 'invoiced', remaining_acres: 0 }, shows: false },
  ])("a $name job with no saved crop: field's current crop shown = $shows", async ({ over, shows }) => {
    H.tables.jobs = [job('JOB-9', over)];
    render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
    await screen.findAllByText('JOB-9');
    expect(screen.queryAllByText('Soybeans').length > 0).toBe(shows);
  });
});

describe('Jobs customer filter past the 1,000-row server cap', () => {
  it('offers all 1,005 active customers and no inactive one', async () => {
    render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
    const picker = await screen.findByTestId('picker-Customers');
    // A read stopped at 1,000 rows offers 1,000 customers and ends at Farm 0999.
    await waitFor(() => expect(picker).toHaveTextContent(`${TOTAL} options`));
    expect(picker).toHaveTextContent(`last: Farm ${pad(TOTAL - 1)}`);
    expect(H.toast).not.toHaveBeenCalledWith('error', 'Failed to load customers for the filter');
  });

  it('a failed read says so instead of an empty "No customers" list', async () => {
    H.failing.add('customers');
    render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
    const picker = await screen.findByTestId('picker-Customers');
    await waitFor(() => expect(picker).toHaveTextContent('Customers could not be loaded. Reload to try again.'));
    expect(picker).toHaveTextContent('0 options');
    expect(H.toast).toHaveBeenCalledWith('error', 'Failed to load customers for the filter');
  });
});
