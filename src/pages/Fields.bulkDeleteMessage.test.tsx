/**
 * A bulk Delete the database refuses (a field with who-pays history cannot be removed) must tell staff
 * what they can do: mark the field Inactive, or deselect it and delete the rest. Known issue 2026-11-25 item 4.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const field = {
  id: 'f1', field_name: 'North Forty', customer_name: 'Prairie View Farms', total_acres: 40,
  is_active: true, county: null, crop_type: null, legal_description: null, parent_field_id: null,
  boundary_geojson: null, centroid_geojson: null,
};
const fkViolation = { message: 'update or delete on table "fields" violates foreign key constraint', code: '23503' };
const mockDelete = vi.fn();
const mockMapRows = vi.fn();

vi.mock('../lib/db', () => ({
  supabase: {
    rpc: () => {
      const q: Record<string, unknown> = {
        order: () => q,
        range: () => q,
        then: (resolve: (v: unknown) => unknown) => {
          const rows = mockMapRows();
          return resolve({ data: rows, error: null, count: rows.length });
        },
      };
      return q;
    },
    from: () => ({
      select: () => { const q = { order: () => q, range: () => Promise.resolve({ data: [], error: null }) }; return q; },
      delete: () => ({ in: () => ({ select: mockDelete }) }),
    }),
  },
  assertRpcResult: (data: unknown) => data,
  checkMutationResult: (result: { error?: unknown }) => { if (result.error) throw result.error; },
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() }, initSentry: vi.fn() }));
const mockToast = vi.fn();
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
const mockAuth = vi.fn();
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => mockAuth() }));
vi.mock('../components/fields/BulkFieldImport', () => ({ default: () => <div /> }));
vi.mock('../components/fields/FieldsMap', () => ({ default: () => <div /> }));
vi.mock('../components/fields/FieldDetailModal', () => ({ default: () => <div /> }));

import Fields from './Fields';
import { getCachedFieldsGeojson, invalidateFieldsGeojsonCache } from '../lib/fieldsGeojsonCache';

async function confirmBulkDelete() {
  const row = (await screen.findByText('North Forty')).closest('tr')!;
  fireEvent.click(row.querySelector('input[type="checkbox"]')!);
  fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
  const confirm = await screen.findByRole('button', { name: /^Delete 1 field$/ });
  await act(async () => fireEvent.click(confirm));
}

describe('Fields bulk delete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateFieldsGeojsonCache();
    mockAuth.mockReturnValue({ profile: { id: 'user-1', is_active: true }, role: 'admin' });
    mockDelete.mockResolvedValue({ data: null, error: fkViolation });
    mockMapRows.mockReturnValue([field]);
  });

  it.each([['sales_rep', true], ['admin', false]])('hides Delete but keeps export for %s (active: %s)', async (role, isActive) => {
    mockAuth.mockReturnValue({ profile: { id: 'user-1', is_active: isActive }, role });
    render(<MemoryRouter><Fields /></MemoryRouter>);
    const row = (await screen.findByText('North Forty')).closest('tr')!;
    fireEvent.click(row.querySelector('input[type="checkbox"]')!);

    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete$/ })).not.toBeInTheDocument();
  });

  it('tells staff to mark the field Inactive instead', async () => {
    await expect(getCachedFieldsGeojson()).resolves.toEqual([field]);
    render(<MemoryRouter><Fields /></MemoryRouter>);
    await confirmBulkDelete();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/who-pays history.*None of the selected fields were deleted.*Inactive/)));
    mockMapRows.mockClear();
    await expect(getCachedFieldsGeojson()).resolves.toEqual([field]);
    expect(mockMapRows).toHaveBeenCalledOnce();
  });

  it('removes the deleted field from the map picker before the cached list expires', async () => {
    mockDelete.mockImplementation(async () => {
      mockMapRows.mockReturnValue([]);
      return { data: [field], error: null };
    });
    await expect(getCachedFieldsGeojson()).resolves.toEqual([field]);
    render(<MemoryRouter><Fields /></MemoryRouter>);
    await confirmBulkDelete();

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Deleted 1 field(s)'));
    await expect(getCachedFieldsGeojson()).resolves.toEqual([]);
  });
});
