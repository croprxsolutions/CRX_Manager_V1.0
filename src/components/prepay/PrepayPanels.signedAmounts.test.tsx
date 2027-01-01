/**
 * PrepayPanels.signedAmounts.test.tsx: a typed minus sign or malformed amount is refused on the prepay screens,
 * never turned into a positive amount and never skipped while its neighbors save (#4055).
 * Contract: docs/plans/2026-12-21-refuse-signed-amounts-CONTRACT.md.
 */
import { IDBFactory } from 'fake-indexeddb';
import { stubBrowserLocks } from '../../test-utils/browserLocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, toast: vi.fn(), rpc: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return {
    ...actual,
    supabase: {
      from: (table: string) => buildInMemoryQuery(H.tables[table] ?? []),
      rpc: (...args: unknown[]) => {
        const answer = Promise.resolve(H.rpc(...args));
        return Object.assign(answer, { abortSignal: () => answer });
      },
      auth: { getUser: () => Promise.resolve({ data: { user: { id: 'user-1' } } }) },
    },
  };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin', profile: { id: 'user-1', role: 'admin' }, isSignedInAs: () => true }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../../hooks/useIdempotencyKey', () => ({ useIdempotencyKey: () => ({ getKey: () => 'idem-1', resetKey: vi.fn() }) }));
vi.mock('../customers/CustomerSearchPicker', () => ({
  default: ({ onSelect }: { onSelect: (c: { id: string; farm_name: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'c1', farm_name: 'Alpha Farm' })}>Pick Alpha</button>
  ),
}));

import PrepaymentManagerPanel from './PrepaymentManagerPanel';
import PrepayWorkspacePanel from './PrepayWorkspacePanel';

const POSITIVE = 'Enter a positive amount, such as $125.00.';
const calls = (name: string) => H.rpc.mock.calls.filter(([called]) => called === name);
const credit = (extra: Row = {}) => ({
  id: 'k1', customer_id: 'c1', original_amount_cents: 50000, balance_cents: 50000, reference_number: 'CHK-1001', bucket_label: 'Seed',
  notes: null, payment_method: 'manual', source_type: 'manual', source_reference: 'CHK-1001', allocation_set_id: null, created_at: '2026-10-01', ...extra,
});
const invoice = (id: string, number: string) => ({
  id, customer_id: 'c1', invoice_number: number, invoice_type: 'chemical_sale', status: 'posted', deleted_at: null, total_amount_cents: 20000,
  balance_cents: 20000, discount_earned_cents: 0, due_date: '2026-12-01', created_at: '2026-11-01',
});

let locks: ReturnType<typeof stubBrowserLocks>;

beforeEach(() => {
  vi.clearAllMocks();
  // The workspace keeps a batch in the browser before it sends it.
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  locks = stubBrowserLocks();
  H.tables = {
    customers: [{ id: 'c1', farm_name: 'Alpha Farm', is_active: true, prepay_balance_cents: 50000 }],
    invoices: [invoice('i1', 'INV-1'), invoice('i2', 'INV-2')],
    prepay_credits: [credit()],
    app_settings: [{ setting_key: 'prepay_bucket_labels', setting_value: JSON.stringify(['Seed', 'Chemical']) }],
  };
  H.rpc.mockResolvedValue({ data: { success: true, credit_ids: ['k1'], split_count: 1 }, error: null });
});
afterEach(async () => {
  cleanup();
  // A save outlives its page: one still ending would disable Apply, then reload the page of the next test.
  await vi.waitFor(async () => {
    expect(await locks.request('crx:prepay-batch-save', { ifAvailable: true }, async (lock) => lock !== null)).toBe(true);
  });
  vi.unstubAllGlobals();
});

describe('Prepay Workspace: Stage Allocations', () => {
  async function openApply() {
    render(<MemoryRouter initialEntries={['/prepay?tab=workspace&customer=c1']}><PrepayWorkspacePanel /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Apply' });
    // A click on a disabled button is ignored without a word.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    return screen.findByRole('dialog');
  }
  const type = (number: string, value: string) => fireEvent.change(screen.getByLabelText(`Amount for ${number}`), { target: { value } });
  const stage = () => fireEvent.click(screen.getByRole('button', { name: /Stage Allocations/ }));

  it.each(['-25', '−25', '(25)', '5-', '1e2'])('refuses %s beside a valid row, stages nothing, then stages both once corrected', async (bad) => {
    await openApply();
    type('INV-1', '10.00');
    type('INV-2', bad);
    stage();
    expect(H.toast).toHaveBeenCalledWith('error', `INV-2: ${POSITIVE}`);
    expect(screen.queryByRole('button', { name: /Save Allocations/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Amount for INV-2')).toHaveValue(bad);

    type('INV-2', '0.01');
    stage();
    fireEvent.click(await screen.findByRole('button', { name: /Save Allocations/ }));
    await waitFor(() => expect(calls('batch_apply_prepayments')).toHaveLength(1));
    const sent = calls('batch_apply_prepayments')[0][1].p_allocations as Row[];
    expect(sent.map((a) => [a.invoice_id, a.amount_cents])).toEqual([['i1', 1000], ['i2', 1]]);
  });

  it('does not announce $0.00 staged when no amount was entered', async () => {
    await openApply();
    type('INV-1', '0');
    stage();
    expect(H.toast).toHaveBeenCalledWith('error', 'Enter an amount for at least one invoice');
    expect(H.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('Prepay Credits: New Check', () => {
  async function openCheck(total: string, first: string) {
    render(<MemoryRouter><PrepaymentManagerPanel /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /New Check/ }));
    const dialog = await screen.findByRole('dialog', { name: /New Check/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pick Alpha' }));
    fireEvent.change(screen.getByLabelText('Check # *'), { target: { value: '4521' } });
    fireEvent.change(screen.getByLabelText('Total Amount *'), { target: { value: total } });
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Seed' })).toBeInTheDocument());
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'Seed' } });
    fireEvent.change(screen.getByLabelText('Split 1 amount'), { target: { value: first } });
    return dialog;
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: /Save Check/ }));

  it('refuses a negative check total', async () => {
    await openCheck('-300', '300');
    save();
    expect(H.toast).toHaveBeenCalledWith('error', `Check total: ${POSITIVE}`);
    expect(calls('create_prepay_check_splits')).toHaveLength(0);
  });

  it('refuses a negative split instead of dropping its row when the others equal the total', async () => {
    const dialog = await openCheck('300', '300');
    fireEvent.click(within(dialog).getByRole('button', { name: /Add Bucket/ }));
    fireEvent.change(screen.getByLabelText('Split 2 amount'), { target: { value: '-5' } });
    // The totals preview does not show a match while a split is refused.
    expect(within(dialog).getByText('Split Total').nextElementSibling).toHaveClass('text-red-600');
    save();
    expect(H.toast).toHaveBeenCalledWith('error', `Split 2: ${POSITIVE}`);
    expect(calls('create_prepay_check_splits')).toHaveLength(0);
  });

  it('reads grouped dollars exactly in the preview and the save', async () => {
    const dialog = await openCheck('$1,000.50', '1,000.50');
    expect(within(dialog).getByText('Split Total').nextElementSibling).toHaveTextContent('$1,000.50');
    expect(within(dialog).getByText('Split Total').nextElementSibling).toHaveClass('text-crx-green');
    save();
    await waitFor(() => expect(calls('create_prepay_check_splits')).toHaveLength(1));
    expect(calls('create_prepay_check_splits')[0][1]).toMatchObject({
      p_expected_total_cents: 100050, p_splits: [{ label: 'Seed', amount_cents: 100050 }],
    });
  });
});

describe('Prepay Credits: Edit Balance', () => {
  async function saveBalance(value: string) {
    render(<MemoryRouter><PrepaymentManagerPanel /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Alpha Farm/ }));
    fireEvent.click(await screen.findByTitle('Edit credit'));
    fireEvent.change(screen.getByLabelText('Balance ($)'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
  }

  it.each([
    ['', 'Enter the balance. Use 0 for none.'],
    ['-50', 'Enter a balance of 0 or more, such as $125.00.'],
    ['1.999', 'Enter an amount with no more than two decimal places.'],
  ])('refuses %j and never sends a balance', async (value, message) => {
    await saveBalance(value);
    expect(H.toast).toHaveBeenCalledWith('error', message);
    expect(calls('edit_prepay_credit')).toHaveLength(0);
  });

  it('still saves a typed 0', async () => {
    await saveBalance('0');
    await waitFor(() => expect(calls('edit_prepay_credit')).toHaveLength(1));
    expect(calls('edit_prepay_credit')[0][1]).toMatchObject({ p_credit_id: 'k1', p_new_balance_cents: 0 });
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.stringContaining('Updated prepay credit')));
  });
});
