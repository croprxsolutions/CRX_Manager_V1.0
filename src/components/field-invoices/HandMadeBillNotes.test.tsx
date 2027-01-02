import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BillJobConfirmModal, HandMadeBillNote } from './HandMadeBillNotes';
import { LikelyJobsNote } from './LikelyJobsNote';
import { Sentry } from '../../lib/sentry';

const { mockRpc, who } = vi.hoisted(() => ({ mockRpc: vi.fn(), who: { role: 'sales_rep', deniedPages: [] as string[] } }));
vi.mock('../../lib/db', async () => ({
  ...(await vi.importActual<typeof import('../../lib/db')>('../../lib/db')), supabase: { rpc: mockRpc },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: who.role, profile: { id: 'p1', role: who.role }, deniedPages: who.deniedPages }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const bill = (n: number) => ({ invoice_id: `inv-${n}`, invoice_number: `INV-${n}`, invoice_date: '2027-01-02', status: 'draft' });
const HIDDEN = { invoice_id: null, invoice_number: null, invoice_date: null, status: null };
const job = (n: number, billed: boolean) => ({ job_id: `job-${n}`, job_number: `J-${n}`, job_date: '2027-01-02', billed });
const answers = (data: unknown) => mockRpc.mockResolvedValue({ data, error: null });
/** Answers given by hand, in the order the questions were asked. */
function held() {
  const give: ((data: unknown) => void)[] = [];
  mockRpc.mockImplementation(() => new Promise((resolve) => { give.push((data) => resolve({ data, error: null })); }));
  return give;
}
const onConfirm = vi.fn();
const question = (jobId: string, open = true) => (
  <BillJobConfirmModal jobId={jobId} open={open} onClose={vi.fn()} onConfirm={onConfirm} title="Create Invoice" message="Bill it?" confirmLabel="Create" />);
const note = (jobId: string, status = 'completed', loads = 1) => <MemoryRouter><HandMadeBillNote jobId={jobId} status={status} loads={loads} /></MemoryRouter>;
const typed = (props: Partial<Parameters<typeof LikelyJobsNote>[0]> = {}) => (
  <LikelyJobsNote on fieldIds={['f2', 'f1', 'f2']} productIds={['p1', null]} invoiceDate="2027-01-02" {...props} />);

beforeEach(() => { vi.clearAllMocks(); mockRpc.mockReset(); who.role = 'sales_rep'; who.deniedPages = []; });

describe('the question that bills a job', () => {
  it('keeps its own words, names what was found, and still bills', async () => {
    answers([bill(1), HIDDEN]);
    render(question('a'));
    expect(screen.getByText(/Bill it\? Checking whether/)).toBeInTheDocument();
    expect(await screen.findByText(/Bill it\? This work may already be on a hand-made invoice: INV-1 \(draft, Jan 2, 2027\), an invoice you cannot open\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
  it('can be confirmed while the check is still running', () => {
    held(); render(question('a'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
  it('says nothing more when nothing was found', async () => {
    answers([]); render(question('a'));
    expect(await screen.findByText('Bill it?')).toBeInTheDocument();
  });
  it.each([['an error', { data: null, error: new Error('down') }], ['no answer', { data: null, error: null }], ['an answer it cannot read', { data: [{ invoice_id: 'x' }], error: null }]])(
    'says it could not check on %s, and reports it', async (_name, answer) => {
      mockRpc.mockResolvedValue(answer); render(question('a'));
      expect(await screen.findByText(/Bill it\? Could not check whether this work is already billed\./)).toBeInTheDocument();
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });
  it('asks only when open, asks again on each opening, and drops a late answer for another job', async () => {
    const give = held();
    const { rerender } = render(question('a', false));
    expect(mockRpc).not.toHaveBeenCalled();
    rerender(question('a')); rerender(question('b'));
    await act(async () => { give[1]([bill(2)]); });
    await act(async () => { give[0]([bill(1)]); });
    expect(screen.getByText(/INV-2/)).toBeInTheDocument();
    rerender(question('b', false)); rerender(question('b'));
    expect(mockRpc).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/Checking whether/)).toBeInTheDocument();
  });
});

describe('the note on a job', () => {
  it('links the invoices this person can open, and names every one', async () => {
    answers([bill(1), bill(2), HIDDEN, bill(4), bill(5)]); render(note('a'));
    expect(await screen.findByRole('link', { name: /INV-1/ })).toHaveAttribute('href', '/invoices/field-app/inv-1');
    expect(screen.getAllByRole('link')).toHaveLength(4);
    expect(screen.getByRole('status')).toHaveTextContent('an invoice you cannot open, INV-4 (draft, Jan 2, 2027), INV-5 (draft, Jan 2, 2027). Make sure it is billed only once.');
  });
  it('asks again when the page loads the job again, and drops what it said before', async () => {
    const give = held(); const { rerender } = render(note('a'));
    await act(async () => { give[0]([bill(1)]); });
    expect(screen.getByText(/INV-1/)).toBeInTheDocument();
    rerender(note('a', 'completed', 2));
    expect(screen.queryByText(/INV-1/)).toBeNull();
    await act(async () => { give[1]([bill(2)]); });
    expect(screen.getByText(/INV-2/)).toBeInTheDocument();
  });
  it('gives no link to someone whose Field Invoices page is off', async () => {
    who.deniedPages = ['field-invoices']; answers([bill(1)]); render(note('a'));
    expect(await screen.findByText(/INV-1/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('does not ask for the crew or for a job that is not sprayed', () => {
    who.role = 'applicator'; render(note('a')); who.role = 'admin'; render(note('a', 'scheduled')); render(note('a', 'cancelled'));
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('says so when it could not check, and nothing when nothing was found', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: new Error('down') }); const first = render(note('a'));
    expect(await screen.findByRole('status')).toHaveTextContent('Could not check'); first.unmount();
    answers([]); render(note('a'));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a slow check', () => {
  it.each([['a job', () => note('a')], ['an invoice typed by hand', () => typed()]])('is said on %s once it takes two seconds', (_where, page) => {
    vi.useFakeTimers();
    try {
      held(); render(page());
      expect(screen.queryByRole('status')).toBeNull();
      act(() => { vi.advanceTimersByTime(2000); });
      expect(screen.getByRole('status')).toHaveTextContent('Checking whether this work is already billed');
    } finally { vi.useRealTimers(); }
  });
});

describe('the note on an invoice typed by hand', () => {
  it('says so when it could not check, and nothing when nothing was found', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: new Error('down') }); const first = render(typed());
    expect(await screen.findByRole('status')).toHaveTextContent('Could not check'); first.unmount();
    answers([]); render(typed());
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('drops a late answer for a date that was changed', async () => {
    const give = held(); const { rerender } = render(typed()); rerender(typed({ invoiceDate: '2027-01-03' }));
    await act(async () => { give[1]([job(2, false)]); });
    await act(async () => { give[0]([job(1, true)]); });
    expect(screen.getByRole('status')).toHaveTextContent('J-2');
    expect(screen.getByRole('status')).not.toHaveTextContent('J-1');
  });
  it('asks with what is typed and names the jobs', async () => {
    answers([job(1, true), job(2, false)]); render(typed());
    expect(await screen.findByRole('status')).toHaveTextContent('J-1 (Jan 2, 2027, already billed), J-2 (Jan 2, 2027, not billed yet). Make sure');
    expect(mockRpc).toHaveBeenCalledWith('get_jobs_like_hand_made_invoice', { p_field_ids: ['f1', 'f2'], p_product_ids: ['p1'], p_invoice_date: '2027-01-02' });
  });
  it('asks again only when the fields, products or date change', () => {
    held(); const { rerender } = render(typed());
    rerender(typed({ fieldIds: ['f1', 'f2'] })); expect(mockRpc).toHaveBeenCalledTimes(1);
    rerender(typed({ invoiceDate: '2027-01-03' })); rerender(typed({ invoiceDate: '2027-01-03', productIds: ['p2'] })); rerender(typed({ invoiceDate: '2027-01-03', productIds: ['p2'], fieldIds: ['f3'] }));
    expect(mockRpc).toHaveBeenCalledTimes(4);
  });
  it('does not ask with no field, no date, a year half typed, or when it is off', () => {
    render(typed({ invoiceDate: '0202-01-02' }));
    render(typed({ fieldIds: [] })); render(typed({ invoiceDate: '' })); render(typed({ on: false }));
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
