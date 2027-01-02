/**
 * Change Locations on a field-application invoice, with the REAL page and the REAL
 * Select Locations window. Only the database, auth, toast and map are mocked.
 *
 * Bug (2026-12-25): confirming the window rebuilt every location from the field record, so
 * typed applied acres went back to the full field and the customer could be billed for acres
 * that were not sprayed. Planted acres and wind direction were lost, and a field turned off
 * since the invoice was saved dropped off it.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { mockFrom, mockRpc } = vi.hoisted(() => ({ mockFrom: vi.fn(), mockRpc: vi.fn() }));

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: mockRpc },
  assertRpcResult: <T,>(data: T) => data,
  checkMutationResult: () => {},
  sanitizeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  RpcErrorCodes: {},
  hasRpcCode: () => false,
  rpcCodeDetail: () => null,
}));
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/costFields')>()),
  withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
// Hooks answer with the same objects every render, as the real ones do; the page reloads otherwise.
vi.mock('../contexts/AuthContext', () => {
  const auth = { profile: { id: 'user-1', role: 'admin' }, role: 'admin' };
  return { useAuth: () => auth };
});
vi.mock('../components/ui/Toast', () => {
  const value = { toast: vi.fn() };
  return { useToast: () => value };
});
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../components/map/CRXMap', () => ({ default: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock('../components/map/FieldBoundaryLayer', () => ({ default: () => <div /> }));
vi.mock('react-router-dom', () => {
  const navigate = vi.fn();
  const params = { id: 'inv-1' };
  const searchParams = [new URLSearchParams(), vi.fn()];
  const location = { key: 'default', pathname: '/', search: '', hash: '', state: null };
  return {
    useNavigate: () => navigate,
    useParams: () => params,
    useSearchParams: () => searchParams,
    useNavigationType: () => 'POP',
    useLocation: () => location,
    Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  };
});

import FieldApplicationInvoice from './FieldApplicationInvoice';

function field(id: string, name: string, acres: number, active = true) {
  return {
    id, field_name: name, crop_type: 'corn', total_acres: acres, measured_acres: null, override_acres: null,
    customer_id: 'cust-1', is_active: active, customer: { farm_name: 'Test Farm' }, billing_defaults: [],
  };
}

// In the server's name order. 'Creek' was turned off after the invoice was saved.
const FIELDS = [
  field('f-alder', 'Alder', 20),
  field('f-birch', 'Birch', 80),
  field('f-creek', 'Creek', 60, false),
  field('f-dune', 'Dune', 40),
  field('f-old', 'Old Place', 90, false),
];

function location(fieldId: string, mapNumber: number, sortOrder: number, values: Record<string, unknown>) {
  const f = FIELDS.find((row) => row.id === fieldId)!;
  return {
    id: `loc-${fieldId}`, field_id: fieldId, map_number: mapNumber, total_acres: f.total_acres, crop_type: 'soybeans',
    sort_order: sortOrder, field: { ...f, customer: { farm_name: 'Test Farm' } }, ...values,
  };
}

let locationRows: unknown[] = [];

/** Answers a fields read the way the server would: applies is_active and the or() filter. */
function fieldRowsFor(filters: string[]) {
  return FIELDS.filter((f) => filters.every((filter) => filter.split(/,(?![^(]*\))/).some((term) => {
    if (term === 'is_active.eq.true') return f.is_active;
    const ids = /^id\.in\.\((.*)\)$/.exec(term);
    if (ids) return ids[1].split(',').includes(f.id);
    throw new Error(`Unexpected fields filter: ${term}`);
  })));
}

function chainFor(table: string) {
  const filters: string[] = [];
  const rows = (): unknown[] => {
    if (table === 'fields') return fieldRowsFor(filters);
    if (table === 'field_app_locations') return locationRows;
    if (table === 'invoices' || table === 'invoices_postable') {
      return [{
        id: 'inv-1', invoice_number: 'INV-1', invoice_type: 'field_application', invoice_date: '2026-04-29', season: 2026,
        header_notes: '', status: 'draft', customer_id: 'cust-1', application_service_id: null, invoice_group_id: null,
        total_amount_cents: 1000, invoice_post_version: 'v1',
      }];
    }
    if (table === 'invoice_items') {
      return [{
        id: 'chem-1', product_id: null, description: 'Example chemical', rate_per_acre: 2, rate_unit: 'oz', quantity: 102,
        unit_size: 'oz', unit_price_cents: 100, extended_cents: 10200, cost_cents: 0, sort_order: 0,
      }];
    }
    return [];
  };
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'in', 'is', 'not', 'order', 'limit', 'range', 'gte', 'lte', 'neq']) chain[m] = vi.fn(() => chain);
  chain.eq = vi.fn((column: string, value: unknown) => { filters.push(`${column}.eq.${value}`); return chain; });
  chain.or = vi.fn((expression: string) => { filters.push(expression); return chain; });
  chain.single = vi.fn(async () => ({ data: rows()[0] ?? null, error: null }));
  chain.maybeSingle = chain.single;
  chain.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: rows(), error: null, count: rows().length }).then(resolve);
  return chain;
}

function lastCall(name: string) {
  return mockRpc.mock.calls.filter(([rpc]) => rpc === name).at(-1)?.[1];
}

async function openInvoiceAndWindow() {
  await act(async () => { render(<FieldApplicationInvoice />); });
  await screen.findByRole('cell', { name: 'Birch' });
  fireEvent.click(screen.getByRole('button', { name: 'Change Locations' }));
  const dialog = await screen.findByRole('dialog', { name: 'Select Locations' });
  await within(dialog).findByText('Dune');
  return dialog;
}

async function confirmAndSave(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: /^Select/ }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Select Locations' })).not.toBeInTheDocument());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save$/i })); });
  await waitFor(() => expect(lastCall('save_field_app_invoice')).toBeDefined());
  return lastCall('save_field_app_invoice') as { p_locations: unknown[]; p_chemicals: Array<{ quantity: number }> };
}

const birchKept = {
  field_id: 'f-birch', map_number: 4, total_acres: 80, planted_acres: 78.5, applied_acres: 31.5,
  crop_type: 'soybeans', wind_direction: 'NW',
};
const creekKept = {
  field_id: 'f-creek', map_number: 2, total_acres: 60, planted_acres: 55, applied_acres: 19.5,
  crop_type: 'soybeans', wind_direction: 'S',
};

describe('FieldApplicationInvoice — Change Locations keeps the fields already on the invoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation(chainFor);
    mockRpc.mockImplementation(async (name: string) => ({
      data: name === 'save_field_app_invoice'
        ? { invoice_ids: ['inv-1'], invoice_group_id: null, saved_location_ids: [] }
        : name === 'derive_customer_shares_from_fields' ? { rows: [], customers: [] } : { success: true },
      error: null,
    }));
    locationRows = [
      location('f-birch', 4, 0, { applied_acres: 40, planted_acres: 78.5, wind_direction: 'NW' }),
      location('f-creek', 2, 1, { applied_acres: 19.5, planted_acres: 55, wind_direction: 'S' }),
    ];
  });

  it('names a spray job that may be the same work, from the fields and date on the page', async () => {
    const other = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (name: string, args: unknown) => (name === 'get_jobs_like_hand_made_invoice'
      ? { data: [{ job_id: 'job-9', job_number: 'J-9', job_date: '2026-04-28', billed: true }], error: null } : other(name, args)));
    await act(async () => { render(<FieldApplicationInvoice />); });
    expect(await screen.findByText(/J-9 \(Apr 28, 2026, already billed\)/)).toBeInTheDocument();
    expect(lastCall('get_jobs_like_hand_made_invoice')).toEqual({ p_field_ids: ['f-birch', 'f-creek'], p_product_ids: [], p_invoice_date: '2026-04-29' });
  });

  it('keeps typed acres, planted acres, wind, crop and map number, and defaults only the added field', async () => {
    await act(async () => { render(<FieldApplicationInvoice />); });
    const birchRow = (await screen.findByRole('cell', { name: 'Birch' })).closest('tr')!;
    fireEvent.change(within(birchRow).getByRole('spinbutton'), { target: { value: '31.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Locations' }));
    const dialog = await screen.findByRole('dialog', { name: 'Select Locations' });
    fireEvent.click(await within(dialog).findByText('Alder'));

    const saved = await confirmAndSave(dialog);

    expect(saved.p_locations).toEqual([
      { ...birchKept, sort_order: 0 },
      { ...creekKept, sort_order: 1 },
      {
        field_id: 'f-alder', map_number: 5, total_acres: 20, planted_acres: null, applied_acres: 20,
        crop_type: 'corn', wind_direction: null, sort_order: 2,
      },
    ]);
    // 2 oz on 31.5 + 19.5 + 20 = 71 true acres; the full fields would be 160.
    expect(saved.p_chemicals[0].quantity).toBe(142);
    expect(lastCall('derive_customer_shares_from_fields')).toEqual({
      p_field_ids: ['f-birch', 'f-creek', 'f-alder'],
      p_applied_acres_map: { 'f-birch': 31.5, 'f-creek': 19.5, 'f-alder': 20 },
    });
  });

  it('takes off an unselected field and leaves the other one alone', async () => {
    const dialog = await openInvoiceAndWindow();
    fireEvent.click(within(dialog).getByText('Birch'));

    const saved = await confirmAndSave(dialog);

    expect(saved.p_locations).toEqual([{ ...creekKept, sort_order: 0 }]);
    expect(saved.p_chemicals[0].quantity).toBe(39);
  });

  it('lists a turned-off field only when it is already on the invoice', async () => {
    const dialog = await openInvoiceAndWindow();
    const creekRow = within(dialog).getByText('Creek').closest('tr')!;
    expect(within(creekRow).getByRole('checkbox')).toBeChecked();
    expect(within(creekRow).getByText('(inactive)')).toBeInTheDocument();
    expect(within(dialog).getAllByText('(inactive)')).toHaveLength(1);
    expect(within(dialog).queryByText('Old Place')).not.toBeInTheDocument();
  });

  it('numbers added fields past a saved field that has no map number', async () => {
    locationRows = [location('f-birch', 0, 0, { map_number: null, applied_acres: 40, planted_acres: null, wind_direction: null })];
    const dialog = await openInvoiceAndWindow();
    fireEvent.click(within(dialog).getByText('Alder'));

    const saved = await confirmAndSave(dialog) as unknown as { p_locations: Array<{ map_number: number }> };

    expect(saved.p_locations.map((l) => l.map_number)).toEqual([1, 2]);
  });
});
