import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import IntegrityCleanupPanel from '../components/integrity/IntegrityCleanupPanel';

const { rpc, toast, stock } = vi.hoisted(() => ({
  rpc: vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: { success: true }, error: null })),
  toast: vi.fn(),
  stock: { moved: 0, hold: null as Promise<void> | null },
}));

vi.mock('../lib/db', () => {
  const products = [
    { product_name: 'Each product', inventory_unit: ' EA ', unit_size: 'Gal' },
    { product_name: 'Unit product', inventory_unit: ' ', unit_size: 'Unit' },
    { product_name: 'Gallon product', inventory_unit: 'Gal', unit_size: 'Unit' },
  ];
  function query() {
    let data: unknown[] = [];
    const builder = {
      select: () => builder,
      eq: () => builder,
      gt: () => builder,
      not: () => builder,
      order: () => builder,
      is: () => builder,
      or: (filter: string) => {
        if (filter.startsWith('quantity_available.lt.0')) {
          data = products.map((product, index) => ({
            id: `inventory-${index}`, product, location: 'Main Warehouse', quantity_available: -10 - index + stock.moved,
            quantity_prebooked: 0, quantity_on_order: 0,
          }));
        }
        return builder;
      },
      range: async () => { await stock.hold; return { data, count: data.length, error: null }; },
      then: (resolve: (result: unknown) => void) => Promise.resolve({ data, error: null }).then(resolve),
    };
    return builder;
  }
  return {
    supabase: { from: query, rpc }, supabaseUntyped: { from: query }, assertRpcResult: vi.fn(),
    sanitizeError: (err: { message?: string }) => err?.message ?? String(err), toSentryError: (err: unknown) => err,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'admin-1', role: 'admin' } }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));

describe('Inventory Cleanup reconciliation (#2957)', () => {
  it('uses the stock unit for the input step and sends the displayed on-hand balance', async () => {
    render(<IntegrityCleanupPanel />);
    const each = within(await screen.findByRole('row', { name: /Each product/ }));
    const unit = within(screen.getByRole('row', { name: /Unit product/ }));
    const gallon = within(screen.getByRole('row', { name: /Gallon product/ }));
    expect(each.getByRole('spinbutton').getAttribute('step')).toBe('1');
    expect(unit.getByRole('spinbutton').getAttribute('step')).toBe('1');
    expect(gallon.getByRole('spinbutton').getAttribute('step')).toBe('any');
    expect(each.getByRole('cell', { name: '-10' })).toBeTruthy();

    fireEvent.change(each.getByRole('textbox'), { target: { value: 'Physical count' } });
    fireEvent.change(each.getByRole('spinbutton'), { target: { value: '2.5' } });
    fireEvent.click(each.getByRole('button', { name: 'Reconcile' }));
    expect(rpc).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('Enter a whole number.'));

    fireEvent.change(each.getByRole('spinbutton'), { target: { value: '0' } });
    fireEvent.click(each.getByRole('button', { name: 'Reconcile' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('reconcile_negative_inventory', {
      p_inventory_id: 'inventory-0', p_expected_quantity: -10, p_new_quantity: 0,
      p_reason: 'Physical count', p_performed_by: 'admin-1', p_idempotency_key: expect.any(String),
    }));
  });

  it('reloads the list after the server refuses a stale balance, so the row shows the new one', async () => {
    rpc.mockClear();
    stock.moved = 0;
    render(<IntegrityCleanupPanel />);
    const each = within(await screen.findByRole('row', { name: /Each product/ }));
    expect(each.getByRole('cell', { name: '-10' })).toBeTruthy();

    stock.moved = 4; // a coworker recorded 4 more units after the screen loaded
    const message = 'Stock changed since you opened this (now -6). Review the new balance and try again.';
    rpc.mockResolvedValueOnce({ data: null, error: { message, code: 'P0001' } });
    fireEvent.change(each.getByRole('textbox'), { target: { value: 'Physical count' } });
    fireEvent.change(each.getByRole('spinbutton'), { target: { value: '0' } });
    fireEvent.click(each.getByRole('button', { name: 'Reconcile' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', message));
    const reloaded = within(await screen.findByRole('row', { name: /Each product/ }));
    await waitFor(() => expect(reloaded.getByRole('cell', { name: '-6' })).toBeTruthy());
  });

  it('sends nothing while the list is being rechecked, then works again (#2717)', async () => {
    rpc.mockClear();
    toast.mockClear();
    stock.moved = 0;
    render(<IntegrityCleanupPanel />);
    const each = within(await screen.findByRole('row', { name: /Each product/ }));
    fireEvent.change(each.getByRole('textbox'), { target: { value: 'Physical count' } });
    fireEvent.change(each.getByRole('spinbutton'), { target: { value: '0' } });

    let release!: () => void;
    stock.hold = new Promise((resolve) => { release = resolve; });
    stock.moved = 4;
    const button = each.getByRole('button', { name: 'Reconcile' });
    button.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(rpc).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('info', 'The list is being rechecked. Reconcile again when it finishes.');

    release();
    stock.hold = null;
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(button);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('reconcile_negative_inventory',
      expect.objectContaining({ p_expected_quantity: -6, p_reason: 'Physical count' })));
  });
});
