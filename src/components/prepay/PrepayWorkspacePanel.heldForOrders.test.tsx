/**
 * PrepayWorkspacePanel.heldForOrders.test.tsx — T1.3 (outside review 12): prepay held for an order cannot be staged
 * against another invoice, so one over-reach never has the whole batch refused at save. Fake data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery, pagedRpcReply } from '../../test-utils/inMemoryQuery';

type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, toast: vi.fn(), rpc: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { from: (table: string) => buildInMemoryQuery(H.tables[table] ?? []), rpc: H.rpc } };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'office', profile: { id: 'user-1', role: 'office' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../hooks/useIdempotencyKey', () => ({ useIdempotencyKey: () => ({ getKey: () => 'idem', resetKey: vi.fn() }) }));

import PrepayWorkspacePanel from './PrepayWorkspacePanel';

const heldRows = [{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 80000, credits: [{ credit_id: 'k1', held_cents: 80000 }] }];
// The held read is paged, like the lists beside it.
const answerHeld = (held: unknown) => H.rpc.mockImplementation((name: string) => (
  name === 'get_order_deposits_held' ? pagedRpcReply(held) : Promise.resolve({ data: [], error: null })));

beforeEach(() => {
  vi.clearAllMocks();
  H.tables = {
    customers: [{ id: 'c1', farm_name: 'ZZ Test Farms (fake)', is_active: true, prepay_balance_cents: 100000 }],
    prepay_credits: [{ id: 'k1', customer_id: 'c1', reference_number: '5521', bucket_label: 'Spring', original_amount_cents: 100000, balance_cents: 100000, created_at: '2026-03-02T15:00:00Z' }],
    invoices: [{ id: 'i1', customer_id: 'c1', invoice_number: 'INV-3051', invoice_type: 'chemical_sale', status: 'posted', total_amount_cents: 60000, balance_cents: 60000, discount_earned_cents: 0, due_date: '2027-01-15', deleted_at: null, created_at: '2026-12-20T15:00:00Z' }],
  };
});
afterEach(cleanup);

const open = async () => {
  render(<MemoryRouter initialEntries={['/prepay?tab=workspace&customer=c1']}><PrepayWorkspacePanel /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
  return screen.getByLabelText('Amount for INV-3051') as HTMLInputElement;
};
const stage = () => fireEvent.click(screen.getByRole('button', { name: 'Stage Allocations' }));

describe('Prepay Workspace: prepay held for orders', () => {
  it('shows what is held and for which order, and will not stage more than what is free', async () => {
    answerHeld({ data: heldRows, error: null });
    const amount = await open();
    expect(H.rpc).toHaveBeenCalledWith('get_order_deposits_held', { p_customer_id: 'c1' }, { count: 'exact' });
    // (b) Said once above the buckets.
    expect(screen.getByText(/of this prepay is held for orders/)).toHaveTextContent(
      '$800.00 of this prepay is held for orders (ORD-2231). The part of a bucket that is held cannot be applied until it is released on the order.');
    // (a) The bucket shows what is in it, not what is available.
    expect(screen.getByText('In this bucket')).toBeInTheDocument();
    expect(screen.queryByText('Available in this bucket')).not.toBeInTheDocument();
    expect(screen.getByText(/Free to apply here:/)).toHaveTextContent('Free to apply here: $200.00');

    fireEvent.change(amount, { target: { value: '300' } });
    stage();
    expect(H.toast).toHaveBeenCalledWith('error', 'Only $200.00 of this bucket is free to apply. $800.00 of it is held for orders (ORD-2231). Release it on the order first, or use another bucket.');
    expect(H.toast).not.toHaveBeenCalledWith('success', expect.anything());

    fireEvent.change(amount, { target: { value: '200' } });
    stage();
    expect(H.toast).toHaveBeenCalledWith('success', 'Staged $200.00 in allocations');
  });

  it('(d) a save refused because a bucket is held keeps the staged rows and says why once', async () => {
    H.rpc.mockImplementation((name: string) => {
      if (name === 'get_order_deposits_held') return pagedRpcReply({ data: heldRows, error: null });
      if (name === 'batch_apply_prepayments') {
        return Promise.resolve({ data: null, error: { code: '23514', message: 'ORDER_DEPOSIT_HELD: this prepay is held for order ORD-2231 ($800.00 held); $0.00 would be left on the credit. Release it on the order first, or pick another credit.' } });
      }
      return Promise.resolve({ data: [], error: null });
    });
    const amount = await open();
    fireEvent.change(amount, { target: { value: '200' } });
    stage();
    fireEvent.click(screen.getByRole('button', { name: /Save Allocations/ }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.stringMatching(/^Nothing was saved\. This prepay is held for order ORD-2231/)));
    expect(H.toast.mock.calls.filter(([t]) => t === 'error')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Save Allocations/ })).toBeInTheDocument();
    expect(screen.getAllByText('$200.00').length).toBeGreaterThan(0);
  });

  it('a save refused because a bucket is held reads the figures again: what another person held meanwhile shows', async () => {
    let held = heldRows;
    H.rpc.mockImplementation((name: string) => {
      if (name === 'get_order_deposits_held') return pagedRpcReply({ data: held, error: null });
      if (name === 'batch_apply_prepayments') {
        held = [{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 100000, credits: [{ credit_id: 'k1', held_cents: 100000 }] }];
        return Promise.resolve({ data: null, error: { code: '23514', message: 'ORDER_DEPOSIT_HELD: this prepay is held for order ORD-2231 ($1,000.00 held); $800.00 would be left on the credit. Release it on the order first, or pick another credit.' } });
      }
      return Promise.resolve({ data: [], error: null });
    });
    const amount = await open();
    fireEvent.change(amount, { target: { value: '200' } });
    stage();
    fireEvent.click(screen.getByRole('button', { name: /Save Allocations/ }));
    // No other customer can be picked while it saves: the figures read again are this customer's.
    expect(screen.getAllByRole('combobox')[0]).toBeDisabled();
    // Nor is another bucket opened: its window would keep the figures from before the refusal.
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await waitFor(() => expect(screen.getByText(/of this prepay is held for orders/)).toHaveTextContent('$1,000.00 of this prepay is held for orders'));
    expect(screen.getByRole('button', { name: /Save Allocations/ })).toBeInTheDocument();
  });

  it('Full fills no more than what is free', async () => {
    answerHeld({ data: heldRows, error: null });
    const amount = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Full' }));
    expect(amount.value).toBe('200.00');
  });

  it('one bucket held and another free: Full and staging go by the bucket that is open, not by the customer\'s total', async () => {
    H.tables.prepay_credits = [
      ...H.tables.prepay_credits,
      { id: 'k2', customer_id: 'c1', reference_number: '5600', bucket_label: 'Fall', original_amount_cents: 30000, balance_cents: 30000, created_at: '2026-09-02T15:00:00Z' },
    ];
    answerHeld({ data: [{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 100000, credits: [{ credit_id: 'k1', held_cents: 100000 }] }], error: null });
    render(<MemoryRouter initialEntries={['/prepay?tab=workspace&customer=c1']}><PrepayWorkspacePanel /></MemoryRouter>);
    const openBucket = async (check: string) => {
      const row = (await screen.findByText(new RegExp(`#${check}`))).closest('div:has(button)') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Apply' }));
      return screen.getByLabelText('Amount for INV-3051') as HTMLInputElement;
    };
    const held = await openBucket('5521');
    fireEvent.click(screen.getByRole('button', { name: 'Full' }));
    expect(held.value).toBe('0.00');
    fireEvent.change(held, { target: { value: '100' } });
    stage();
    expect(H.toast).toHaveBeenCalledWith('error', 'Only $0.00 of this bucket is free to apply. $1,000.00 of it is held for orders (ORD-2231). Release it on the order first, or use another bucket.');
    expect(H.toast).not.toHaveBeenCalledWith('success', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const free = await openBucket('5600');
    fireEvent.click(screen.getByRole('button', { name: 'Full' }));
    expect(free.value).toBe('300.00');
    stage();
    expect(H.toast).toHaveBeenCalledWith('success', 'Staged $300.00 in allocations');
  });

  it('with nothing held it stages as before', async () => {
    answerHeld({ data: [], error: null });
    const amount = await open();
    expect(screen.queryByText(/held for orders/i)).not.toBeInTheDocument();
    expect(screen.getByText('Available in this bucket')).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: '600' } });
    stage();
    expect(H.toast).toHaveBeenCalledWith('success', 'Staged $600.00 in allocations');
  });

  it('when it could not check what is held: says so, and nothing can be staged until Retry reads it', async () => {
    answerHeld({ data: null, error: { message: 'connection reset' } });
    render(<MemoryRouter initialEntries={['/prepay?tab=workspace&customer=c1']}><PrepayWorkspacePanel /></MemoryRouter>);
    expect(await screen.findByText('Could not check what is held for orders.')).toBeInTheDocument();
    expect(screen.queryByText(/Free to apply here/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.queryByRole('button', { name: 'Stage Allocations' })).not.toBeInTheDocument();

    answerHeld({ data: heldRows, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Free to apply here:/)).toHaveTextContent('Free to apply here: $200.00');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
  });

  it('a held list cut short by the row cap is a failed check, not a smaller total', async () => {
    // 1,500 orders hold money, and the server never gives more than the first 1,000: the total cannot be trusted.
    const many = Array.from({ length: 1500 }, (_, i) => ({ order_id: `o${i}`, order_number: `ORD-${i}`, held_cents: 10, credits: [{ credit_id: 'k1', held_cents: 10 }] }));
    H.rpc.mockImplementation((name: string) => (name === 'get_order_deposits_held'
      ? { order: () => ({ range: (from: number) => Promise.resolve({ data: from === 0 ? many.slice(0, 1000) : [], error: null, count: 1500 }) }) }
      : Promise.resolve({ data: [], error: null })));
    render(<MemoryRouter initialEntries={['/prepay?tab=workspace&customer=c1']}><PrepayWorkspacePanel /></MemoryRouter>);
    expect(await screen.findByText('Could not check what is held for orders.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});
