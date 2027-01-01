/** Where each prepay credit came from, and that its label is only a note (S27). */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';
import { stubBrowserLocks } from '../../test-utils/browserLocks';

type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, toast: vi.fn(), rpc: vi.fn() }));
vi.mock('../../lib/db', async () => ({
  ...await vi.importActual<typeof import('../../lib/db')>('../../lib/db'),
  supabase: { from: (table: string) => buildInMemoryQuery(H.tables[table] ?? []), rpc: H.rpc },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin', profile: { id: 'user-1', role: 'admin' }, isSignedInAs: () => true }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/activityLogger', () => ({ logActivity: vi.fn(async () => true) }));
import PrepayWorkspacePanel from './PrepayWorkspacePanel';

const credit = (id: string, customer: string, cents: number, over: Row = {}): Row => ({
  id, customer_id: customer, reference_number: 'CHK-1', bucket_label: null, original_amount_cents: cents, balance_cents: cents,
  created_at: '2026-12-01', source_type: 'check', source_reference: 'CHK-1', allocation_set_id: null, payment: null, ...over,
});
const invoice = (id: string, customer: string, number: string, cents: number): Row => ({
  id, customer_id: customer, invoice_number: number, invoice_type: 'chemical_sale', status: 'posted', deleted_at: null, total_amount_cents: cents,
  balance_cents: cents, discount_earned_cents: 0, due_date: '2027-02-01', created_at: '2026-12-01',
});
const open = (customer = 'c1') => render(<MemoryRouter initialEntries={[`/prepay?customer=${customer}`]}><PrepayWorkspacePanel /></MemoryRouter>);
const bucket = (label: string) => screen.getByText(label, { selector: 'span, div' }).closest('.bg-gray-50') as HTMLElement;
async function stage(label: string, number: string, amount: string) {
  await screen.findByText(label);
  fireEvent.click(within(bucket(label)).getByRole('button', { name: 'Apply' }));
  fireEvent.change(await screen.findByLabelText(`Amount for ${number}`), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: /Stage Allocations/ }));
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  stubBrowserLocks();
  H.toast.mockReset();
  H.rpc.mockReset().mockResolvedValue({ data: [], error: null });
  H.tables = {
    customers: [{ id: 'c1', farm_name: 'Farm A', is_active: true, prepay_balance_cents: 5000 }, { id: 'c2', farm_name: 'Farm B', is_active: true, prepay_balance_cents: 1620 }],
    invoices: [invoice('i1', 'c1', 'INV-1', 9000), invoice('i2', 'c2', 'INV-2', 4708)],
    prepay_credits: [
      credit('k1', 'c1', 3500, { bucket_label: 'Chemical' }), credit('k2', 'c1', 1500, { bucket_label: 'Parts/Service' }),
      credit('k3', 'c2', 1620, { reference_number: null, source_type: 'overpayment', source_reference: 'From payment 4417', allocation_set_id: 's1',
        payment: { customer_id: 'c2', payment_method: 'check', check_number: '4417', reference_number: null, payment_date: '2027-01-01' } }),
    ],
    prepay_applications: [],
  };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Apply to Invoices', () => {
  it('names the check the leftover money came from, on the card and in the Apply window', async () => {
    open('c2');
    expect(await screen.findByText('Left over from check #4417, received 1/1/2027')).toBeInTheDocument();
    expect(screen.queryByText(/No Check #/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(within(await screen.findByRole('dialog')).getByText('Left over from check #4417, received 1/1/2027')).toBeInTheDocument();
    expect(screen.queryByText(/is only a note/)).not.toBeInTheDocument();
  });

  it('says the label is only a note before anything is staged, and still lets it pay any invoice', async () => {
    open();
    expect(await screen.findByText(/are notes about what the money is for/)).toBeInTheDocument();
    fireEvent.click(within(bucket('Parts/Service')).getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(/“Parts\/Service” is only a note about what this money is for/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Amount for INV-1'), { target: { value: '15.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Stage Allocations/ }));
    expect(await screen.findByText('(-$15.00 staged)')).toBeInTheDocument();
  });

  it('a $35 chemical allocation leaves the $15 label alone, and Reset puts it back with nothing saved', async () => {
    open();
    await stage('Chemical', 'INV-1', '35.00');
    await waitFor(() => expect(bucket('Chemical')).toHaveTextContent('$0.00(-$35.00 staged)'));
    expect(bucket('Parts/Service')).toHaveTextContent('$15.00Original: $15.00');
    expect(screen.getByText('$15.00 remaining')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(bucket('Chemical')).toHaveTextContent('$35.00Original: $35.00'));
    expect(H.rpc.mock.calls.filter(([name]) => name === 'batch_apply_prepayments')).toEqual([]);
  });

  it("shows each payer only their own credits", async () => {
    open('c2');
    expect(await screen.findByText('$16.20 remaining')).toBeInTheDocument();
    expect(screen.queryByText('Parts/Service')).not.toBeInTheDocument();
    expect(screen.queryByText('INV-1')).not.toBeInTheDocument();
  });
});
