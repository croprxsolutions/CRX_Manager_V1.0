import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';

const H = vi.hoisted(() => ({ memos: [] as Array<Record<string, unknown>>, fail: false, reads: 0 }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/db', () => ({ supabase: { from: () => {
  H.reads += 1;
  const query = buildInMemoryQuery(H.memos);
  if (H.fail) query.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'connection reset' }, count: null }).then(resolve);
  return query;
} } }));
import CustomerNetBalance from './CustomerNetBalance';

const memo = (id: string, customer: string, cents: number, over: Record<string, unknown> = {}) =>
  ({ id, customer_id: customer, invoice_type: 'credit_memo', status: 'posted', balance_cents: -cents, deleted_at: null, salesman_id: null, created_by: null, ...over });
const show = (over: Partial<Parameters<typeof CustomerNetBalance>[0]> = {}) =>
  render(<CustomerNetBalance customerId="c1" aging={null} prepayCents={0} seesWholeAccount {...over} />);

describe('the net balance of a customer with no open invoice', () => {
  beforeEach(() => { H.memos = []; H.fail = false; H.reads = 0; });

  it("shows their credits and prepay in their favor, and only their own", async () => {
    H.memos = [memo('a', 'c1', 1978), memo('b', 'c2', 9999), memo('c', 'c1', 500, { status: 'voided' })];
    show({ prepayCents: 5000 });
    expect(await screen.findByText(/^Net account balance:/)).toHaveTextContent("$69.78 in the customer's favor ($0.00 open invoices, less $19.78 open credit memos and $50.00 unapplied prepay)");
  });
  it('says a failed read and reads again on request', async () => {
    H.fail = true;
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('The open credit memos could not be loaded');
    H.fail = false;
    H.memos = [memo('a', 'c1', 1978)];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/^Net account balance:/)).toHaveTextContent("$19.78 in the customer's favor");
  });
  it('never counts unread prepay as $0', async () => {
    show({ prepayCents: null });
    expect(await screen.findByRole('alert')).toHaveTextContent('The prepay credits could not be loaded');
  });
  it('shows nothing when there is nothing on file', async () => {
    const { container } = show();
    await waitFor(() => expect(H.reads).toBe(1));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
  it('reads nothing for a sales rep, who sees only some of the memos', () => {
    const { container } = show({ seesWholeAccount: false });
    expect(container).toBeEmptyDOMElement();
    expect(H.reads).toBe(0);
  });
});
