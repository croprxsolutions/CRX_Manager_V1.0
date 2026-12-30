/**
 * OrderPaymentPanel.test.tsx — T1.3 (F13): "Payments on this order" on the order page. Fake data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState, type ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { OrderDepositEntry, OrderDepositSummary } from '../../types';
import type { OrderPayments } from '../../hooks/useOrderDepositSummary';
import type { PendingSave } from '../../hooks/usePendingOrderSave';

// `visit`: bumped when the page moves to another order, which voids every ticket taken before (useOrderDepositSummary's rule).
const H = vi.hoisted(() => ({ role: 'office' as string, toast: vi.fn(), rpc: vi.fn(), visit: 0 }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { rpc: H.rpc } };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: H.role, profile: { id: 'user-1', role: H.role } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));

import OrderPaymentPanel from './OrderPaymentPanel';

// The page's slot for a save with no answer (useOrderDepositSummary's): it outlives the panel, and a visit change drops it.
const slotHolder: { held: { visit: number; save: PendingSave } | null } = { held: null };
function Panel(props: ComponentProps<typeof OrderPaymentPanel>) {
  const [, redraw] = useState(0);
  const { held } = slotHolder;
  const slot = {
    pending: held && held.visit === H.visit ? held.save : null,
    hold: (save: PendingSave) => { slotHolder.held = { visit: H.visit, save }; redraw((n) => n + 1); },
    clear: () => { slotHolder.held = null; redraw((n) => n + 1); },
  };
  return <OrderPaymentPanel {...props} pay={{ ...props.pay, slot }} />;
}

const entry = (over: Partial<OrderDepositEntry>): OrderDepositEntry => ({
  date: '2026-12-24', kind: 'hold', reason: 'check_taken', amount_cents: 470159, reference: '1001', note: null,
  prepay_credit_id: 'credit-1001', source_kind: null, payment_method: null, credit_amount_cents: null, still_held_cents: null, ...over,
});
const partHeld: OrderDepositSummary = {
  order_id: 'o1', order_number: 'ORD-2231', order_total_cents: 470159, order_state: 'open', order_open: true,
  // Part of the check was released by staff and applied to its invoice on the Prepay screen; the rest is still held.
  held_cents: 188064, paid_other_cents: 282095,
  balance_cents: 0, free_prepay_cents: 125000,
  entries: [
    entry({ source_kind: 'check', payment_method: 'check', credit_amount_cents: 470159, still_held_cents: 188064 }),
    entry({ date: '2027-01-06', kind: 'release', reason: 'staff_released', amount_cents: 282095, note: 'applied to INV-3051 on the Prepay screen' }),
  ],
};
const nothingYet: OrderDepositSummary = { ...partHeld, held_cents: 0, paid_other_cents: 0, balance_cents: 470159, entries: [] };

type Over = {
  load?: OrderPayments['load']; stale?: boolean; fresh?: boolean; reload?: () => void; onDialog?: (d: 'take' | 'prepay' | null) => void;
  setSummary?: (s: OrderDepositSummary) => void; onChanged?: () => void; dialog?: 'take' | 'prepay' | null;
  invoices?: Array<{ id: string; balance_cents: number | null; customer_id?: string; status?: string }>; orderId?: string;
};
function panel(summary: OrderDepositSummary | null, over: Over = {}) {
  const pay: Omit<OrderPayments, 'slot'> = {
    load: over.load ?? 'ready', summary, stale: over.stale ?? false, reload: over.reload ?? vi.fn(), setSummary: over.setSummary ?? vi.fn(),
    fresh: over.fresh ?? (!!summary && !over.stale && (over.load ?? 'ready') === 'ready'),
    ticket: () => { const mine = H.visit; return () => mine === H.visit; },
  };
  return (
    <MemoryRouter>
      <Panel
        order={{ id: over.orderId ?? 'o1', order_number: 'ORD-2231', customer_id: 'cust-1' }}
        customerName="ZZ Test Farms (fake)"
        customerId="cust-1"
        pay={pay as OrderPayments}
        invoices={over.invoices}
        dialog={over.dialog ?? null}
        onDialog={over.onDialog ?? vi.fn()}
        onChanged={over.onChanged ?? vi.fn()}
      />
    </MemoryRouter>
  );
}
function renderPanel(summary: OrderDepositSummary | null, over: Over = {}) {
  const view = render(panel(summary, over));
  return { ...view, again: (nextSummary: OrderDepositSummary | null, nextOver: Over = {}) => view.rerender(panel(nextSummary, { ...over, ...nextOver })) };
}
const ended = (order_state: OrderDepositSummary['order_state'], s: OrderDepositSummary): OrderDepositSummary => ({ ...s, order_state, order_open: false });

const stubWidth = (...matching: string[]) => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: matching.includes(query), addEventListener: vi.fn(), removeEventListener: vi.fn(),
}));
const stubPhone = () => stubWidth('(max-width: 767px)', '(max-width: 1023px)', '(max-width: 1279px)');

beforeEach(() => { vi.clearAllMocks(); H.rpc.mockReset(); H.role = 'office'; H.visit = 0; slotHolder.held = null; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// The database works it out (balance_cents): still owed or not yet invoiced, less held, capped at total less held and paid.
const STILL_CAPTION = "What this customer still owes or will be billed for on this order, up to the order total, less what is held.";

describe('OrderPaymentPanel', () => {
  it('shows what is held, what its invoices were paid, Still to collect, how held money reaches an invoice, and each line', () => {
    renderPanel(partHeld);
    const panel = screen.getByRole('region', { name: 'Payments on this order' });
    expect(within(panel).getByText('Held for this order').nextSibling).toHaveTextContent('$1,880.64');
    expect(within(panel).getByText('Paid on its invoices').nextSibling).toHaveTextContent('$2,820.95');
    expect(within(panel).getByText('Still to collect').nextSibling).toHaveTextContent('$0.00');
    // Nothing applies held money by itself: the panel says the route by hand, and never "applied to invoices".
    expect(within(panel).getByText('To apply held money to an invoice, release it to customer prepay, then apply prepay to the invoice.')).toBeInTheDocument();
    expect(within(panel).queryByText(/applied to invoices/)).not.toBeInTheDocument();
    expect(within(panel).queryByText('Received')).not.toBeInTheDocument();
    expect(within(panel).queryByText('Paid')).not.toBeInTheDocument();
    expect(within(panel).queryByText('Balance')).not.toBeInTheDocument();

    const [, newest, oldest] = within(panel).getAllByRole('row');
    expect(within(newest).getByRole('rowheader')).toHaveTextContent('Released to customer prepay');
    expect(within(newest).queryByRole('link')).not.toBeInTheDocument();
    expect(within(newest).getAllByRole('cell').slice(0, 4).map((c) => c.textContent))
      .toEqual(['Jan 6, 2027', 'By staff · applied to INV-3051 on the Prepay screen', '\u2212$2,820.95', '$1,880.64']);
    expect(within(oldest).getByRole('rowheader')).toHaveTextContent('Check taken');
    expect(within(oldest).getAllByRole('cell').slice(0, 4).map((c) => c.textContent)).toEqual(['Dec 24, 2026', 'Check 1001 · $1,880.64 still held', '+$4,701.59', '$4,701.59']);
    // Office releases, so the table has the Actions column.
    expect(within(panel).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Date', 'What happened', 'Reference', 'Amount', 'Held after', 'Actions']);
  });

  it('admin and office get Take payment and Use customer prepay', () => {
    const onDialog = vi.fn();
    for (const role of ['admin', 'office']) {
      H.role = role;
      renderPanel(nothingYet, { onDialog });
      fireEvent.click(screen.getByRole('button', { name: 'Take payment' }));
      fireEvent.click(screen.getByRole('button', { name: 'Use customer prepay' }));
      expect(screen.getByText(/Customer prepay available:/)).toHaveTextContent('Customer prepay available: $1,250.00');
      expect(screen.getByText('No payments on this order yet.')).toBeInTheDocument();
      cleanup();
    }
    expect(onDialog.mock.calls.map(([d]) => d)).toEqual(['take', 'prepay', 'take', 'prepay']);
  });

  it('a sales rep sees the payments, read only: no Take payment, no Use customer prepay', () => {
    H.role = 'sales_rep';
    renderPanel(partHeld);
    expect(screen.getByText('Check taken')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take payment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use customer prepay' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
    expect(screen.getByText('The office takes payments. You can see them here.')).toBeInTheDocument();
  });

  it('a sales rep who is not on the customer is told they cannot see the payments', () => {
    H.role = 'sales_rep';
    renderPanel(null, { load: 'denied' });
    expect(screen.getByText("You can't see the payments on this order. Ask the office.")).toBeInTheDocument();
  });

  it('Use customer prepay is off at $0.00 free prepay, and says why', () => {
    const onDialog = vi.fn();
    renderPanel({ ...nothingYet, free_prepay_cents: 0 }, { onDialog });
    const prepay = screen.getByRole('button', { name: 'Use customer prepay' });
    expect(prepay).toHaveAttribute('aria-disabled', 'true');
    expect(prepay).toHaveAccessibleDescription('No customer prepay available');
    fireEvent.click(prepay);
    expect(onDialog).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Take payment' })).not.toHaveAttribute('aria-disabled');
  });

  it('an order whose products are covered keeps Take payment, and never says "Paid in full" or that held money paid them', () => {
    const heldWords = "This order can't hold more. To pay an invoice with held money, release it to customer prepay, then apply it.";
    const view = renderPanel(partHeld);
    expect(screen.getByRole('button', { name: 'Take payment' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: 'Use customer prepay' })).toHaveAccessibleDescription(heldWords);
    expect(screen.queryByText(/Paid in full/)).not.toBeInTheDocument();
    view.again(partHeld, { invoices: [{ id: 'inv-9', balance_cents: 30000 }] });
    expect(screen.getByRole('button', { name: 'Use customer prepay' })).toHaveAccessibleDescription(heldWords);
    // Nothing held, the products paid on the invoice: what it still owes is freight, tax or another charge.
    view.again({ ...partHeld, held_cents: 0, paid_other_cents: 470159 }, { invoices: [{ id: 'inv-9', balance_cents: 30000 }] });
    expect(screen.getByRole('button', { name: 'Use customer prepay' }))
      .toHaveAccessibleDescription("This order can't hold more. Freight, tax or other charges are paid on the invoice.");
  });

  it('a cancelled order has no payment buttons, says it is cancelled, and with nothing held asks for no release', () => {
    renderPanel(ended('cancelled', { ...nothingYet, balance_cents: 0, entries: [
      entry({ still_held_cents: 0 }), entry({ date: '2026-12-29', kind: 'release', reason: 'staff_released', note: 'order cancelled' }),
    ] }));
    for (const name of ['Take payment', 'Use customer prepay']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.getByText('This order is cancelled.')).toBeInTheDocument();
    expect(screen.queryByText(/still held on this/)).not.toBeInTheDocument();
    expect(screen.queryByText('Still to collect')).not.toBeInTheDocument();
    const released = screen.getAllByRole('row')[1];
    expect(within(released).getByRole('rowheader')).toHaveTextContent('Released to customer prepay');
    expect(within(released).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Dec 29, 2026', 'By staff · order cancelled', '\u2212$4,701.59', '$0.00']);
  });

  it('a closed order shows no "Still to collect" and no payment buttons: payments go on its invoice', () => {
    // The order's status is not asked: order_open is false and order_state says closed.
    renderPanel(ended('closed', { ...partHeld, held_cents: 0, balance_cents: 0, entries: [entry({ still_held_cents: 0 }), partHeld.entries[1]] }));
    expect(screen.queryByText('Still to collect')).not.toBeInTheDocument();
    expect(screen.getByText('This order is closed. Record payments on its invoice.')).toBeInTheDocument();
    for (const name of ['Take payment', 'Use customer prepay']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('a closed order with its invoice unpaid and money still held: the release line, no Take payment, no Use customer prepay', () => {
    renderPanel(ended('closed', { ...partHeld, balance_cents: 0 }), { invoices: [{ id: 'inv-9', balance_cents: 188064 }] });
    expect(screen.getByText('This order is closed. Record payments on its invoice.')).toBeInTheDocument();
    expect(screen.getByText('$1,880.64 still held on this closed order: release it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Release what is still held' })).toBeInTheDocument();
    for (const name of ['Take payment', 'Use customer prepay']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('a closed order holding money on two credits says to release each one below, with no Release on the line', () => {
    H.role = 'office';
    renderPanel(ended('closed', { ...partHeld, entries: [
      entry({ credit_amount_cents: 470159, still_held_cents: 100000 }),
      entry({ date: '2026-12-26', prepay_credit_id: 'credit-1002', reference: '1002', credit_amount_cents: 88064, still_held_cents: 88064 }),
    ] }));
    expect(screen.getByText('$1,880.64 still held on this closed order: release each one below.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Release what is still held' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Release Check 100[12]$/ })).toHaveLength(2);
  });

  it('held, what was paid on its invoices by any route, and Still to collect each show, with one caption', () => {
    renderPanel({ ...partHeld, held_cents: 100000, paid_other_cents: 60000, balance_cents: 310159 });
    expect(screen.getByText('Held for this order').nextSibling).toHaveTextContent('$1,000.00');
    const other = screen.getByText('Paid on its invoices');
    expect(other.nextSibling).toHaveTextContent('$600.00');
    expect(other.parentElement).toHaveTextContent('Payments, prepay, credits, discounts or write-offs');
    expect(screen.getByText('Still to collect').nextSibling).toHaveTextContent('$3,101.59');
    expect(screen.getByText(STILL_CAPTION)).toBeInTheDocument();
  });

  it('an order paid on its invoices (or written off) does not say it has no payments', () => {
    renderPanel({ ...nothingYet, paid_other_cents: 50000, balance_cents: 420159 });
    expect(screen.getByText('Held for this order').nextSibling).toHaveTextContent('$0.00');
    expect(screen.getByText('Paid on its invoices').nextSibling).toHaveTextContent('$500.00');
    expect(screen.queryByText('No payments on this order yet.')).not.toBeInTheDocument();
    expect(screen.getByText('No deposit was taken on this order.')).toBeInTheDocument();
  });

  it('has no paid-on-its-invoices figure when there is nothing of it', () => {
    renderPanel({ ...partHeld, paid_other_cents: 0, balance_cents: 282095 });
    expect(screen.queryByText('Paid on its invoices')).not.toBeInTheDocument();
    expect(screen.getByText(STILL_CAPTION)).toBeInTheDocument();
  });

  it('an empty order says a deposit stays held until someone releases it, never that it applies when an invoice is posted', () => {
    renderPanel(nothingYet);
    expect(screen.getByText(/It stays held for this order until someone releases it\./)).toBeInTheDocument();
    expect(screen.queryByText(/posted/)).not.toBeInTheDocument();
  });

  it('a refresh that failed says so, offers Retry, and turns the payment actions off until a read succeeds', () => {
    const reload = vi.fn();
    const onDialog = vi.fn();
    const view = renderPanel(nothingYet, { stale: true, reload, onDialog });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh. Figures may be out of date.');
    for (const name of ['Take payment', 'Use customer prepay']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAccessibleDescription('The figures may be out of date. Retry the refresh first.');
      fireEvent.click(button);
    }
    expect(onDialog).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalledTimes(1);
    view.again(nothingYet, { stale: false });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment' })).not.toHaveAttribute('aria-disabled');
  });

  it('while loading, both buttons are off and the panel says so', () => {
    renderPanel(null, { load: 'loading' });
    expect(screen.getByRole('status')).toHaveTextContent('Loading payments…');
    expect(screen.getByRole('button', { name: 'Take payment' })).toHaveAccessibleDescription('Loading payments…');
  });

  it('a failed load says so, keeps the buttons off and offers Try again', () => {
    const reload = vi.fn();
    renderPanel(null, { load: 'failed', reload });
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the payments on this order.");
    expect(screen.getByRole('button', { name: 'Take payment' })).toHaveAccessibleDescription('Load the payments first.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('on a phone the lines stack, keep "Held after", and a long list shows 5 with "Show N earlier"', () => {
    stubPhone();
    const many = Array.from({ length: 8 }, (_, i) => entry({ date: `2026-12-${10 + i}`, amount_cents: 10000, reference: String(1000 + i) }));
    renderPanel({ ...nothingYet, held_cents: 80000, balance_cents: 390159, entries: many });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Check 1007');
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Held after $800.00');
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 earlier' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(screen.queryByRole('button', { name: /earlier/ })).not.toBeInTheDocument();
  });

  it('a card too narrow for the table (tablet with the sidebar open) uses the stacked lines, so Release is never cut off', () => {
    H.role = 'admin';
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(468);
    try {
      renderPanel(partHeld);
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(within(screen.getAllByRole('listitem')[1]).getByRole('button', { name: 'Release Check 1001' })).toBeInTheDocument();
      cleanup();
      width.mockReturnValue(724);
      renderPanel(partHeld);
      expect(screen.getByRole('table')).toBeInTheDocument();
    } finally { width.mockRestore(); }
  });

  it('below 1280px (the header stacks there) Take payment comes first; on a desktop it closes the row', () => {
    const names = () => screen.getAllByRole('button').map((b) => b.textContent).filter((t) => t === 'Take payment' || t === 'Use customer prepay');
    stubWidth('(max-width: 1279px)');
    renderPanel(nothingYet);
    expect(names()).toEqual(['Take payment', 'Use customer prepay']);
    cleanup();
    stubWidth();
    renderPanel(nothingYet);
    expect(names()).toEqual(['Use customer prepay', 'Take payment']);
  });

  it('a sales rep with no payments reads one clean sentence', () => {
    H.role = 'sales_rep';
    renderPanel(nothingYet);
    expect(screen.getByText('No payments on this order yet.').parentElement).toHaveTextContent(/^No payments on this order yet\.$/);
  });
});

describe('OrderPaymentPanel: an open dialog', () => {
  const moveCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'move_prepay_to_order');

  it('stays open, with its amount and its refusal, when the re-read figures turn its button off', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'PREPAY_NOT_ENOUGH: this customer has $0.00 of prepay free to use; $1,250.00 was asked for' } });
    const reload = vi.fn();
    const view = renderPanel(nothingYet, { dialog: 'prepay', reload });
    const dialog = screen.getByRole('dialog', { name: 'Use customer prepay' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await within(dialog).findByText(/Nothing was saved\. Only \$0\.00 of customer prepay is available/);
    expect(reload).toHaveBeenCalledTimes(1);
    // Another clerk used the free prepay: the button behind the dialog is off now.
    view.again({ ...nothingYet, free_prepay_cents: 0 });
    expect(screen.getByRole('dialog', { name: 'Use customer prepay' })).toBeInTheDocument();
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('1250.00');
    expect(screen.getByText(/Nothing was saved\. Only \$0\.00 of customer prepay is available/)).toBeInTheDocument();
    expect(screen.getByText('Customer prepay available').nextSibling).toHaveTextContent('$0.00');
    // Even a re-read that is refused or fails leaves it on screen, with the last figures.
    view.again(null, { load: 'failed' });
    expect(screen.getByRole('dialog', { name: 'Use customer prepay' })).toBeInTheDocument();
    expect(screen.getByText(/Nothing was saved\. Only \$0\.00 of customer prepay is available/)).toBeInTheDocument();
  });

  it('after a save it shows the summary the database returned, then reads it again', async () => {
    const moved = { ...nothingYet, held_cents: 125000, balance_cents: 345159, free_prepay_cents: 0 };
    H.rpc.mockResolvedValue({ data: { moved_cents: 125000, order_summary: moved }, error: null });
    const order: string[] = [];
    const setSummary = vi.fn(() => { order.push('show'); });
    const reload = vi.fn(() => { order.push('read again'); });
    const onDialog = vi.fn();
    renderPanel(nothingYet, { dialog: 'prepay', setSummary, reload, onDialog });
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await waitFor(() => expect(setSummary).toHaveBeenCalledWith(moved));
    expect(order).toEqual(['show', 'read again']);
    expect(onDialog).toHaveBeenCalledWith(null);
  });

  it("an answer for the order just left changes nothing on the next one: no summary, no re-read, no closed dialog, no page reload", async () => {
    let answer!: (v: unknown) => void;
    H.rpc.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const moved = { ...nothingYet, held_cents: 125000, balance_cents: 345159, free_prepay_cents: 0 };
    const setSummary = vi.fn(), reload = vi.fn(), onDialog = vi.fn(), onChanged = vi.fn();
    const view = renderPanel(nothingYet, { dialog: 'prepay', setSummary, reload, onDialog, onChanged });
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await waitFor(() => expect(moveCalls()).toHaveLength(1));
    // Browser Back to another order, then order o1's save answers.
    H.visit += 1;
    view.again({ ...nothingYet, order_id: 'o2' }, { orderId: 'o2', dialog: null });
    answer({ data: { moved_cents: 125000, order_summary: moved }, error: null });
    await new Promise((r) => setTimeout(r, 20));
    // Not even its toast: the save of o1 says nothing on o2.
    expect(H.toast).not.toHaveBeenCalled();
    expect([setSummary, reload, onDialog, onChanged].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('after Cancel on a move with no answer, the panel says so itself, with the way back to it', async () => {
    H.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const onDialog = vi.fn();
    const view = renderPanel(nothingYet, { dialog: 'prepay', onDialog });
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await screen.findByText(/got no answer/);
    view.again(nothingYet, { dialog: null });
    const panel = screen.getByRole('region', { name: 'Payments on this order' });
    expect(within(panel).getByText('A move of $1,250.00 got no answer.')).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Check what happened' }));
    expect(onDialog).toHaveBeenLastCalledWith('prepay');
  });

  it('opening a dialog reads the figures again first', () => {
    const reload = vi.fn(), onDialog = vi.fn();
    renderPanel(nothingYet, { reload, onDialog });
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onDialog).toHaveBeenCalledWith('take');
  });

  it('belongs to its order: it is not carried to the next order, nor back', () => {
    const view = renderPanel(nothingYet, { dialog: 'prepay' });
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '7' } });
    view.again({ ...nothingYet, order_id: 'o2' }, { orderId: 'o2', dialog: 'prepay' });
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('1250.00');
    expect(moveCalls()).toHaveLength(0);
  });
});

describe('OrderPaymentPanel: Release (admin and office)', () => {
  const releaseButtons = () => screen.queryAllByRole('button', { name: /^Release/ });

  it.each(['admin', 'office'])('%s gets Release only on a line with money still held, under a hidden Actions heading', (role) => {
    H.role = role;
    renderPanel(partHeld);
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Date', 'What happened', 'Reference', 'Amount', 'Held after', 'Actions']);
    expect(screen.getByRole('columnheader', { name: 'Actions' }).firstElementChild).toHaveClass('sr-only');
    const [, released, check] = screen.getAllByRole('row');
    expect(within(check).getByRole('button', { name: 'Release Check 1001' })).toHaveTextContent(/^Release$/);
    expect(within(released).queryByRole('button')).not.toBeInTheDocument();
    expect(releaseButtons()).toHaveLength(1);
  });

  it('while the figures are being read again, both payment buttons and Release are off (Sol r3 MED 12)', () => {
    H.role = 'admin';
    renderPanel(partHeld, { fresh: false });
    for (const name of ['Take payment', 'Use customer prepay']) expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Refreshing the figures…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Release Check 1001' })).toBeDisabled();
  });

  it('on a closed order Release says why it is off while the figures are being read again', () => {
    H.role = 'admin';
    const closed = { ...partHeld, order_open: false, order_state: 'closed' as const, balance_cents: 0 };
    const view = renderPanel(closed, { fresh: false });
    for (const button of releaseButtons()) expect(button).toBeDisabled();
    expect(screen.getByText('Refreshing the figures…')).toBeInTheDocument();
    view.again(closed, { fresh: true });
    expect(screen.queryByText('Refreshing the figures…')).not.toBeInTheDocument();
  });

  it('Release is off while the figures could not be refreshed', () => {
    H.role = 'admin';
    const view = renderPanel(partHeld, { stale: true });
    expect(screen.getByRole('button', { name: 'Release Check 1001' })).toBeDisabled();
    view.again(partHeld, { stale: false });
    expect(screen.getByRole('button', { name: 'Release Check 1001' })).toBeEnabled();
  });

  it('an admin gets no Release when nothing is still held', () => {
    H.role = 'admin';
    renderPanel({ ...partHeld, held_cents: 0, entries: [entry({ credit_amount_cents: 470159, still_held_cents: 0 })] });
    expect(releaseButtons()).toHaveLength(0);
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  });

  it.each(['sales_rep', 'driver', 'applicator'])('%s never sees Release', (role) => {
    H.role = role;
    renderPanel(partHeld);
    expect(screen.getByText('Check taken')).toBeInTheDocument();
    expect(releaseButtons()).toHaveLength(0);
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  });

  it('Release shows wherever money is still held, on a cancelled, voided or closed order too', () => {
    H.role = 'admin';
    for (const state of ['cancelled', 'voided', 'closed'] as const) {
      renderPanel(ended(state, partHeld));
      // The line's own and the one on the line with money held.
      expect(releaseButtons()).toHaveLength(2);
      cleanup();
    }
    // Closed with all of it released: nothing is held, so there is nothing to release.
    renderPanel(ended('closed', { ...partHeld, held_cents: 0, entries: [
      entry({ credit_amount_cents: 470159, still_held_cents: 0 }), partHeld.entries[1],
      entry({ date: '2027-01-08', kind: 'release', reason: 'staff_released', amount_cents: 188064 }),
    ] }));
    expect(screen.getAllByText('Released to customer prepay')).toHaveLength(2);
    expect(releaseButtons()).toHaveLength(0);
    cleanup();
    H.role = 'sales_rep';
    renderPanel(ended('cancelled', partHeld));
    expect(releaseButtons()).toHaveLength(0);
  });

  it('a Release dialog belongs to its order: it does not follow to the next order, nor reopen on the way back', async () => {
    H.role = 'admin';
    const view = renderPanel(partHeld);
    fireEvent.click(screen.getByRole('button', { name: 'Release Check 1001' }));
    await screen.findByRole('dialog', { name: 'Release to customer prepay' });
    view.again({ ...partHeld, order_id: 'o2' }, { orderId: 'o2' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.again(partHeld, { orderId: 'o1' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('after a lost reply the Release dialog shows what is still held now, and can still resend what it sent', async () => {
    H.role = 'admin';
    const after: OrderDepositSummary = { ...partHeld, held_cents: 0, balance_cents: 188064, entries: [entry({ credit_amount_cents: 470159, still_held_cents: 0 }), partHeld.entries[1]] };
    H.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ data: { released_cents: 188064, order_summary: after }, error: null });
    const setSummary = vi.fn();
    const reload = vi.fn();
    const onDialog = vi.fn();
    const view = renderPanel(partHeld, { setSummary, reload, onDialog });
    fireEvent.click(screen.getByRole('button', { name: 'Release Check 1001' }));
    const dialog = await screen.findByRole('dialog', { name: 'Release to customer prepay' });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'wrong order' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release $1,880.64' }));
    await screen.findByText(/may or may not have saved/);
    view.again(after);
    // Closed and reopened from the other payment button: the held try is what it shows, whatever is held now.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    view.again(after, { dialog: 'take' });
    const take = screen.getByRole('dialog', { name: 'Take payment' });
    expect(take).toHaveTextContent('Your last release of $1,880.64 got no answer. Find out what happened before entering another.');
    reload.mockClear();
    fireEvent.click(within(take).getByRole('button', { name: 'Send the same release again' }));
    await waitFor(() => expect(onDialog).toHaveBeenCalledWith(null));
    // The answer to a resend can be the one saved with the first try, from before what others did since: its figures are
    // not shown, the order's are read again.
    expect(setSummary).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(H.toast).toHaveBeenCalledWith('success', 'Released $1,880.64 to customer prepay');
    const [first, second] = H.rpc.mock.calls.filter(([name]) => name === 'release_order_deposit').map(([, args]) => args);
    expect(second).toEqual(first);
  });

  it('a credit with two hold lines shows Release once, on the line that carries what is still held', () => {
    H.role = 'admin';
    renderPanel({ ...partHeld, held_cents: 150000, entries: [
      entry({ amount_cents: 100000, credit_amount_cents: 470159, still_held_cents: 0 }),
      entry({ date: '2026-12-26', amount_cents: 50000, credit_amount_cents: 470159, still_held_cents: 150000 }),
    ] });
    const [, latest, earlier] = screen.getAllByRole('row');
    expect(within(latest).getByRole('button', { name: 'Release Check 1001' })).toBeInTheDocument();
    expect(within(earlier).queryByRole('button')).not.toBeInTheDocument();
    expect(releaseButtons()).toHaveLength(1);
  });

  it('a staff release reads "Released to customer prepay", by staff, with the reason', () => {
    H.role = 'admin';
    renderPanel({ ...partHeld, entries: [...partHeld.entries, entry({ date: '2027-01-07', kind: 'release', reason: 'staff_released', amount_cents: 50025, note: 'taken on the wrong order' })] });
    const newest = screen.getAllByRole('row')[1];
    expect(within(newest).getByRole('rowheader')).toHaveTextContent('Released to customer prepay');
    expect(within(newest).getAllByRole('cell').slice(0, 4).map((c) => c.textContent))
      .toEqual(['Jan 7, 2027', 'By staff · taken on the wrong order', '\u2212$500.25', '$1,380.39']);
  });

  it('Release opens the dialog; a save shows the toast, refreshes the panel from the answer and re-reads the order', async () => {
    H.role = 'admin';
    const after: OrderDepositSummary = { ...partHeld, held_cents: 0, balance_cents: 188064 };
    H.rpc.mockResolvedValue({ data: { released_cents: 188064, order_summary: after }, error: null });
    const setSummary = vi.fn();
    const onChanged = vi.fn();
    renderPanel(partHeld, { setSummary, onChanged });
    fireEvent.click(screen.getByRole('button', { name: 'Release Check 1001' }));
    const dialog = await screen.findByRole('dialog', { name: 'Release to customer prepay' });
    expect(within(dialog).getByText('Still held on it').nextSibling).toHaveTextContent('$1,880.64');
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'taken on the wrong order' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release $1,880.64' }));
    await waitFor(() => expect(setSummary).toHaveBeenCalledWith(after));
    expect(H.rpc).toHaveBeenCalledWith('release_order_deposit', expect.objectContaining({
      p_order_id: 'o1', p_prepay_credit_id: 'credit-1001', p_amount_cents: 188064, p_note: 'taken on the wrong order', p_performed_by: 'user-1',
    }));
    expect(H.toast).toHaveBeenCalledWith('success', 'Released $1,880.64 to customer prepay');
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // The next step, in the panel, with the way to the customer's Prepay screen.
    const next = screen.getByText(/^Released \$1,880\.64 to prepay\. Apply it to the invoice on the/);
    expect(next).toHaveTextContent('Released $1,880.64 to prepay. Apply it to the invoice on the Prepay screen.');
    expect(within(next).getByRole('link', { name: 'Prepay screen' })).toHaveAttribute('href', '/prepay?tab=workspace&customer=cust-1');
  });

  it('after a release on a cancelled order the next line says only what was released', async () => {
    H.role = 'office';
    const cancelled = ended('cancelled', { ...partHeld, balance_cents: 0 });
    const after = { ...cancelled, held_cents: 0, entries: [entry({ credit_amount_cents: 470159, still_held_cents: 0 }), partHeld.entries[1]] };
    H.rpc.mockResolvedValue({ data: { released_cents: 188064, order_summary: after }, error: null });
    const view = renderPanel(cancelled);
    fireEvent.click(screen.getAllByRole('button', { name: /^Release/ })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Release to customer prepay' });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'order cancelled' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release $1,880.64' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    view.again(after);
    expect(screen.getByText('Released $1,880.64 to prepay.')).toBeInTheDocument();
    expect(screen.queryByText(/Apply it to the invoice/)).not.toBeInTheDocument();
  });

  it('on a phone the line adds "Still held on it" and Release, for admin and office only', () => {
    stubPhone();
    H.role = 'admin';
    renderPanel(partHeld);
    const check = screen.getAllByRole('listitem')[1];
    expect(check).toHaveTextContent('Still held on it: $1,880.64');
    expect(within(check).getByRole('button', { name: 'Release Check 1001' })).toBeInTheDocument();
    expect(within(screen.getAllByRole('listitem')[0]).queryByRole('button')).not.toBeInTheDocument();
    cleanup();
    H.role = 'sales_rep';
    renderPanel(partHeld);
    expect(screen.queryByText(/Still held on it/)).not.toBeInTheDocument();
    expect(releaseButtons()).toHaveLength(0);
  });

  it.each([['closed', 'closed'], ['cancelled', 'cancelled']] as const)(
    'a %s order that still holds money says so, with Release beside it for admin and office', async (state, word) => {
      H.role = 'office';
      renderPanel(ended(state, partHeld));
      const line = screen.getByText(`$1,880.64 still held on this ${word} order: release it.`).closest('p') as HTMLElement;
      expect(within(screen.getByRole('region', { name: 'Payments on this order' })).queryByText(/To apply held money/)).not.toBeInTheDocument();
      fireEvent.click(within(line).getByRole('button', { name: 'Release what is still held' }));
      const dialog = await screen.findByRole('dialog', { name: 'Release to customer prepay' });
      expect(within(dialog).getByText('Still held on it').nextSibling).toHaveTextContent('$1,880.64');
    });

  it('a closed order that still holds money tells anyone else to ask the office', () => {
    H.role = 'sales_rep';
    renderPanel(ended('closed', partHeld));
    expect(screen.getByText('$1,880.64 still held on this closed order. Ask the office to release it.')).toBeInTheDocument();
    expect(releaseButtons()).toHaveLength(0);
  });

  it('an open order that holds money asks for no release', () => {
    H.role = 'office';
    renderPanel(partHeld);
    expect(screen.queryByText(/still held on this/)).not.toBeInTheDocument();
  });
});

describe('screen polish (design board t13, revised fallback)', () => {
  // Posted invoices billed to the order's own customer (cust-1): the ones prepay can be applied to.
  const owes = (...cents: number[]) => cents.map((balance_cents, i) => ({ id: `inv-${i}`, balance_cents, customer_id: 'cust-1', status: 'posted' }));

  it('an open order with an unpaid invoice tells admin and Office how held money pays it; plural for two; reps keep the plain line', () => {
    renderPanel(partHeld, { invoices: owes(282095, 0) });
    expect(screen.getByText('An invoice on this order still owes $2,820.95. To pay it with held money, release it to customer prepay, then apply prepay to the invoice.')).toBeInTheDocument();
    cleanup();
    renderPanel(partHeld, { invoices: owes(100000, 182095) });
    expect(screen.getByText('Invoices on this order still owe $2,820.95. To pay it with held money, release it to customer prepay, then apply prepay to the invoice.')).toBeInTheDocument();
    cleanup();
    H.role = 'sales_rep';
    renderPanel(partHeld, { invoices: owes(282095) });
    expect(screen.getByText('To apply held money to an invoice, release it to customer prepay, then apply prepay to the invoice.')).toBeInTheDocument();
  });

  it('only a viewer who may release reads "still held" in the Reference cell', () => {
    H.role = 'sales_rep';
    renderPanel(partHeld);
    const oldest = screen.getAllByRole('row')[2];
    expect(within(oldest).getAllByRole('cell')[1]).toHaveTextContent(/^Check 1001$/);
  });

  it('an invoice number never breaks across lines', () => {
    renderPanel(partHeld);
    expect(screen.getByText('INV-3051')).toHaveClass('whitespace-nowrap');
  });

  it('on a phone, after a release, a button opens the Prepay screen in place of the inline link', async () => {
    stubPhone();
    H.role = 'admin';
    const after: OrderDepositSummary = { ...partHeld, held_cents: 0, balance_cents: 188064 };
    H.rpc.mockResolvedValue({ data: { released_cents: 188064, order_summary: after }, error: null });
    renderPanel(partHeld);
    fireEvent.click(screen.getByRole('button', { name: 'Release Check 1001' }));
    const dialog = await screen.findByRole('dialog', { name: 'Release to customer prepay' });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'to pay INV-3051' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release $1,880.64' }));
    expect(await screen.findByText('Released $1,880.64 to prepay. Apply it to the invoice on the Prepay screen.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Prepay screen' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Prepay screen' })).toHaveClass('min-h-11');
  });

  it('free prepay and an invoice that still owes: a standing line to apply it, and Take payment is not the main action', () => {
    const owing: OrderDepositSummary = { ...partHeld, balance_cents: 188064 };
    renderPanel(owing, { invoices: owes(188064) });
    const line = screen.getByText(/^This customer has \$1,250\.00 in prepay\./);
    expect(line).toHaveTextContent('This customer has $1,250.00 in prepay. Apply it to the invoice on the Prepay screen.');
    expect(within(line).getByRole('link', { name: 'Prepay screen' })).toHaveAttribute('href', '/prepay?tab=workspace&customer=cust-1');
    expect(screen.getByRole('button', { name: 'Take payment' })).not.toHaveClass('bg-crx-green');
    // Above the held-money line.
    expect(line.compareDocumentPosition(screen.getByText(/^An invoice on this order still owes/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    // A closed order: no guard.
    renderPanel(ended('closed', owing), { invoices: owes(188064) });
    expect(screen.queryByText(/in prepay\./)).not.toBeInTheDocument();
    cleanup();
    // No free prepay: Take payment leads again, no line.
    renderPanel({ ...owing, free_prepay_cents: 0 }, { invoices: owes(188064) });
    expect(screen.queryByText(/in prepay\./)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment' })).toHaveClass('bg-crx-green');
    cleanup();
    H.role = 'sales_rep';
    renderPanel(owing, { invoices: owes(188064) });
    expect(screen.queryByText(/in prepay\./)).not.toBeInTheDocument();
  });

  it('a sales rep on a closed order reads only "This order is closed."', () => {
    H.role = 'sales_rep';
    renderPanel(ended('closed', { ...partHeld, held_cents: 0, entries: [] }));
    expect(screen.getByText('This order is closed.')).toBeInTheDocument();
    expect(screen.queryByText(/Record payments on its invoice/)).not.toBeInTheDocument();
  });

  it('with the guard line on screen, the after-release line only says what was released', async () => {
    H.role = 'office';
    const after: OrderDepositSummary = { ...partHeld, held_cents: 0, balance_cents: 188064 };
    H.rpc.mockResolvedValue({ data: { released_cents: 188064, order_summary: after }, error: null });
    const view = renderPanel(partHeld, { invoices: owes(188064) });
    fireEvent.click(screen.getByRole('button', { name: 'Release Check 1001' }));
    const dialog = await screen.findByRole('dialog', { name: 'Release to customer prepay' });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'to pay INV-3051' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release $1,880.64' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    view.again({ ...after, free_prepay_cents: 313064 });
    expect(screen.getByText('Released $1,880.64 to prepay.')).toBeInTheDocument();
    expect(screen.getAllByText(/Apply it to the invoice on the/)).toHaveLength(1);
    expect(screen.getByText(/^This customer has \$3,130\.64 in prepay\./)).toBeInTheDocument();
  });

  it('a bill-split order follows the database: another payer billed $400 and $600 held on $1,000 leaves $0.00 to collect', () => {
    renderPanel({ ...nothingYet, order_total_cents: 100000, held_cents: 60000, paid_other_cents: 0, balance_cents: 0,
      entries: [entry({ amount_cents: 60000, credit_amount_cents: 60000, still_held_cents: 60000 })] });
    expect(screen.getByText('Still to collect').nextSibling).toHaveTextContent('$0.00');
    expect(screen.queryByText('Paid on its invoices')).not.toBeInTheDocument();
    // The same caption: the figure is the database's, not order total less held.
    expect(screen.getByText(STILL_CAPTION)).toBeInTheDocument();
  });

  it('counts only invoices prepay can be applied to: the order\'s own customer, posted or overdue', () => {
    const inv = (id: string, balance_cents: number, status: string, customer_id = 'cust-1') => ({ id, balance_cents, status, customer_id });
    const owing: OrderDepositSummary = { ...partHeld, balance_cents: 188064 };
    // A draft only: nothing can take prepay yet.
    renderPanel(owing, { invoices: [inv('d1', 282095, 'draft')] });
    expect(screen.queryByText(/in prepay\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/still owes? \$/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment' })).toHaveClass('bg-crx-green');
    cleanup();
    // One posted, one draft: the posted one's balance.
    renderPanel(owing, { invoices: [inv('p1', 100000, 'posted'), inv('d1', 182095, 'unposted')] });
    expect(screen.getByText(/^An invoice on this order still owes \$1,000\.00\./)).toBeInTheDocument();
    cleanup();
    // Another payer's posted bill-split invoice: not this customer's prepay to apply.
    renderPanel(owing, { invoices: [inv('o1', 282095, 'overdue', 'cust-other')] });
    expect(screen.queryByText(/in prepay\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/still owes? \$/)).not.toBeInTheDocument();
  });
});
