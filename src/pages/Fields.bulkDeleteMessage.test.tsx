/**
 * A bulk Delete the database refuses (a field with who-pays history cannot be removed) must tell staff
 * what they can do: mark the field Inactive, or deselect it and delete the rest. Known issue 2026-11-25 item 4.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const field = {
  id: 'f1', field_name: 'North Forty', customer_name: 'Prairie View Farms', total_acres: 40,
  is_active: true, county: null, crop_type: null, legal_description: null, parent_field_id: null,
  boundary_geojson: null, centroid_geojson: null,
};
const fkViolation = { message: 'update or delete on table "fields" violates foreign key constraint', code: '23503' };

vi.mock('../lib/db', () => ({
  supabase: {
    rpc: () => {
      const q: Record<string, unknown> = {
        order: () => q,
        range: () => q,
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [field], error: null, count: 1 }),
      };
      return q;
    },
    from: () => ({
      select: () => { const q = { order: () => q, range: () => Promise.resolve({ data: [], error: null }) }; return q; },
      delete: () => ({ in: () => ({ select: () => Promise.resolve({ data: null, error: fkViolation }) }) }),
    }),
  },
  assertRpcResult: (data: unknown) => data,
  checkMutationResult: (result: { error?: unknown }) => { if (result.error) throw result.error; },
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() }, initSentry: vi.fn() }));
const mockToast = vi.fn();
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' }, role: 'admin' }) }));
vi.mock('../components/fields/BulkFieldImport', () => ({ default: () => <div /> }));
vi.mock('../components/fields/FieldsMap', () => ({ default: () => <div /> }));
vi.mock('../components/fields/FieldDetailModal', () => ({ default: () => <div /> }));

import Fields from './Fields';

describe('Fields bulk delete refused by the database', () => {
  it('tells staff to mark the field Inactive instead', async () => {
    render(<MemoryRouter><Fields /></MemoryRouter>);
    const row = (await screen.findByText('North Forty')).closest('tr')!;
    fireEvent.click(row.querySelector('input[type="checkbox"]')!);
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    const confirm = await screen.findByRole('button', { name: /^Delete 1 field$/ });
    fireEvent.click(confirm);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/who-pays history.*None of the selected fields were deleted.*Inactive/)));
  });
});
