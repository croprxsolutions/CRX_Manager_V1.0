import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// M14 dialog (Mason's #3146 review, MED 1/4/5): a signed amount never reaches the database; a lost reply resends with
// the same retry key; "already recorded" is said aloud and moves focus to the tick.
const { rpcSpy, toastSpy } = vi.hoisted(() => ({ rpcSpy: vi.fn(), toastSpy: vi.fn() }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'admin-1', role: 'admin' } }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/m9Reversals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/m9Reversals')>()),
  loadClosedPeriods: () => Promise.resolve([]),
}));
vi.mock('../../lib/db', async (importOriginal) => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'or', 'in', 'is', 'order', 'limit']) chain[m] = () => chain;
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
  return { ...(await importOriginal<typeof import('../../lib/db')>()), supabase: { rpc: rpcSpy, from: () => chain } };
});

import OpeningBalanceDialog from './OpeningBalanceDialog';

function renderDialog() {
  const onRecorded = vi.fn();
  render(
    <MemoryRouter>
      <OpeningBalanceDialog open onClose={vi.fn()} onRecorded={onRecorded} customerId="c1" farmName="Cedar Bend" existing={[]} existingState="ready" />
    </MemoryRouter>,
  );
  return { onRecorded };
}
const amount = () => screen.getByLabelText(/Amount owed/);
const recordButton = () => screen.getByRole('button', { name: /Record/ });

describe('OpeningBalanceDialog', () => {
  beforeEach(() => { rpcSpy.mockReset(); toastSpy.mockReset(); });

  it('refuses a pasted minus sign or brackets on the field and sends nothing', async () => {
    renderDialog();
    for (const typed of ['-1,250.00', '(1,250.00)']) {
      fireEvent.change(amount(), { target: { value: typed } });
      fireEvent.click(recordButton());
      expect(await screen.findByText(/without a minus sign or brackets/)).toBeInTheDocument();
    }
    fireEvent.change(amount(), { target: { value: '1e5' } });
    expect(await screen.findByText('Enter a plain dollar amount, such as 1,250.00.')).toBeInTheDocument();
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('a lost reply locks the form; Record again resends the same retry key', async () => {
    rpcSpy.mockResolvedValueOnce({ data: null, error: { message: 'connection reset' } })
      .mockResolvedValueOnce({ data: { invoice_number: 'INV-9' }, error: null });
    const { onRecorded } = renderDialog();
    fireEvent.change(amount(), { target: { value: '1,250.00' } });
    fireEvent.click(recordButton());
    expect(await screen.findByText(/may or may not have saved/)).toBeInTheDocument();
    expect(amount()).toBeDisabled();
    fireEvent.click(recordButton());
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(rpcSpy).toHaveBeenCalledTimes(2);
    const [first, second] = rpcSpy.mock.calls.map((c) => c[1]);
    expect(first.p_amount_cents).toBe(125000);
    expect(second.p_idempotency_key).toBe(first.p_idempotency_key);
  });

  it('says "already recorded" in a live region, moves focus to the tick, and a ticked second one gets a new key', async () => {
    rpcSpy.mockResolvedValueOnce({ data: null, error: { message: 'OPENING_BALANCE_DUPLICATE: same balance' } })
      .mockResolvedValueOnce({ data: { invoice_number: 'INV-10' }, error: null });
    renderDialog();
    fireEvent.change(amount(), { target: { value: '800' } });
    fireEvent.click(recordButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Nothing was saved. The same opening balance is already recorded.');
    const tick = screen.getByRole('checkbox');
    await waitFor(() => expect(tick).toHaveFocus());
    expect(recordButton()).toBeDisabled();
    fireEvent.click(tick);
    fireEvent.click(recordButton());
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(2));
    const [first, second] = rpcSpy.mock.calls.map((c) => c[1]);
    expect(second.p_allow_duplicate).toBe(true);
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
  });
});
