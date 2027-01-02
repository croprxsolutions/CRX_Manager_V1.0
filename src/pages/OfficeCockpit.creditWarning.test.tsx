/**
 * "Post all clean" says who is over their credit limit in its question, and can still post (Mason, 2027-01-02). A limit
 * that cannot be read opens no question.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const H = vi.hoisted(() => ({ post: vi.fn(), toast: vi.fn(), limit: null as number | null | 'fails', version: 'v1', wait: null as Promise<void> | null }));

const INVOICES = [1, 2].map((n) => ({
  id: `inv-${n}`, invoice_number: `FA-${n}`, invoice_date: '2027-01-02', status: 'draft', total_amount_cents: 10000, customer_id: 'cust-1',
  job_id: null, invoice_group_id: null, pricing_pending: false, invoice_post_version: `v1:inv-${n}`, customer: { farm_name: 'Test Farm' },
}));

vi.mock('../lib/db', async (importOriginal) => {
  const answer = (data: unknown) => {
    const q: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve({ data, error: null, count: Array.isArray(data) ? data.length : null }).then(ok, bad),
    };
    for (const m of ['select', 'eq', 'is', 'order', 'limit', 'range', 'in', 'gte', 'lte', 'lt', 'gt', 'not', 'or', 'neq', 'maybeSingle']) q[m] = () => q;
    q.throwOnError = () => q;
    return q;
  };
  return {
    ...await importOriginal<typeof import('../lib/db')>(),
    supabase: {
      from: (table: string) => answer(table === 'invoices_postable' ? INVOICES.map((i) => ({ ...i, invoice_post_version: `${H.version}:${i.id}` })) : []),
      rpc: (name: string, args: unknown) => {
        if (name === 'post_invoice') { H.post(args); return answer(null); }
        return answer(name === 'get_program_progress_summary' ? { completion_pct: 0 } : name.endsWith('_summary') ? { ar_aging_buckets: {} } : []);
      },
    },
    supabaseUntyped: {
      from: () => answer([]),
      rpc: (name: string) => {
        if (name !== 'customer_credit_exposure') return answer([]);
        if (H.wait) return H.wait.then(() => ({ data: { credit_limit_cents: H.limit, exposure_cents: 30000 }, error: null }));
        return H.limit === 'fails' ? Promise.resolve({ data: null, error: { message: 'connection reset' } }) : answer({ credit_limit_cents: H.limit, exposure_cents: 30000 });
      },
    },
  };
});
vi.mock('react-router-dom', async (importOriginal) => ({ ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { role: 'admin', id: 'user-1' }, deniedPages: [] }) }));
vi.mock('../components/dashboard/SalesFollowUps', () => ({ default: () => null }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));

import OfficeCockpit from './OfficeCockpit';
import { POST_LIST_CHANGED_MESSAGE } from '../lib/invoiceBatchPosting';

const pressPost = async () => fireEvent.click(await screen.findByRole('button', { name: 'Post all clean' }));

describe('Office Cockpit post all clean: credit limit', () => {
  beforeEach(() => { vi.clearAllMocks(); Object.assign(H, { limit: null, version: 'v1', wait: null }); });

  it('names a customer over their limit in the question, and posts anyway', async () => {
    H.limit = 20000;
    render(<OfficeCockpit />);
    await pressPost();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Test Farm is $100.00 over their $200.00 credit limit, counting these invoices.')).toBeInTheDocument();
    expect(H.post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post 2 invoice(s) anyway' }));
    await waitFor(() => expect(H.post).toHaveBeenCalledTimes(2));
  });

  it('says nothing when the customer is within their limit', async () => {
    H.limit = 30000;
    render(<OfficeCockpit />);
    await pressPost();
    expect(await screen.findByRole('button', { name: 'Post 2 invoice(s)' })).toBeInTheDocument();
    expect(screen.queryByText(/credit limit, counting/)).not.toBeInTheDocument();
  });

  it.each([['is read', null], ['cannot be read', 'fails']] as const)('says the list changed when it did while the limit was checked, also when the limit %s', async (_w, limit) => {
    H.limit = limit;
    let answered = () => {};
    H.wait = new Promise<void>((done) => { answered = done; });
    render(<OfficeCockpit />);
    await pressPost();
    H.version = 'v2';
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    await act(async () => answered());
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('info', POST_LIST_CHANGED_MESSAGE));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(H.post).not.toHaveBeenCalled();
  });

  it('opens no question when the limit cannot be read', async () => {
    H.limit = 'fails';
    render(<OfficeCockpit />);
    await pressPost();
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'The credit limit could not be checked for Test Farm, so nothing was posted. Try again.'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
