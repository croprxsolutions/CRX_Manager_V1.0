/**
 * FieldSetup.saveNavigation.test.tsx — a NEW field whose acreage step fails after the field saved.
 *
 * Bug (seen in the private test app, 2026-11-01): the move to the saved field was stopped by the
 * Unsaved Changes prompt, and Stay left the user on /fields/new, where saving again created a
 * second field. Uses the REAL data router, the REAL hook and the REAL modal.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';

// Same module copy for the page's useNavigate and the hook's useBlocker.
vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockDrawnPolygon, mockFrom, mockHasKey, mockResetKeyFor, mockRpc, mockToast } = vi.hoisted(() => ({
  mockDrawnPolygon: {
    drawId: 'draw-1',
    acres: 40,
    label: 'Part 1',
    polygon: {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [[[-89.05, 39.15], [-89.0475, 39.15], [-89.0475, 39.1523], [-89.05, 39.1523], [-89.05, 39.15]]],
      },
    },
  },
  mockFrom: vi.fn(),
  mockHasKey: vi.fn(() => false),
  mockResetKeyFor: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: mockRpc },
  assertRpcResult: <T,>(data: unknown): T => data as T,
  checkMutationResult: vi.fn(),
  rpcAuthErrorMessage: () => null,
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/fieldsGeojsonCache', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/fieldsGeojsonCache')>(),
  getCachedFieldsGeojson: vi.fn().mockResolvedValue([]),
}));
vi.mock('../lib/plssLookup', () => ({ lookupPlss: vi.fn() }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'key', resetKey: vi.fn(), getKeyFor: () => 'key', resetKeyFor: mockResetKeyFor, hasKeyFor: mockHasKey }),
}));
vi.mock('../components/customers/CustomerSearchPicker', () => ({
  default: ({ onSelect, selectedLabel }: { onSelect: (customer: { id: string; farm_name: string }) => void; selectedLabel?: string }) => (
    <>
      <output aria-label="Selected owner">{selectedLabel}</output>
      <button type="button" onClick={() => onSelect({ id: 'customer-1', farm_name: 'Test Farm' })}>Pick owner</button>
      <button type="button" onClick={() => onSelect({ id: 'customer-2', farm_name: 'Other Farm' })}>Pick another owner</button>
    </>
  ),
}));
vi.mock('../components/map/CRXMap', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('../components/map/DrawLayer', () => ({
  default: ({ onPolygonsChange }: { onPolygonsChange?: (polygons: unknown[]) => void }) => (
    <>
      <button type="button" onClick={() => onPolygonsChange?.([mockDrawnPolygon])}>Draw boundary</button>
      <button type="button" onClick={() => onPolygonsChange?.([])}>Delete every part</button>
    </>
  ),
}));
vi.mock('../components/map/AddressSearch', () => ({ default: () => null }));
vi.mock('../components/map/FieldBoundaryLayer', () => ({ default: () => null }));
vi.mock('../components/map/FieldObstacleLayer', () => ({ default: () => null }));

import FieldSetup from './FieldSetup';
import { Sentry } from '../lib/sentry';

function chain(row: unknown) {
  const self: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'or', 'not', 'order', 'limit', 'ilike']) self[m] = () => self;
  self.maybeSingle = () => Promise.resolve({ data: row, error: null });
  const promise = Promise.resolve({ data: [], error: null });
  self.then = promise.then.bind(promise);
  return self;
}

// FP-1 split tables: one version whose payers are [customer id, farm, micro-percent].
function withSplit(payers: Array<[string, string, number]>, fieldRow: unknown) {
  return (table: string) => {
    if (table !== 'field_billing_split_versions') return chain(table === 'fields' ? fieldRow : null);
    const self = chain(null);
    const rows = Promise.resolve({ data: [{
      id: 'version-1', version_number: 1, effective_from: '1900-01-01', history_known: false, created_by: null,
      created_at: '2026-11-24T00:00:00Z',
      field_billing_split_payers: payers.map(([id, farm, micro]) => ({
        customer_id: id, product_share_micro_pct: micro, application_share_micro_pct: micro, customer: { farm_name: farm },
      })),
    }], error: null });
    self.then = rows.then.bind(rows);
    return self;
  };
}

// The tab-close warning is armed exactly while the page holds unsaved changes (useUnsavedChanges).
function leaveWarningArmed() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function saveFieldCalls() {
  return mockRpc.mock.calls.filter(([name]) => name === 'save_field');
}

async function renderNewField() {
  const router = createMemoryRouter(
    [{ path: '/fields/:id', element: <FieldSetup /> }],
    { initialEntries: ['/fields/new'] },
  );
  render(<RouterProvider router={router} />);
  fireEvent.change(await screen.findByLabelText(/Field Name/), { target: { value: 'North 80' } });
  fireEvent.click(screen.getByRole('button', { name: 'Pick owner' }));
  return router;
}

describe('FieldSetup duplicate-name warning', () => {
  function pendingLookup() {
    type Result = { data: Array<{ field_name: string }> };
    let resolve!: (result: Result) => void;
    const promise = new Promise<Result>((done) => { resolve = done; });
    return { promise, resolve };
  }

  it('clears while typing and ignores an older lookup after the name changes', async () => {
    const olderLookup = pendingLookup();
    let lookupCount = 0;
    mockFrom.mockImplementation((table: string) => {
      const query = chain(null);
      if (table === 'fields') query.limit = () => ++lookupCount === 2
        ? olderLookup.promise : Promise.resolve({ data: [{ field_name: 'North 80' }] });
      return query;
    });
    await renderNewField();
    const name = screen.getByLabelText(/Field Name/);
    const warning = 'A field named "North 80" already exists for this customer.';
    expect(await screen.findByText(warning)).toBeVisible();
    fireEvent.blur(name);
    fireEvent.change(name, { target: { value: 'South 40' } });
    expect(screen.queryByText(warning)).toBeNull();
    await act(async () => olderLookup.resolve({ data: [{ field_name: 'North 80' }] }));
    expect(screen.queryByText(warning)).toBeNull();
  });

  it('clears the previous owner warning while checking the newly picked owner', async () => {
    const newOwnerLookup = pendingLookup();
    mockFrom.mockImplementation((table: string) => {
      const query = chain(null);
      if (table === 'fields') {
        let customerId = '';
        query.eq = (_column: string, id: string) => { customerId = id; return query; };
        query.limit = () => customerId === 'customer-2'
          ? newOwnerLookup.promise : Promise.resolve({ data: [{ field_name: 'North 80' }] });
      }
      return query;
    });
    await renderNewField();
    const warning = 'A field named "North 80" already exists for this customer.';
    expect(await screen.findByText(warning)).toBeVisible();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pick another owner' })));
    expect(screen.queryByText(warning)).toBeNull();
    await act(async () => newOwnerLookup.resolve({ data: [{ field_name: 'NORTH 80' }] }));
    expect(await screen.findByText('A field named "NORTH 80" already exists for this customer.')).toBeVisible();
  });
});

describe('FieldSetup — a new field whose acreage step fails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockReset();
    mockHasKey.mockReturnValue(false);
    mockFrom.mockImplementation((table: string) => chain(
      table === 'fields' ? { id: 'field-1', field_name: 'North 80', customer_id: 'customer-1' } : null,
    ));
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') return Promise.resolve({ data: 'field-1', error: null });
      if (name === 'set_field_override_acres' || name === 'set_field_boundary') {
        return Promise.resolve({ data: null, error: new Error('forced failure') });
      }
      return Promise.resolve({ data: [], error: null });
    });
  });

  it('moves to the saved field with no prompt when the acres to bill fail, and keeps the message', async () => {
    const router = await renderNewField();
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '123.4' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/fields/field-1'));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('123.4 acres to bill could not be applied'));
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();

    await screen.findByRole('button', { name: /Save Changes/ });
    expect(saveFieldCalls()).toHaveLength(1);
    fireEvent.change(screen.getByDisplayValue('Select crop...'), { target: { value: 'corn' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(saveFieldCalls()).toHaveLength(2));
    expect(saveFieldCalls()[1][1]).toMatchObject({ p_field_id: 'field-1' });
  });

  it('moves to the saved field with no prompt when the boundary fails, and keeps the message', async () => {
    const router = await renderNewField();
    fireEvent.click(await screen.findByRole('button', { name: 'Draw boundary' }));
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/fields/field-1'));
    expect(mockToast).toHaveBeenCalledWith('error', 'Field saved but the boundary could not be measured. Please re-draw and save.');
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();
  });

  it('a changed retry after a lost create opens the created field and applies none of the edit', async () => {
    const router = await renderNewField();
    mockRpc.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '20' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Create Field/ })));
    await waitFor(() => expect(saveFieldCalls()).toHaveLength(1));

    mockHasKey.mockReturnValue(true); // the lost attempt's key is kept
    fireEvent.change(screen.getByLabelText(/Field Name/), { target: { value: 'South 40' } });
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/fields/field-1'));
    expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('An earlier save may already have created this field'));
    expect(mockRpc.mock.calls.some(([name]) => name === 'set_field_override_acres')).toBe(false);
  });

  it('opens the saved field from an edited retry refusal without applying the edited acres', async () => {
    const fieldId = '9cde1a4c-2b10-4a6b-a8a8-7c1234567890';
    const router = await renderNewField();
    mockRpc.mockImplementation((name: string) => {
      if (name !== 'save_field') return Promise.resolve({ data: [], error: null });
      if (saveFieldCalls().length === 1) return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve({ data: null, error: {
        code: '22023', message: 'IDEMPOTENCY_INTENT_MISMATCH',
        details: JSON.stringify({ operation: 'save_field', result: { field_id: fieldId } }),
      } });
    });
    const create = screen.getByRole('button', { name: /Create Field/ });
    await act(async () => fireEvent.click(create));
    expect(saveFieldCalls()).toHaveLength(1);
    expect(router.state.location.pathname).toBe('/fields/new');
    expect(mockResetKeyFor).not.toHaveBeenCalled();

    mockHasKey.mockReturnValue(true);
    fireEvent.change(screen.getByLabelText(/Field Name/), { target: { value: 'South 40' } });
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '35' } });
    fireEvent.click(create);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/fields/${fieldId}`));
    expect(saveFieldCalls()).toHaveLength(2);
    expect(mockResetKeyFor).toHaveBeenCalledExactlyOnceWith('new');
    expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('The first save created this field. Your later edits were not applied.'));
    expect(mockRpc.mock.calls.some(([name]) => name === 'set_field_override_acres')).toBe(false);
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();
  });

  it('makes a new field available to the map picker before the cached list expires', async () => {
    const { getCachedFieldsGeojson, invalidateFieldsGeojsonCache } = await vi.importActual<typeof import('../lib/fieldsGeojsonCache')>('../lib/fieldsGeojsonCache');
    invalidateFieldsGeojsonCache();
    const fieldId = 'field-1';
    let mapRows: { id: string }[] = [];
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_fields_with_geojson') {
        const query = { order: () => query, range: () => Promise.resolve({ data: mapRows, count: mapRows.length, error: null }) };
        return query;
      }
      if (name === 'save_field') {
        mapRows = [{ id: fieldId }];
        return Promise.resolve({ data: fieldId, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
    await expect(getCachedFieldsGeojson()).resolves.toEqual([]);
    const router = await renderNewField();
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/fields/${fieldId}`));
    await expect(getCachedFieldsGeojson()).resolves.toEqual([{ id: fieldId }]);
  });

  it('a changed retry whose first attempt never reached the server keeps its acreage', async () => {
    mockRpc.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    await renderNewField();
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));
    await waitFor(() => expect(saveFieldCalls()).toHaveLength(1));

    mockHasKey.mockReturnValue(true);
    // The saved row holds this retry's details, so this retry created it.
    mockFrom.mockImplementation((table: string) => chain(
      table === 'fields' ? { field_name: 'South 40', customer_id: 'customer-1', state: 'IL', irrigation: false, is_active: true } : null,
    ));
    fireEvent.change(screen.getByLabelText(/Field Name/), { target: { value: 'South 40' } });
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('set_field_override_acres', expect.objectContaining({ p_field_id: 'field-1', p_override_acres: 35 })));
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it('a retry that changes only the acreage saves it on the field', async () => {
    mockRpc.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    await renderNewField();
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));
    await waitFor(() => expect(saveFieldCalls()).toHaveLength(1));

    mockHasKey.mockReturnValue(true);
    fireEvent.change(screen.getByLabelText(/Acres to bill/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Field/ }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('set_field_override_acres', expect.objectContaining({ p_field_id: 'field-1', p_override_acres: 35 })));
  });
});

describe('FieldSetup — saving an existing field', () => {
  const original = { id: 'field-1', field_name: 'North 80', customer_id: 'customer-1', total_acres: 12 };

  beforeEach(() => {
    vi.clearAllMocks();
    mockHasKey.mockReturnValue(false);
    let fieldRow = original;
    mockFrom.mockImplementation((table: string) => chain(table === 'fields' ? fieldRow : null));
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') return Promise.resolve({ data: true, error: null });
      if (name === 'set_field_boundary') {
        fieldRow = { ...original, total_acres: 40 };
        return Promise.resolve({ data: { measured_acres: 40, billable_acres: 40 }, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
  });

  it('shows the newer owner and clears the unsaved warning without remounting the form or map', async () => {
    const initial = { ...original, customer: { farm_name: 'Test Farm' }, irrigation: null, notes: '' };
    const updated = { ...initial, customer_id: 'customer-2', customer: { farm_name: 'Other Farm' }, notes: 'New note' };
    let saved = false;
    let finishRead!: (result: { data: typeof updated; error: null }) => void;
    const refresh = vi.fn(() => new Promise((resolve) => { finishRead = resolve; }));
    mockFrom.mockImplementation((table: string) => {
      const query = chain(table === 'fields' ? initial : null);
      if (table === 'fields' && saved) query.maybeSingle = refresh;
      return query;
    });
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') {
        saved = true;
        return Promise.resolve({ data: 'field-1', error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByLabelText('Selected owner')).toHaveTextContent('Test Farm');
    const notes = screen.getByPlaceholderText('General notes about this field...');
    const draw = screen.getByRole('button', { name: 'Draw boundary' });
    fireEvent.change(notes, { target: { value: 'New note' } });
    await waitFor(() => expect(leaveWarningArmed()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(notes).toBeInTheDocument();
    expect(draw).toBeInTheDocument();
    await act(async () => finishRead({ data: updated, error: null }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ customer_id: 'customer-1', irrigation: false, changed_columns: ['notes'] });
    expect(screen.getByLabelText('Selected owner')).toHaveTextContent('Other Farm');
    expect(notes).toHaveValue('New note');
    expect(draw).toBeInTheDocument();
    expect(mockRpc.mock.calls.filter(([name]) => name === 'get_field_geojson')).toHaveLength(1);
    await waitFor(() => expect(leaveWarningArmed()).toBe(false));
  });

  it('rechecks the duplicate name against the owner the post-save read returns (#3096)', async () => {
    const initial = { ...original, customer: { farm_name: 'Test Farm' }, irrigation: null, notes: '' };
    const updated = { ...initial, customer_id: 'customer-2', customer: { farm_name: 'Other Farm' }, notes: 'New note' };
    let saved = false;
    mockFrom.mockImplementation((table: string) => {
      const query = chain(table === 'fields' ? (saved ? updated : initial) : null);
      if (table !== 'fields') return query;
      // The duplicate lookup: customer-2 already has a "North 80", customer-1 does not.
      let owner = '';
      query.eq = (column: string, value: string) => { if (column === 'customer_id') owner = value; return query; };
      query.limit = () => Promise.resolve({ data: owner === 'customer-2' ? [{ id: 'field-9', field_name: 'North 80' }] : [], error: null });
      return query;
    });
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') {
        saved = true;
        return Promise.resolve({ data: 'field-1', error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByLabelText('Selected owner')).toHaveTextContent('Test Farm');
    const name = screen.getByLabelText(/Field Name/);
    fireEvent.blur(name);
    fireEvent.change(screen.getByPlaceholderText('General notes about this field...'), { target: { value: 'New note' } });
    await waitFor(() => expect(leaveWarningArmed()).toBe(true));
    expect(screen.queryByText(/already exists for this customer/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(screen.getByLabelText('Selected owner')).toHaveTextContent('Other Farm');
    // The warning used to stay checked against customer-1 and never showed.
    expect(await screen.findByText(/A field named "North 80" already exists for this customer/)).toBeInTheDocument();
  });

  it('sends an explicit IL edit on a field with a blank state along with the edited notes', async () => {
    mockFrom.mockImplementation((table: string) => chain(table === 'fields' ? { ...original, state: null } : null));
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    const state = await screen.findByLabelText('State');
    expect(state).toHaveValue('');
    fireEvent.change(state, { target: { value: 'IL' } });
    fireEvent.change(screen.getByPlaceholderText('General notes about this field...'), { target: { value: 'New note' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ state: 'IL', notes: 'New note', changed_columns: ['state', 'notes'] });
  });

  it('does not send irrigation as changed when it was checked then unchecked on a field with no stored value (#3095)', async () => {
    mockFrom.mockImplementation((table: string) => chain(table === 'fields' ? { ...original, irrigation: null } : null));
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    const irrigated = await screen.findByRole('checkbox', { name: 'Irrigated field' });
    fireEvent.click(irrigated);
    fireEvent.click(irrigated);
    expect(irrigated).not.toBeChecked();
    fireEvent.change(screen.getByPlaceholderText('General notes about this field...'), { target: { value: 'New note' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    // Irrigation used to be listed too, so this save would turn off irrigation another user had just turned on.
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ notes: 'New note', changed_columns: ['notes'] });
  });

  it('keeps the saved form open and warns when the detail refresh fails', async () => {
    const readError = { message: 'Read failed' };
    let saved = false;
    mockFrom.mockImplementation((table: string) => {
      const query = chain(table === 'fields' ? original : null);
      if (table === 'fields' && saved) query.maybeSingle = () => Promise.resolve({ data: null, error: readError });
      return query;
    });
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') {
        saved = true;
        return Promise.resolve({ data: 'field-1', error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    const notes = await screen.findByPlaceholderText('General notes about this field...');
    fireEvent.change(notes, { target: { value: 'New note' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('Field updated, but the latest details could not be loaded.')));
    expect(notes).toHaveValue('New note');
    expect(screen.queryByText('This field could not be loaded')).not.toBeInTheDocument();
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), { tags: { source: 'fetch', action: 'reload_field_details_after_save' } });
    await waitFor(() => expect(leaveWarningArmed()).toBe(false));
  });

  it('does not resend billed acres as a detail edit after a boundary save and a failed override', async () => {
    let overrideAttempts = 0;
    const base = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((name: string) => {
      if (name === 'set_field_override_acres') {
        return ++overrideAttempts === 1
          ? Promise.resolve({ data: null, error: { message: 'Override failed' } })
          : Promise.resolve({ data: { billable_acres: 55 }, error: null });
      }
      return base(name);
    });
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    fireEvent.change(await screen.findByLabelText(/Acres to bill/), { target: { value: '55' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draw boundary' }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('could not be applied')));
    expect(saveFieldCalls()).toHaveLength(0);

    fireEvent.change(screen.getByPlaceholderText('General notes about this field...'), { target: { value: 'New note' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(saveFieldCalls()).toHaveLength(1);
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ notes: 'New note', total_acres: 40, changed_columns: ['notes'] });
    expect(mockRpc.mock.calls.filter(([name]) => name === 'set_field_boundary')).toHaveLength(1);
    expect(overrideAttempts).toBe(2);
  });

  it('sends the acres the boundary save stored, not the acres loaded at the start', async () => {
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Draw boundary' }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(saveFieldCalls()).toHaveLength(0); // a boundary-only save changes no field details

    fireEvent.change(screen.getByDisplayValue('Select crop...'), { target: { value: 'corn' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(saveFieldCalls()).toHaveLength(1));
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ crop_type: 'corn', total_acres: 40, changed_columns: ['crop_type'] });
    expect(mockRpc.mock.calls.filter(([name]) => name === 'set_field_boundary')).toHaveLength(1);
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();
  });

  it('shows a renamed field in the map picker before the cached list expires', async () => {
    const { getCachedFieldsGeojson, invalidateFieldsGeojsonCache } = await vi.importActual<typeof import('../lib/fieldsGeojsonCache')>('../lib/fieldsGeojsonCache');
    invalidateFieldsGeojsonCache();
    const originalRow = { id: 'field-1', field_name: 'North 80' };
    const renamedRow = { ...originalRow, field_name: 'South 40' };
    let mapRow = originalRow;
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_fields_with_geojson') {
        const query = { order: () => query, range: () => Promise.resolve({ data: [mapRow], count: 1, error: null }) };
        return query;
      }
      if (name === 'save_field') {
        mapRow = renamedRow;
        return Promise.resolve({ data: true, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
    await expect(getCachedFieldsGeojson()).resolves.toEqual([originalRow]);
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    fireEvent.change(await screen.findByDisplayValue(originalRow.field_name), { target: { value: renamedRow.field_name } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ field_name: renamedRow.field_name, customer_id: 'customer-1', changed_columns: ['field_name'] });
    await expect(getCachedFieldsGeojson()).resolves.toEqual([renamedRow]);
  });

  it('sends the acres an override save stored', async () => {
    let fieldRow: typeof original & { override_acres?: number } = original;
    mockFrom.mockImplementation((table: string) => chain(table === 'fields' ? fieldRow : null));
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') return Promise.resolve({ data: true, error: null });
      if (name === 'set_field_override_acres') {
        fieldRow = { ...original, total_acres: 55, override_acres: 55 };
        return Promise.resolve({ data: { override_acres: 55, billable_acres: 55 }, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    fireEvent.change(await screen.findByLabelText(/Acres to bill/), { target: { value: '55' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));

    fireEvent.change(screen.getByDisplayValue('Select crop...'), { target: { value: 'corn' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(saveFieldCalls()).toHaveLength(1));
    expect(saveFieldCalls()[0][1].p_field_payload).toMatchObject({ crop_type: 'corn', total_acres: 55 });
    expect(mockRpc.mock.calls.filter(([name]) => name === 'set_field_override_acres')).toHaveLength(1);
  });

  it('leaves with no prompt after a save that synced acres and changed a billing split', async () => {
    const fieldRow = { id: 'field-1', field_name: 'North 80', customer_id: 'customer-1', total_acres: 12 };
    mockFrom.mockImplementation(withSplit([['customer-1', 'Test Farm', 60_000_000], ['customer-2', 'Other Farm', 40_000_000]], fieldRow));
    const router = createMemoryRouter(
      [{ path: '/fields/:id', element: <FieldSetup /> }, { path: '/other', element: <div>Other page</div> }],
      { initialEntries: ['/fields/field-1'] },
    );
    render(<RouterProvider router={router} />);
    for (const input of await screen.findAllByDisplayValue('60.00')) fireEvent.change(input, { target: { value: '70' } });
    for (const input of screen.getAllByDisplayValue('40.00')) fireEvent.change(input, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draw boundary' }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    const splitCall = mockRpc.mock.calls.find(([name]) => name === 'set_field_billing_split');
    expect(splitCall?.[1].p_payers).toEqual([
      { customer_id: 'customer-1', product_share_micro_pct: 70_000_000, application_share_micro_pct: 70_000_000 },
      { customer_id: 'customer-2', product_share_micro_pct: 30_000_000, application_share_micro_pct: 30_000_000 },
    ]);

    await waitFor(() => expect(leaveWarningArmed()).toBe(false)); // the post-save dirty check has settled clean
    await router.navigate('/other');
    expect(router.state.location.pathname).toBe('/other');
    expect(await screen.findByText('Other page')).toBeInTheDocument();
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();
  });

  it('offers no per-acre price or pricing note on a billing split (retired 2026-11-22)', async () => {
    mockFrom.mockImplementation(withSplit([['customer-1', 'Test Farm', 100_000_000]], { id: 'field-1', field_name: 'North 80', customer_id: 'customer-1', total_acres: 12 }));
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    expect((await screen.findAllByDisplayValue('100.00')).length).toBe(2);
    expect(screen.queryByText(/Price Override/)).not.toBeInTheDocument();
    expect(screen.queryByText('Pricing Note')).not.toBeInTheDocument();
  });
});

describe('FieldSetup — deleting every part of a saved multi-part boundary (KI-31)', () => {
  const part = (id: string, west: number) => ({
    id,
    polygon_geojson: { type: 'Polygon', coordinates: [[[west, 39.15], [west + 0.0025, 39.15], [west + 0.0025, 39.1523], [west, 39.1523], [west, 39.15]]] },
    label: null,
    acres: 40,
    sort_order: 0,
  });
  const parts = [part('poly-1', -89.05), part('poly-2', -89.04)];

  beforeEach(() => {
    vi.clearAllMocks();
    mockHasKey.mockReturnValue(false);
    mockFrom.mockImplementation((table: string) => chain(
      table === 'fields' ? { id: 'field-1', field_name: 'North 80', customer_id: 'customer-1', total_acres: 80, measured_acres: 80 } : null,
    ));
    mockRpc.mockImplementation((name: string) => {
      if (name === 'save_field') return Promise.resolve({ data: true, error: null });
      if (name === 'get_field_geojson') {
        const boundary = { type: 'MultiPolygon', coordinates: parts.map((p) => p.polygon_geojson.coordinates) };
        return Promise.resolve({ data: [{ boundary_geojson: JSON.stringify(boundary) }], error: null });
      }
      if (name === 'get_field_polygons') return Promise.resolve({ data: parts, error: null });
      if (name === 'set_field_boundary') return Promise.resolve({ data: { measured_acres: 40, billable_acres: 40 }, error: null });
      return Promise.resolve({ data: [], error: null });
    });
  });

  it('shows the merged part acres after a boundary save, without a reload', async () => {
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText(/Part 2 of 2/)).toBeInTheDocument();
    // The server merged the overlap: the parts now measure 30 ac and 35 ac.
    let saved = false;
    const base = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((name: string, args: unknown) => {
      if (name === 'set_field_boundary') saved = true;
      if (name === 'get_field_polygons' && saved) return Promise.resolve({ data: [{ ...parts[0], acres: 30 }, { ...parts[1], acres: 35 }], error: null });
      return base(name, args);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete part 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete section' }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Field updated'));
    expect(await screen.findByText(/Part 2 of 2 — 35\.00 ac/)).toBeInTheDocument();
  });

  it('warns when the parts cannot be re-read after a boundary save', async () => {
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText(/Part 2 of 2/)).toBeInTheDocument();
    let saved = false;
    const base = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((name: string, args: unknown) => {
      if (name === 'set_field_boundary') saved = true;
      if (name === 'get_field_polygons' && saved) return Promise.resolve({ data: null, error: { message: 'down' } });
      return base(name, args);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete part 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete section' }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('may be out of date')));
  });

  it('never re-saves the old boundary, and says a measured boundary cannot be removed here', async () => {
    const router = createMemoryRouter([{ path: '/fields/:id', element: <FieldSetup /> }], { initialEntries: ['/fields/field-1'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText(/Part 2 of 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete every part' }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'A measured boundary cannot be removed here — draw a replacement boundary and save.'));
    expect(mockRpc.mock.calls.filter(([name]) => name === 'set_field_boundary')).toHaveLength(0);
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
  });
});
