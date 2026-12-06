/**
 * Fields.refreshContract.test.tsx — the refresh callback handed to the bulk import must say
 * whether the field list on screen is actually current.
 *
 * The import's results screen tells the operator to look a row up in this list before
 * re-importing it, because re-importing a row that already committed creates a duplicate field
 * a sales_rep cannot delete. That advice is only safe if the list was really reloaded.
 *
 * fetchFields handles its own RPC error — it toasts and returns — so a caller CANNOT learn
 * about a failed refresh from a rejection. A test that mocked the callback as rejecting would
 * be describing a contract this page does not have. This test drives the REAL callback and
 * asserts the value it resolves to.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const rpc = vi.fn();
const fromSelect = vi.fn();

vi.mock('../lib/db', () => ({
  supabase: {
    // The rpc read is paged (rpc → order → range): resolve the mocked reply with a count.
    rpc: (...args: unknown[]) => {
      const q: Record<string, unknown> = {
        order: () => q,
        range: () => q,
        throwOnError: async () => {
          const result = await rpc(...args);
          if (result.error) throw result.error;
          return result;
        },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve(rpc(...args)).then((x: { data: unknown }) => resolve({ ...x, count: Array.isArray(x?.data) ? x.data.length : null }), reject),
      };
      return q;
    },
    // The acres read is paged: select → order → range, and the range call answers.
    from: () => ({ select: (...args: unknown[]) => { const q = { order: () => q, range: () => fromSelect(...args) }; return q; } }),
  },
  assertRpcResult: (data: unknown, rpcName: string) => {
    if (data === null || data === undefined) {
      throw new Error(`${rpcName} returned no data — operation may have been denied`);
    }
    return data;
  },
}));

vi.mock('../lib/sentry', () => ({
  Sentry: { captureException: vi.fn() },
  initSentry: vi.fn(),
}));
// One stable toast: a new function per render would change fetchFields and reload on every render.
const mockToast = vi.fn();
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' }, role: 'admin' }) }));

/** Captures the refresh callback the page hands to the import modal. */
let capturedOnSuccess: (() => boolean | void | Promise<boolean | void>) | null = null;

vi.mock('../components/fields/BulkFieldImport', () => ({
  default: (props: { onSuccess: () => boolean | void | Promise<boolean | void> }) => {
    capturedOnSuccess = props.onSuccess;
    return <div data-testid="stub-import" />;
  },
}));

// The page renders a map and several heavy children; none of them are what this test is about.
vi.mock('../components/fields/FieldsMap', () => ({ default: () => <div /> }));
vi.mock('../components/fields/FieldDetailModal', () => ({ default: () => <div /> }));

import Fields from './Fields';

describe('Fields — the refresh contract the bulk import depends on', () => {
  beforeEach(() => {
    rpc.mockReset();
    fromSelect.mockReset();
    mockToast.mockClear();
    capturedOnSuccess = null;
    fromSelect.mockResolvedValue({ data: [], error: null });
  });

  it('resolves TRUE when the list really reloaded', async () => {
    rpc.mockResolvedValue({ data: [], error: null });

    render(<MemoryRouter><Fields /></MemoryRouter>);
    await waitFor(() => expect(capturedOnSuccess).not.toBeNull());

    await expect(capturedOnSuccess!()).resolves.toBe(true);
  });

  it('resolves FALSE when the reload failed, instead of rejecting', async () => {
    // This is the shape that matters. fetchFields catches the Supabase error itself, so it
    // never rejects — a caller waiting for a throw would conclude the refresh succeeded and
    // send the operator to a stale list.
    rpc.mockResolvedValue({ data: null, error: { message: 'permission denied', code: '42501' } });

    render(<MemoryRouter><Fields /></MemoryRouter>);
    await waitFor(() => expect(capturedOnSuccess).not.toBeNull());

    const result = capturedOnSuccess!();
    await expect(result).resolves.toBe(false);
  });

  it('hides bulk actions and the field counts once a reload fails', async () => {
    // Sol, PR #1043: a failed reload shows the load-failed state over the rows, so a bulk
    // Delete left live would act on fields the user can no longer see.
    const field = {
      id: 'f1', field_name: 'North Forty', customer_name: 'Prairie View Farms', total_acres: 40,
      is_active: true, county: null, crop_type: null, legal_description: null, parent_field_id: null,
      boundary_geojson: null, centroid_geojson: null,
    };
    rpc
      .mockResolvedValueOnce({ data: [field], error: null })
      .mockResolvedValue({ data: null, error: { message: 'network failed' } });

    render(<MemoryRouter><Fields /></MemoryRouter>);
    const row = (await screen.findByText('North Forty')).closest('tr')!;
    fireEvent.click(row.querySelector('input[type="checkbox"]')!);
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByText(/billable acres/)).toBeInTheDocument();

    await expect(capturedOnSuccess!()).resolves.toBe(false);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This list could not be loaded'));
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
    // Counts left on screen would read as "0 fields" or a stale total next to the failure.
    expect(screen.queryByText(/billable acres/)).not.toBeInTheDocument();
  });


  it('finds a collapsed sub-field and limits Select All to the search result', async () => {
    rpc.mockResolvedValue({ data: groupedFields(), error: null });

    render(<MemoryRouter><Fields /></MemoryRouter>);
    await screen.findByText('North Forty');
    expect(screen.queryByText('East corner')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: /search fields/i }), { target: { value: 'East corner' } });
    expect(screen.getByText('East corner')).toBeInTheDocument();
    expect(screen.queryByText('North Forty')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));

    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('shows a matching sub-field when a filter hides its parent', async () => {
    rpc.mockResolvedValue({ data: groupedFields(), error: null });

    render(<MemoryRouter><Fields /></MemoryRouter>);
    await screen.findByText('North Forty');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by crop' }), { target: { value: 'corn' } });

    expect(screen.getByText('East corner')).toBeInTheDocument();
    expect(screen.queryByText('North Forty')).not.toBeInTheDocument();
  });

  it('only offers an existing parent as the destination when it is selected with an ungrouped field', async () => {
    const [parent, child] = groupedFields();
    rpc.mockResolvedValue({ data: [parent, child, { ...parent, id: 'other', field_name: 'West Forty', child_count: 0 }], error: null });
    render(<MemoryRouter><Fields /></MemoryRouter>);

    for (const name of ['North Forty', 'West Forty']) {
      const row = (await screen.findByText(name)).closest('tr')!;
      fireEvent.click(within(row).getByRole('checkbox'));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Group Fields' }));

    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('radio', { name: /North Forty/ })).toBeChecked();
    expect(dialog.queryByRole('radio', { name: /West Forty/ })).not.toBeInTheDocument();
  });

  it('explains how to change the selection when two parent fields are selected', async () => {
    const [parent, child] = groupedFields();
    const otherParent = { ...parent, id: 'other', field_name: 'West Forty' };
    const otherChild = { ...child, id: 'other-child', parent_field_id: otherParent.id };
    rpc.mockResolvedValue({ data: [parent, child, otherParent, otherChild], error: null });
    render(<MemoryRouter><Fields /></MemoryRouter>);

    const firstRow = (await screen.findByText('North Forty')).closest('tr')!;
    const secondRow = screen.getByText('West Forty').closest('tr')!;
    fireEvent.click(within(firstRow).getByRole('checkbox'));
    fireEvent.click(within(secondRow).getByRole('checkbox'));

    expect(screen.getByText(/select a top-level field as the parent/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Group Fields' })).not.toBeInTheDocument();

    fireEvent.click(within(secondRow).getByRole('checkbox'));
    expect(screen.queryByText(/select a top-level field as the parent/i)).not.toBeInTheDocument();
  });

  it('refreshes the list after the server refuses to group a field that gained sub-fields', async () => {
    const [parent, child] = groupedFields();
    const other = { ...parent, id: 'other', field_name: 'West Forty', child_count: 0 };
    const newChild = { ...child, id: 'other-child', parent_field_id: other.id };
    rpc
      .mockResolvedValueOnce({ data: [parent, child, other], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FIELD_GROUP_CHILD_HAS_SUBFIELDS' } })
      .mockResolvedValueOnce({ data: [parent, child, { ...other, child_count: 1 }, newChild], error: null });
    render(<MemoryRouter><Fields /></MemoryRouter>);

    for (const name of ['North Forty', 'West Forty']) {
      const row = (await screen.findByText(name)).closest('tr')!;
      fireEvent.click(within(row).getByRole('checkbox'));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Group Fields' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Group Fields' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('already has sub-fields')));
    expect(await screen.findByRole('button', { name: 'Sub-fields of West Forty' })).toBeVisible();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'get_fields_with_geojson', 'link_fields_to_parent', 'get_fields_with_geojson',
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/select a top-level field as the parent/i)).toBeVisible();
  });

  it('locks the parent choice and Cancel while a grouping request is in flight', async () => {
    const [parent] = groupedFields();
    const other = { ...parent, id: 'other', field_name: 'West Forty', child_count: 0 };
    let finish!: (v: { data: null; error: null }) => void;
    rpc
      .mockResolvedValueOnce({ data: [{ ...parent, child_count: 0 }, other], error: null })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue({ data: [], error: null });
    render(<MemoryRouter><Fields /></MemoryRouter>);

    for (const name of ['North Forty', 'West Forty']) {
      const row = (await screen.findByText(name)).closest('tr')!;
      fireEvent.click(within(row).getByRole('checkbox'));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Group Fields' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Group Fields' }));

    await waitFor(() => expect(dialog.getByRole('radio', { name: /West Forty/ })).toBeDisabled());
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    finish({ data: null, error: null });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('Grouped 1')));
  });

  it('uses a fresh request key for a second grouping after the first succeeds', async () => {
    const [parent] = groupedFields();
    const names = ['North Forty', 'West Forty', 'East Forty', 'South Forty'];
    const rows = names.map((field_name, i) => ({ ...parent, id: `f${i}`, field_name, child_count: 0 }));
    rpc.mockImplementation(async (name: string) => ({ data: name === 'get_fields_with_geojson' ? rows : null, error: null }));
    render(<MemoryRouter><Fields /></MemoryRouter>);

    for (const pair of [names.slice(0, 2), names.slice(2)]) {
      for (const name of pair) {
        const row = (await screen.findByText(name)).closest('tr')!;
        fireEvent.click(within(row).getByRole('checkbox'));
      }
      fireEvent.click(screen.getByRole('button', { name: 'Group Fields' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Group Fields' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    const keys = rpc.mock.calls.filter(([name]) => name === 'link_fields_to_parent').map(([, args]) => args.p_idempotency_key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('keeps a legacy nested field reachable by expanding both of its parents', async () => {
    const [parent, child] = groupedFields();
    const grandchild = { ...child, id: 'grandchild', field_name: 'East corner strip', parent_field_id: child.id };
    rpc.mockResolvedValue({ data: [parent, { ...child, child_count: 1 }, grandchild], error: null });
    render(<MemoryRouter><Fields /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Sub-fields of North Forty' }));
    expect(screen.queryByText('East corner strip')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sub-fields of East corner' }));
    expect(screen.getByText('East corner strip')).toBeInTheDocument();
  });
});

function groupedFields() {
  const parent = {
    id: 'parent', field_name: 'North Forty', customer_name: 'Prairie View Farms', total_acres: 40,
    is_active: true, county: null, crop_type: 'soybeans', legal_description: null, parent_field_id: null,
    boundary_geojson: null, centroid_geojson: null, child_count: 1,
  };
  return [
    parent,
    { ...parent, id: 'child', field_name: 'East corner', crop_type: 'corn', parent_field_id: parent.id, child_count: 0 },
  ];
}
