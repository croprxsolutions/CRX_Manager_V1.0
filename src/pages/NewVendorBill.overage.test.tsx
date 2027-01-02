import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Sentry } from '../lib/sentry';

/**
 * Renders the REAL NewVendorBill page and drives a real PO-overage rejection.
 *
 * A source-text guard cannot catch this class of defect, because the defect was
 * WHICH dialog the blocked branch opens. `ReasonModal` collects a reason that
 * `beginIntent()` then discards whenever a pending record survives, so prompting
 * there loops forever — the operator confirms, the confirmation is dropped, and
 * the same refusal comes back. These tests render the page and look at the DOM.
 *
 * They also pin the healthy path: an ordinary overage must still prompt, and
 * confirming it must put `p_confirm_po_overage` and `p_po_overage_reason` on the
 * wire. That is the payload the stale-`useState` read used to strip.
 */

const { mockFrom, mockRpc, mockToast, mockNavigate, mockSearch } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
  mockSearch: { value: '' },
}));

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => chain;
  for (const name of ['select', 'eq', 'is', 'in', 'order', 'limit', 'range']) chain[name] = method;
  const promise = Promise.resolve(result);
  chain.then = promise.then.bind(promise);
  chain.catch = promise.catch.bind(promise);
  chain.finally = promise.finally.bind(promise);
  return chain;
}

// Mock ONLY the Supabase client. `hasRpcCode` / `RpcErrorCodes` come from the
// real module on purpose: the previous stub matched on `error.code === '22023'`,
// but the real `hasRpcCode` matches on the error MESSAGE (`message === code`, or
// a `CODE:` / `CODE ` prefix) and the real constant is the semantic string, not a
// SQLSTATE. Stubbing them asserted a contract that does not exist in production —
// the page could have failed to recognize a real refusal with this test green.
//
// `assertRpcResult` is real for the same reason. It used to be stubbed as an
// identity function, which deleted the very guard the success path relies on:
// the page calls assertRpcResult(data, 'create_vendor_bill'), and under the stub
// a null `data` — a silent RLS denial — would have flowed on into the success
// path here while production threw. A test must not replace the guard standing
// next to the behavior it is asserting.
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: mockRpc, auth: {
      getSession: () => Promise.resolve({ data: { session: { user: { id: 'actor-overage' } } } }),
    } },
  };
});
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'actor-overage', role: 'admin' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useSearchParams: () => [new URLSearchParams(mockSearch.value)],
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import NewVendorBill from './NewVendorBill';

// Each save runs IndexedDB intent coordination before the reason prompt or the retry
// appears. Under a loaded full-suite run that can outlast the 1s default (failed at
// 1067ms on 2026-10-20).
configure({ asyncUtilTimeout: 5000 });

const VENDORS = [
  { id: 'v-1', name: 'Acme Chemical', default_payment_terms: null, default_payment_terms_days: null },
];

// The 5s wait above cannot help while the whole test is still capped at Vitest's
// 5s default. Every case here renders the full page and runs at least one save
// through intent coordination; under CI coverage load the ordinary-overage case
// timed out at 5000ms on PR #1017 (run 39692337251). Raise the per-test ceiling.
describe('NewVendorBill PO-overage handling', { timeout: 30_000 }, () => {
  beforeEach(() => {
    mockSearch.value = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
    vi.mocked(Sentry.captureException).mockReset();
    mockToast.mockClear();
    mockNavigate.mockClear();
    mockRpc.mockReset();
    mockFrom.mockImplementation((table: string) =>
      buildChain({ data: table === 'vendors' ? VENDORS : [], error: null }));
  });

  async function fillAndSave() {
    await waitFor(() => expect(screen.getByText('Acme Chemical')).toBeTruthy());
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'v-1' } });
    fireEvent.change(screen.getByPlaceholderText("Vendor's invoice/bill #"), {
      target: { value: 'VB-OVERAGE-1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('0.00')[0], { target: { value: '1000.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Bill/i }));
  }

  afterEach(() => vi.restoreAllMocks());

  it.each(['success', 'saved receipt'] as const)('keeps a confirmed bill frozen after %s until acknowledgment cleanup recovers', async (outcome) => {
    const removeItem = Storage.prototype.removeItem;
    const cleanupSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (this === window.sessionStorage && key.startsWith('crx:uncertain-mutation-ack:v1:')) {
        throw new Error('Acknowledgment cleanup blocked');
      }
      return removeItem.call(this, key);
    });
    mockRpc.mockResolvedValue(outcome === 'success'
      ? { data: 'committed-bill', error: null }
      : { data: null, error: {
        code: 'P0001', message: 'IDEMPOTENCY_INTENT_MISMATCH',
        details: JSON.stringify({ operation: 'create_vendor_bill', result: { bill_id: 'committed-bill' } }),
      } });
    render(<NewVendorBill />);
    await fillAndSave();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('vendor bill was saved once')));
    expect(screen.getByText(/this bill was recorded once/i)).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ tags: expect.objectContaining({ source: 'durable-intent-resolve', operation: 'create_vendor_bill' }) }));
    expect(mockToast.mock.calls.filter(([kind]) => kind === 'success')).toEqual([]);
    expect(mockToast.mock.calls.filter(([kind]) => kind === 'error')).toEqual([]);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    const args = mockRpc.mock.calls[0][1] as { p_idempotency_key: string };
    const acknowledgmentKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('crx:uncertain-mutation-ack:v1:'));
    expect(acknowledgmentKey).toBeDefined();
    expect(window.sessionStorage.getItem(acknowledgmentKey!)).toContain(args.p_idempotency_key);
    const first = mockRpc.mock.calls[0][1];
    cleanupSpy.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: /retry exact bill/i }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/accounts-payable/bills/committed-bill'));
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc.mock.calls[1][1]).toEqual(first);
  });

  it.each([
    ['malformed', 'not-a-real-po'],
    ['missing or ineligible', '00000000-0000-4000-8000-000000000000'],
  ])('lets the admin continue without a PO after a %s purchaseOrder link (#3256)', async (_kind, poId) => {
    mockSearch.value = `purchaseOrder=${poId}`;
    mockFrom.mockImplementation((table: string) => {
      const chain = buildChain({ data: table === 'vendors' ? VENDORS : [], error: null });
      chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
      return chain;
    });
    mockRpc.mockResolvedValue({ data: 'bill-no-po', error: null });
    render(<NewVendorBill />);
    await screen.findByText(/purchase order could not be linked/i);
    expect(screen.getByRole('button', { name: /Create Bill/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /continue without a purchase order/i }));
    expect(screen.queryByText(/purchase order could not be linked/i)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Vendor *')));
    await fillAndSave();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/accounts-payable/bills/bill-no-po'));
    expect((mockRpc.mock.calls[0][1] as { p_purchase_order_id?: string }).p_purchase_order_id).toBeUndefined();
  });

  it('refuses a half-typed adjustment instead of saving the bill without it', async () => {
    render(<NewVendorBill />);
    await waitFor(() => expect(screen.getByText('Acme Chemical')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Adjustment ($)'), { target: { value: '12-' } });
    await fillAndSave();
    expect(mockToast).toHaveBeenCalledWith('error', 'Enter the adjustment in dollars with no more than two decimal places');
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('prompts for a reason on an ordinary overage and sends the confirmation on retry', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'PO_CUMULATIVE_BILLING_CONFIRMATION_REQUIRED: cumulative active bills would reach 112% of the PO total' } });
    render(<NewVendorBill />);
    await fillAndSave();

    await waitFor(() => {
      expect(screen.getByText(/Enter a reason to confirm the overage/i)).toBeTruthy();
    });
    expect(screen.queryByText(/pending request for this bill could not be cleared/i)).toBeNull();

    mockRpc.mockResolvedValue({ data: 'bill-1', error: null });
    // ReasonModal clears its reason in an effect when it opens. Under CI load that
    // effect can still be pending when the prompt text appears, and it then wipes
    // the typed reason inside the same render, so the click is refused as too short
    // and no retry is sent (run 39958101798; reproduced 3 in 328 loaded runs).
    // Type again until the reason sticks, and click in the same step that saw it in
    // the box, so nothing can run between the check and the click. The callback
    // throws before clicking until then, and waitFor stops calling it once it clicks.
    const reason = 'Freight surcharge approved by the owner';
    await waitFor(() => {
      const box = screen.getByPlaceholderText(/Why should billing exceed what was received or ordered/i);
      if ((box as HTMLTextAreaElement).value !== reason) fireEvent.change(box, { target: { value: reason } });
      expect(box).toHaveValue(reason);
      fireEvent.click(screen.getAllByRole('button', { name: /^Create Bill$/ }).slice(-1)[0]);
    });

    await waitFor(() => expect(mockRpc.mock.calls.length).toBeGreaterThan(1));
    const retryArgs = mockRpc.mock.calls[mockRpc.mock.calls.length - 1][1];
    expect(retryArgs.p_confirm_po_overage).toBe(true);
    expect(retryArgs.p_po_overage_reason).toBe(reason);
    // Let the save finish before the next test: a save that outlives its form restarts the next one (#3237).
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/accounts-payable/bills/bill-1'));
  });

  it('shows a blocking banner and opens no reason prompt when the pending record survives', async () => {
    // beginIntent() has already succeeded by the time the RPC answers. Killing the
    // durable store here — and only here — makes the release fail the way a live peer
    // claim does, so the record survives into classifyFailure(). Confirming anything
    // in this state is futile, so no confirmation control may be offered.
    mockRpc.mockImplementation(async () => {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: undefined });
      return { data: null, error: { code: 'P0001', message: 'PO_CUMULATIVE_BILLING_CONFIRMATION_REQUIRED: cumulative active bills would reach 112% of the PO total' } };
    });
    render(<NewVendorBill />);
    await fillAndSave();

    await waitFor(() => {
      expect(screen.getByText(/pending request for this bill could not be cleared/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Enter a reason to confirm the overage/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/Why should billing exceed what was received or ordered/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry Exact Bill/i })).toBeTruthy();
  });

  // Un-stubbing `assertRpcResult` in the mock above is only worth anything if
  // something asserts on it. Without this case the suite passes identically with
  // the identity stub reinstated, because the other two tests read
  // `mockRpc.mock.calls` — arguments captured BEFORE the guard ever runs.
  //
  // `{ data: null, error: null }` is what a silent RLS denial looks like from
  // PostgREST: no error, no row. The page must treat that as a failure. Creating
  // a vendor bill that was never written, then navigating to its detail page, is
  // a money-path defect.
  it('treats a null RPC result as a failure and does not report a bill created', async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });
    render(<NewVendorBill />);
    await fillAndSave();

    await waitFor(() => {
      expect(mockToast.mock.calls.some(([level]) => level === 'error')).toBe(true);
    });
    expect(mockToast.mock.calls.some(([, message]) => message === 'Vendor bill created')).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  const PO_A = '00000000-0000-4000-8000-00000000000a';
  const PO_B = '00000000-0000-4000-8000-00000000000b';
  const LINKED: Record<string, object> = {
    [PO_A]: { id: PO_A, po_number: 'PO-A', vendor: 'Acme Chemical', vendor_id: 'v-1', status: 'sent' },
    [PO_B]: { id: PO_B, po_number: 'PO-B', vendor: 'Beta Supply', vendor_id: 'v-2', status: 'sent' },
  };
  const OVERAGE = { data: null, error: { code: 'P0001', message: 'PO_CUMULATIVE_BILLING_CONFIRMATION_REQUIRED: over' } };
  const poField = () => screen.getByRole('combobox', { name: 'Link to Purchase Order' });

  async function saveLinkedBillA() {
    mockSearch.value = `purchaseOrder=${PO_A}`;
    mockFrom.mockImplementation((table: string) => {
      const chain = buildChain({ data: table === 'vendors' ? [...VENDORS, { ...VENDORS[0], id: 'v-2', name: 'Beta Supply' }] : [], error: null });
      let id = '';
      chain.eq = (column: string, value: string) => { if (column === 'id') id = value; return chain; };
      chain.maybeSingle = () => Promise.resolve({ data: LINKED[id] ?? null, error: null });
      return chain;
    });
    const view = render(<NewVendorBill />);
    await waitFor(() => expect(poField()).toHaveValue('PO-A — Acme Chemical'));
    fireEvent.change(screen.getByPlaceholderText("Vendor's invoice/bill #"), { target: { value: 'VB-A' } });
    fireEvent.change(screen.getAllByPlaceholderText('0.00')[0], { target: { value: '1000.00' } });
    fireEvent.click(screen.getByRole('button', { name: /^Create Bill$/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(1));
    return () => { mockSearch.value = `purchaseOrder=${PO_B}`; view.rerender(<NewVendorBill />); };
  }

  it('does not move a held bill onto a newly opened PO link, and names the PO in the overage prompt (#3236)', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    const openLinkB = await saveLinkedBillA();
    await screen.findByRole('button', { name: /retry exact bill/i });
    openLinkB();
    await screen.findByText(/purchase order from the link you opened was not applied/i);
    mockRpc.mockResolvedValue(OVERAGE);
    await waitFor(() => expect(screen.getByRole('button', { name: /retry exact bill/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /retry exact bill/i }));
    await screen.findByText(/Purchase order PO-A — Acme Chemical\./);
    // The lock has cleared; give a (wrong) late prefill of PO B the chance to run before checking.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(poField()).toHaveValue('PO-A — Acme Chemical');
    expect(screen.getByLabelText('Vendor *')).toHaveValue('v-1');
    expect(screen.getByPlaceholderText("Vendor's invoice/bill #")).toHaveValue('VB-A');
  });

  it("renames the linked PO when another tab's unconfirmed bill takes over the form (#3236)", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    const openLinkB = await saveLinkedBillA();
    await screen.findByRole('button', { name: /retry exact bill/i });
    const key = Object.keys(window.localStorage).find(k => k.startsWith('crx:uncertain-mutation:v4:'))!;
    const record = window.localStorage.getItem(key)!;
    window.localStorage.removeItem(key);
    window.sessionStorage.clear();
    openLinkB();
    await waitFor(() => expect(poField()).toHaveValue('PO-B — Beta Supply'));
    window.localStorage.setItem(key, record);
    fireEvent(window, new StorageEvent('storage', { key, storageArea: window.localStorage }));
    await waitFor(() => expect(poField()).toHaveValue('PO-A — Acme Chemical'));
  });

  it("keeps a held bill's PO when the newly opened link is malformed (#3236)", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    await saveLinkedBillA();
    await screen.findByRole('button', { name: /retry exact bill/i });
    cleanup();
    mockSearch.value = 'purchaseOrder=abc';
    render(<NewVendorBill />);
    mockRpc.mockResolvedValue(OVERAGE);
    await waitFor(() => expect(screen.getByRole('button', { name: /retry exact bill/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /retry exact bill/i }));
    await screen.findByText(/Purchase order PO-A — Acme Chemical\./);
    expect(screen.queryByText(/purchase order could not be linked/i)).toBeNull();
  });

  it.each([
    ['saved', { data: 'bill-a', error: null }, /earlier vendor bill was saved/i],
    ['refused for overage', OVERAGE, /earlier vendor bill was not saved/i],
  ])('gives the newer PO form a clean start when the earlier save is %s late (#3237)', async (_kind, result, notice) => {
    let finish!: (value: unknown) => void;
    mockRpc.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const openLinkB = await saveLinkedBillA();
    openLinkB();
    await screen.findByRole('button', { name: /retry exact bill/i });
    // Nothing can be typed while the earlier save is pending, so restarting this form loses no draft.
    expect(screen.getByPlaceholderText("Vendor's invoice/bill #")).toBeDisabled();
    expect(screen.getAllByPlaceholderText('0.00')[0]).toBeDisabled();
    finish(result);
    await waitFor(() => expect(poField()).toHaveValue('PO-B — Beta Supply'));
    expect(screen.queryByRole('button', { name: /retry exact bill/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^Create Bill$/ })).toBeEnabled();
    expect(screen.getByPlaceholderText("Vendor's invoice/bill #")).toHaveValue('');
    expect(mockToast).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(notice));
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
