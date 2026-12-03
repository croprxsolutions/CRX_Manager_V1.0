import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';

const { from, rpc, toast, logActivity } = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), toast: vi.fn(), logActivity: vi.fn(),
}));

vi.mock('../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/db')>(),
  supabase: { from, rpc },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'office-1', role: 'office' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked' }) }));
vi.mock('../lib/activityLogger', () => ({ logActivity }));
vi.mock('../components/customers/CustomerSummaryBar', () => ({ default: () => null }));
vi.mock('../components/customers/CustomerContacts', () => ({ default: () => null, CustomerInteractionsHistory: () => null }));
vi.mock('../components/customers/CustomerPrepCard', () => ({ default: () => null }));
vi.mock('../components/customers/CustomerDocuments', () => ({ default: () => null }));

import CustomerDetail from './CustomerDetail';

function customerDatabase() {
  const row = {
    id: 'farm-1', farm_name: 'Example Farm', is_active: true, assigned_tier: 1,
    crops: [] as string[], row_version: 4 as number | undefined,
    payment_terms: 'Net 30', finance_charge_rate: 8,
    finance_charge_enabled: true, finance_charge_grace_days: 15,
  };
  const writes: { version: unknown; crops: string[] }[] = [];
  const cropReads = vi.fn();
  let writesAllowed = true;

  from.mockImplementation((table: string) => {
    if (table !== 'customers') return buildInMemoryQuery([]);
    const filters = new Map<string, unknown>();
    let update: { crops: string[] } | undefined;
    const chain = {
      eq: (field: string, value: unknown) => { filters.set(field, value); return chain; },
      update: (payload: { crops: string[] }) => { update = payload; return chain; },
      select: (fields: string) => {
        if (fields === 'crops, row_version') cropReads();
        if (!update) return chain;
        const version = filters.get('row_version');
        writes.push({ version, crops: update.crops });
        const matches = [...filters].every(([field, value]) => row[field as keyof typeof row] === value);
        if (!writesAllowed || !matches) return Promise.resolve({ data: [], error: null });
        row.crops = update.crops;
        row.row_version = (row.row_version ?? 0) + 1;
        return Promise.resolve({ data: [{ ...row }], error: null });
      },
      maybeSingle: async () => ({ data: { ...row }, error: null }),
    };
    return chain;
  });

  return { row, writes, cropReads, setWritesAllowed: (allowed: boolean) => { writesAllowed = allowed; } };
}

function renderDetail() {
  render(
    <MemoryRouter initialEntries={['/customers/farm-1']}>
      <Routes><Route path="/customers/:id" element={<CustomerDetail />} /></Routes>
    </MemoryRouter>,
  );
  return screen.findByDisplayValue('Example Farm');
}

describe('CustomerDetail crop version checks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpc.mockResolvedValue({ data: [], error: null });
  });

  it('reloads a stale crop list, preserves the other crop on retry, and keeps the form baseline', async () => {
    const { row, writes, cropReads } = customerDatabase();
    const name = await renderDetail();
    fireEvent.change(name, { target: { value: 'Unsaved farm name' } });
    row.crops = ['soybeans'];
    row.row_version = 5;

    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('Toggle the crop again')));
    expect(writes).toEqual([{ version: 4, crops: ['corn'] }]);
    expect(row.crops).toEqual(['soybeans']);
    expect(cropReads).toHaveBeenCalledTimes(1);
    expect(logActivity).not.toHaveBeenCalled();
    expect(name).toHaveValue('Unsaved farm name');

    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(row.crops).toEqual(['soybeans', 'corn']));
    expect(writes[1]).toEqual({ version: 5, crops: ['soybeans', 'corn'] });
    expect(logActivity).toHaveBeenCalledTimes(1);

    rpc.mockResolvedValue({ data: null, error: { message: 'CUSTOMER_STALE_WRITE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('save_customer', expect.objectContaining({
      p_customer_payload: expect.objectContaining({ farm_name: 'Unsaved farm name', row_version_expected: 4 }),
    })));
  });

  it('reports a refused write when the refreshed version is still the same', async () => {
    const { row, cropReads, setWritesAllowed } = customerDatabase();
    await renderDetail();
    setWritesAllowed(false);

    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('access to edit')));
    expect(cropReads).toHaveBeenCalledTimes(1);
    expect(row.crops).toEqual([]);
    expect(logActivity).not.toHaveBeenCalled();
  });

  it('shows an access message when the same crop affects zero rows twice while the version advances', async () => {
    const { row, writes } = customerDatabase();
    await renderDetail();
    row.row_version = 5;
    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('Toggle the crop again')));

    toast.mockClear();
    row.row_version = 6;
    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('access to edit')));
    expect(toast).not.toHaveBeenCalledWith('warning', expect.stringContaining('Toggle the crop again'));
    expect(writes.map(({ version }) => version)).toEqual([4, 5]);
  });

  it('advances the form after a crop write starts at its version, even after a crop-only refresh', async () => {
    const { row, setWritesAllowed } = customerDatabase();
    await renderDetail();
    setWritesAllowed(false);
    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('access to edit')));

    setWritesAllowed(true);
    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(row.row_version).toBe(5));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('save_customer', expect.objectContaining({
      p_customer_payload: expect.objectContaining({ row_version_expected: 5 }),
    })));
  });

  it('uses the saved form version for the next crop write and lets Office save billing terms', async () => {
    const { row, writes, setWritesAllowed } = customerDatabase();
    await renderDetail();
    // Mason 2026-12-02: Office staff, admins and reps may change rates and payment terms.
    expect(screen.getByRole('textbox', { name: 'Payment terms' })).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText('Finance charge rate')).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Charge finance charges/, { selector: 'input' })).toBeEnabled();
    expect(screen.queryByText('Admin or sales rep only')).toBeNull();

    setWritesAllowed(false);
    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('access to edit')));

    rpc.mockImplementation(async (name: string) => {
      if (name !== 'save_customer') return { data: [], error: null };
      row.row_version = 5;
      return { data: { customer_id: row.id, row_version: 5 }, error: null };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Customer updated'));
    const payload = rpc.mock.calls.find(([name]) => name === 'save_customer')?.[1].p_customer_payload;
    expect(payload).toHaveProperty('row_version_expected', 4);
    for (const key of ['payment_terms', 'finance_charge_rate', 'finance_charge_enabled', 'finance_charge_grace_days']) {
      expect(payload).toHaveProperty(key);
    }

    setWritesAllowed(true);
    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(row.crops).toEqual(['corn']));
    expect(writes.map(({ version }) => version)).toEqual([4, 5]);
  });

  it('refreshes before writing when the page has no valid version', async () => {
    const { row, writes } = customerDatabase();
    row.row_version = undefined;
    await renderDetail();
    row.row_version = 4;

    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('Toggle the crop again')));
    expect(writes).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Corn' }));
    await waitFor(() => expect(writes).toEqual([{ version: 4, crops: ['corn'] }]));
  });
});
