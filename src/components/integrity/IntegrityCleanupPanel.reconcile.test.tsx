import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import IntegrityCleanupPanel from './IntegrityCleanupPanel';

const { rpc, toast, select } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn(), select: vi.fn() }));
const row = (id: string, name: string, quantity: string, inventoryUnit: string | null, unitSize: string | null) => ({
  id,
  product_id: `prod-${id}`,
  location: 'Main Warehouse',
  quantity_available: quantity,
  quantity_prebooked: 0,
  quantity_on_order: 0,
  product: { product_name: name, inventory_unit: inventoryUnit, unit_size: unitSize },
});
let rows = [row('whole', 'Bag', '-10', ' ', ' Unit '), row('bulk', 'Bulk', '-5', 'GL', 'Unit')];

let negativeReadGate: Promise<void> | undefined;

vi.mock('../../lib/db', () => {
  const query = (data: typeof rows) => {
    let result = data;
    let readGate: Promise<void> | undefined;
    const next = () => builder;
    const builder = {
      select: (columns: string) => {
        select(columns);
        return builder;
      },
      gt: next, is: next, not: next, order: next, range: next,
      or: (filter: string) => {
        if (filter.startsWith('quantity_available.lt.0')) readGate = negativeReadGate;
        return builder;
      },
      eq: (column: string) => {
        if (column === 'manufactured_at_delivery') result = [];
        return builder;
      },
      then: (resolve: (result: { data: typeof rows; count: number; error: null }) => unknown) =>
        Promise.resolve(readGate).then(() => resolve({ data: result, count: result.length, error: null })),
    };
    return builder;
  };
  return {
    supabase: { from: (table: string) => query(table === 'inventory' ? rows : []), rpc },
    supabaseUntyped: { from: () => query([]) },
    assertRpcResult: (data: unknown) => data,
    hasRpcCode: (error: { message: string }, code: string) => error.message.startsWith(code),
    RpcErrorCodes: { STOCK_CHANGED: 'STOCK_CHANGED', STOCK_VERSION_REQUIRED: 'STOCK_VERSION_REQUIRED' },
    sanitizeError: (error: { message: string }) => error.message,
  };
});

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'admin' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const quantity = (name: string) => screen.getByRole('spinbutton', { name: `New on-hand quantity for ${name}` });
const reason = (name: string) => screen.getByRole('textbox', { name: `Reconciliation reason for ${name}` });
const reconcile = (name: string) => {
  const line = screen.getByRole('row', { name: new RegExp(name, 'i') });
  fireEvent.click(within(line).getByRole('button', { name: 'Reconcile' }));
};

describe('Integrity Cleanup reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    negativeReadGate = undefined;
    rows = [row('whole', 'Bag', '-10', ' ', ' Unit '), row('bulk', 'Bulk', '-5', 'GL', 'Unit')];
    rpc.mockResolvedValue({ data: { success: true }, error: null });
  });

  it('uses whole increments for each/unit products and allows fractions for bulk stock', async () => {
    render(<IntegrityCleanupPanel />);
    await screen.findByText('Bag');
    expect(quantity('Bag')).toHaveAttribute('step', '1');
    expect(quantity('Bulk')).toHaveAttribute('step', 'any');

    fireEvent.change(quantity('Bag'), { target: { value: '2.5' } });
    fireEvent.change(reason('Bag'), { target: { value: 'Counted' } });
    reconcile('Bag');
    expect(rpc).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('Enter a whole number'));

    fireEvent.change(quantity('Bulk'), { target: { value: '2.5' } });
    fireEvent.change(reason('Bulk'), { target: { value: 'Counted' } });
    reconcile('Bulk');
    expect(rpc).toHaveBeenCalledWith('reconcile_negative_inventory', expect.objectContaining({
      p_inventory_id: 'bulk',
      p_expected_current_quantity: '-5',
      p_new_quantity: 2.5,
    }));
  });

  it('keeps the draft balance through refresh and requires a fresh correction on conflict', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'STOCK_CHANGED: stock moved' } });
    render(<IntegrityCleanupPanel />);
    await screen.findByText('-10');
    fireEvent.change(quantity('Bag'), { target: { value: '1' } });
    fireEvent.change(reason('Bag'), { target: { value: 'First count' } });

    rows = [row('whole', 'Bag', '-6', 'Ea', null)];
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('-6');
    let finishRead!: () => void;
    negativeReadGate = new Promise((resolve) => { finishRead = resolve; });
    reconcile('Bag');

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenLastCalledWith('reconcile_negative_inventory', expect.objectContaining({
      p_expected_current_quantity: '-10',
      p_new_quantity: 1,
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Stock changed since you opened this; review the new balance'));
    expect(screen.getByText('-6')).toBeInTheDocument();
    expect(reason('Bag')).toBeDisabled();
    await act(async () => finishRead());
    await waitFor(() => expect(reason('Bag')).toHaveValue(''));
    expect(quantity('Bag')).toHaveValue(0);

    fireEvent.change(reason('Bag'), { target: { value: 'Recounted at new balance' } });
    reconcile('Bag');
    expect(rpc).toHaveBeenLastCalledWith('reconcile_negative_inventory', expect.objectContaining({
      p_expected_current_quantity: '-6',
      p_new_quantity: 0,
    }));
  });

  it('passes every digit of the negative balance through as text', async () => {
    const balance = '-0.66666666666666666667';
    rows = [row('bulk', 'Bulk', balance, 'Gal', null)];
    render(<IntegrityCleanupPanel />);
    await screen.findByText(balance);
    expect(select).toHaveBeenCalledWith(expect.stringContaining('quantity_available::text'));
    fireEvent.change(reason('Bulk'), { target: { value: 'Counted' } });
    reconcile('Bulk');
    expect(rpc).toHaveBeenCalledWith('reconcile_negative_inventory', expect.objectContaining({
      p_inventory_id: 'bulk',
      p_expected_current_quantity: balance,
      p_new_quantity: 0,
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Bulk reconciled to 0'));
  });

  it('shows a reload message for a stock version refusal', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'STOCK_VERSION_REQUIRED' } });
    render(<IntegrityCleanupPanel />);
    await screen.findByText('Bag');
    fireEvent.change(reason('Bag'), { target: { value: 'Counted' } });
    reconcile('Bag');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This screen is out of date — reload the page'));
  });
});
