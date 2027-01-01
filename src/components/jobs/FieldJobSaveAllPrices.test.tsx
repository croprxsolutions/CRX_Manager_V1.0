/** Save all prices: every price from the job screen that a sales rep still has to save, one after the other, only as shown. */
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc }, assertRpcResult: (data: unknown) => data, sanitizeError: (e: { message: string }) => e.message,
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'sales_rep' }, deniedPages: [] }) }));

import FieldJobBilling from './FieldJobBilling';
import { billLine, billPreview, billPrice, jobInvoices } from './fieldJobBilling.fixtures';
import type { BillPreview } from './fieldJobBillingModel';
import type { FieldJobUsage } from './fieldJobUsageModel';
import type { FieldJobWork } from './fieldWorkReviewModel';
import type { Refusal } from './useFieldJobBilling';

// ── A small copy of the database: a save is refused unless it carries the state of now, and moves it ──
interface Server { cents: Record<string, number>; picks: Record<string, string>; edit: number; view: ReturnType<typeof jobInvoices>; change: (p: BillPreview) => BillPreview; loads: boolean }
let db: Server;
/** Run before the write of that number (from 1); 'lost' loses the answer after the save, 'dropped' before it. */
let onWrite: Record<number, () => unknown> = {};
/** Run before the billing read of that number after the first. */
let onRead: Record<number, () => unknown> = {};
let writes: Record<string, unknown>[] = [];
let reads = 0;
let actor = 0;
const receipts = new Map<string, string>();
const NAMES: Record<string, string> = { P1: 'Weedout', P2: 'Wetter', P3: 'Crop Oil' };
const state = () => JSON.stringify([db.cents, db.picks, db.edit]);
function bill(): BillPreview {
  const ids = Object.keys(db.cents);
  const lines = ids.map((id) => billLine({ product_id: id, name: NAMES[id], unit_price_cents: db.cents[id], amount_cents: db.cents[id] * 10, below_cost: db.picks[id] ? id === 'P1' : null }));
  const total = lines.reduce((sum, l) => sum + l.amount_cents!, 0);
  return db.change(billPreview({ costs: undefined, state: state(), total_cents: total, lines,
    prices: ids.map((id) => billPrice({ product_id: id, product_name: NAMES[id], price_cents: db.cents[id], options: [],
      pick: db.picks[id] ? { id: db.picks[id], reason: null, by: 'u1', by_name: 'Rita Rep', at: '2026-12-02T15:00:00Z' } : null })),
    payers: [{ ...billPreview().payers[0], total_cents: total, lines }] }));
}
function save(args: Record<string, unknown>) {
  const key = String(args.p_idempotency_key);
  const before = receipts.get(key);
  if (before) return { data: { success: true, choice_id: before }, error: null };
  if (args.p_state !== state()) return { data: null, error: { code: 'P0001', message: 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.' } };
  const choice = `choice-${receipts.size + 1}`;
  receipts.set(key, choice);
  db.picks = { ...db.picks, [String(args.p_target_id)]: choice };
  return { data: { success: true, choice_id: choice }, error: null };
}

const load = vi.fn();
const setNeverBilled = vi.fn();
const usage = { job_id: 'J1', status: 'completed', flags: [], products: [], fields: [] } as unknown as FieldJobUsage;
function Host({ isAdmin }: { isAdmin: boolean }) {
  const [work, setWork] = useState({ job_id: 'J1', status: 'completed' } as FieldJobWork);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  load.mockImplementation(async () => {
    if (!db.loads) return null;
    const fresh = { job_id: 'J1', status: db.view.status } as FieldJobWork;
    setWork(fresh);
    return fresh;
  });
  return <FieldJobBilling jobId="J1" actorId={`all${actor}`} work={work} usage={usage} names={(_, name) => name} isAdmin={isAdmin} hasUnsavedEdits={false} busy={busy} setBusy={setBusy}
    load={load} refusal={refusal} setRefusal={setRefusal} setNeverBilled={setNeverBilled} onWritten={vi.fn()} usageWaiting={false} sendWork={vi.fn()} />;
}
const show = (isAdmin = false) => render(<MemoryRouter><Host isAdmin={isAdmin} /></MemoryRouter>);
const all = () => screen.queryByRole('button', { name: 'Save all prices' });
const left = () => screen.queryAllByRole('button', { name: /^Save price: / }).map((b) => b.getAttribute('aria-label')!.slice(12));
const pressAll = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Save all prices' })); };
const settled = () => waitFor(() => {
  expect(load).toHaveBeenCalled();
  expect(screen.getByRole('region', { name: 'Billing' })).toHaveAttribute('aria-busy', 'false');
});
const products = () => writes.map((w) => w.p_target_id);

beforeEach(() => {
  actor += 1; // Retry keys outlive a panel; a new person per test keeps them apart.
  db = { cents: { P1: 4000, P2: 1250, P3: 975 }, picks: {}, edit: 0, view: jobInvoices(), change: (p) => p, loads: true };
  onWrite = {}; onRead = {}; writes = []; reads = -1; receipts.clear(); load.mockReset();
  rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'get_field_job_invoices') { reads += 1; onRead[reads]?.(); return { data: db.view, error: null }; }
    if (name === 'preview_field_job_invoices') return { data: bill(), error: null };
    expect(name).toBe('choose_field_job_billing');
    writes.push(args);
    const does = onWrite[writes.length]?.();
    if (does === 'dropped') throw new TypeError('Failed to fetch');
    const answer = save(args);
    if (does === 'lost') throw new TypeError('Failed to fetch');
    return answer;
  });
});

describe('Save all prices', () => {
  it('saves each price on screen in order, each on the state the one before left, and then asks for none', async () => {
    show();
    await pressAll();
    await settled();
    expect(writes).toEqual([['P1', '4000'], ['P2', '1250'], ['P3', '975']].map(([p_target_id, p_value]) => expect.objectContaining({
      p_job_id: 'J1', p_kind: 'price', p_target_id, p_value, p_source: 'job', p_reason: null })));
    expect(new Set(writes.map((w) => w.p_state)).size).toBe(3);
    expect(new Set(writes.map((w) => w.p_idempotency_key)).size).toBe(3);
    expect(left()).toEqual([]);
    expect(all()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // One read of the job for the whole run. A price below cost shows only now, as after a single save.
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Below cost')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Make / })).toBeEnabled();
  });

  it('is there for two prices or more, and never for an admin', async () => {
    db.cents = { P1: 4000 };
    const one = show();
    expect(await screen.findByRole('button', { name: 'Save price: Weedout' })).toBeInTheDocument();
    expect(all()).not.toBeInTheDocument();
    one.unmount();
    db.cents = { P1: 4000, P2: 1250 };
    show(true);
    expect(await screen.findByText('What the job bills')).toBeInTheDocument();
    expect(all()).not.toBeInTheDocument();
  });

  it('says how far it is, and holds every button meanwhile', async () => {
    let go!: () => void;
    const answer = new Promise<void>((resolve) => { go = resolve; });
    const usual = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'choose_field_job_billing' && args.p_target_id === 'P2') await answer;
      return usual(name, args);
    });
    show();
    await pressAll();
    expect(await screen.findByRole('button', { name: 'Saving 2 of 3' })).toBeDisabled();
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
    await act(async () => { go(); });
    await settled();
    expect(products()).toEqual(['P1', 'P2', 'P3']);
  });

  const sentBack = { invoice_group_id: 'G0', billed_at: '2026-12-01T15:00:00Z', billed_by_name: 'Ada Admin', hidden: false, total_cents: 62250, sent_back_at: '2026-12-01T16:00:00Z',
    sent_back_reason: 'Wrong day', sent_back_by_name: 'Ada Admin', not_billed: [], invoice_numbers: ['INV-1'] };
  const line = (id: string, over: object) => (p: BillPreview) => ({ ...p, lines: p.lines.map((l) => (l.product_id === id ? { ...l, ...over } : l)) });
  const payer = (over: object) => (p: BillPreview) => ({ ...p, payers: p.payers.map((x) => ({ ...x, ...over })) });
  it.each<[string, () => void]>([
    ['another price for the next product', () => { db.cents = { ...db.cents, P2: 1300 }; }],
    ['another price for the last product', () => { db.cents = { ...db.cents, P3: 1 }; }],
    ['a product that joined', () => { db.cents = { ...db.cents, P4: 500 }; }],
    ['another unit', () => { db.change = line('P2', { unit: 'qt' }); }],
    ['another amount', () => { db.change = line('P3', { quantity: 11 }); }],
    ['a payer with other lines and the same total', () => { db.change = payer({ lines: [billLine({ quantity: 9 })] }); }],
    ['another payer with the same total', () => { db.change = payer({ customer_id: 'C9' }); }],
    ['a new question', () => { db.change = (p) => ({ ...p, reasons: [{ code: 'DECISION_NEEDED', product_id: 'P2', product_name: 'Wetter' }] }); }],
    ['someone else saving the same price over this one', () => { db.picks = { ...db.picks, P1: 'theirs' }; }],
    ['someone else saving the next price', () => { db.picks = { ...db.picks, P2: 'theirs' }; }],
    ['a bill made and sent back', () => { db.view = jobInvoices({ earlier_sets: [sentBack] }); }],
    ['another name for a payer', () => { db.change = payer({ name: 'Someone Else' }); }],
    ['the start date', () => { db.view = jobInvoices({ blocked_by: 'BEFORE_START_DATE' }); }],
  ])('stops before the next save when the bill is not the one that was shown: %s', async (_, change) => {
    onRead = { 1: change };
    show();
    await pressAll();
    expect(await screen.findByText('1 of 3 prices saved. Stopped before Wetter, because something on this job changed. Review it again.')).toBeInTheDocument();
    expect(products()).toEqual(['P1']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  const question = (...why: string[]) => (p: BillPreview): BillPreview => ({ ...p, ready: false, reasons: [{ code: 'PRICE_PICK_NEEDED', product_id: 'P9', product_name: 'Sticker', why }] });
  it.each<[string, () => void]>([
    ['nothing else', () => {}],
    ['the start date moved, which such a job does not say otherwise', () => { db.view = jobInvoices({ start_date: '2026-12-10' }); }],
    ['the same question has another reason', () => { db.change = question('two_job_prices', 'quote'); }],
  ])('a job with a question still open saves its prices too, and stops when: %s', async (what, change) => {
    db.change = question('two_job_prices');
    onRead = { 1: change };
    show();
    await pressAll();
    await settled();
    expect(products()).toEqual(what === 'nothing else' ? ['P1', 'P2', 'P3'] : ['P1']);
    expect(screen.queryAllByText(/^1 of 3 prices saved\. Stopped before Wetter/)).toHaveLength(what === 'nothing else' ? 0 : 1);
  });

  it('a change between the read and the save is refused by the database, and the rest is not sent', async () => {
    onWrite = { 2: () => { db.edit += 1; } };
    show();
    await pressAll();
    expect(await screen.findByRole('alert')).toHaveTextContent('1 of 3 prices saved. Stopped at Wetter: Something on this job changed. Review it again.');
    await settled();
    expect(products()).toEqual(['P1', 'P2']);
    expect(left()).toEqual(['Wetter', 'Crop Oil']);
  });

  it.each([['lost', ['Crop Oil']], ['dropped', ['Wetter', 'Crop Oil']]] as const)('an answer that was %s: stops, is not counted, and the list shows what is left', async (how, rest) => {
    onWrite = { 2: () => how };
    show();
    await pressAll();
    expect(await screen.findByRole('alert')).toHaveTextContent('1 of 3 prices saved. No answer came back for Wetter, so its price may have been saved too. See what is still on the list.');
    await settled();
    expect(products()).toEqual(['P1', 'P2']);
    expect(left()).toEqual([...rest]);
    // The rest goes through from here, and a request that never got an answer goes again as the same one.
    if (rest.length > 1) await pressAll(); else fireEvent.click(screen.getByRole('button', { name: 'Save price: Crop Oil' }));
    await waitFor(() => expect(left()).toEqual([]));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(Object.keys(db.picks).sort()).toEqual(['P1', 'P2', 'P3']);
    if (how === 'dropped') expect(writes[2].p_idempotency_key).toBe(writes[1].p_idempotency_key);
  });

  it('a single Save price after a lost answer sends the same request too', async () => {
    onWrite = { 1: () => 'dropped' };
    show();
    await pressAll();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^No answer came back for Weedout, so its price may have been saved\. See what is still on the list\.$/);
    await settled();
    fireEvent.click(screen.getByRole('button', { name: 'Save price: Weedout' }));
    await waitFor(() => expect(left()).toEqual(['Wetter', 'Crop Oil']));
    expect(writes[1].p_idempotency_key).toBe(writes[0].p_idempotency_key);
  });

  it('stops when the job cannot be read between two saves, and says so also when the last read fails', async () => {
    onRead = { 1: () => { throw new TypeError('Failed to fetch'); } };
    show();
    db.loads = false;
    await pressAll();
    expect(await screen.findByRole('alert')).toHaveTextContent('1 of 3 prices saved. Stopped before Wetter, because the job could not be read again. No answer came back. The job could not be read again, so refresh it before going on.');
    expect(products()).toEqual(['P1']);
  });

  it('keeps its message when the job turns out to be invoiced', async () => {
    onRead = { 1: () => { db.view = jobInvoices({ status: 'invoiced' }); db.change = (p) => ({ ...p, status: 'invoiced' }); } };
    show();
    await pressAll();
    expect(await screen.findByText(/^1 of 3 prices saved\. Stopped before Wetter/)).toBeInTheDocument();
    expect(products()).toEqual(['P1']);
  });

  it('sends nothing more once the page was left', async () => {
    const page = show();
    onRead = { 1: () => { page.unmount(); } };
    await pressAll();
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(products()).toEqual(['P1']);
  });

  it('a refusal of the first one says only that', async () => {
    onWrite = { 1: () => { db.edit += 1; } };
    show();
    await pressAll();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Stopped at Weedout: Something on this job changed\. Review it again\.$/);
    await settled();
    expect(products()).toEqual(['P1']);
  });

  it('two quick presses are one run', async () => {
    show();
    const button = await screen.findByRole('button', { name: 'Save all prices' });
    fireEvent.click(button);
    fireEvent.click(button);
    await settled();
    expect(products()).toEqual(['P1', 'P2', 'P3']);
  });
});

describe('a single Save price whose answer was lost', () => {
  const warning = () => screen.queryByText(/^No answer came back, so this may already have gone through/);
  const readAgain = () => act(async () => { await load(); });
  const pressOne = async (how: 'lost' | 'dropped') => {
    onWrite = { 1: () => how };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Save price: Weedout' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer came back, so this may already have gone through.');
  };
  const price = (over: object) => (p: BillPreview): BillPreview => ({ ...p, prices: p.prices.map((x) => (x.product_id === 'P1' ? { ...x, ...over } : x)) });

  it('drops its warning once a fresh read shows that price saved, and sends nothing more', async () => {
    await pressOne('lost');
    await readAgain();
    await waitFor(() => expect(left()).toEqual(['Wetter', 'Crop Oil']));
    expect(warning()).not.toBeInTheDocument();
    expect(writes).toHaveLength(1);
  });

  it('keeps it while a fresh read does not show the price saved, and the same press is the same request', async () => {
    await pressOne('dropped');
    await readAgain();
    await settled();
    expect(warning()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save price: Weedout' }));
    await waitFor(() => expect(left()).toEqual(['Wetter', 'Crop Oil']));
    expect(writes[1].p_idempotency_key).toBe(writes[0].p_idempotency_key);
    expect(warning()).not.toBeInTheDocument();
  });

  it.each<[string, object]>([
    ['another price', { price_cents: 4100 }],
    ['the same figure taken from a quote', { source: 'quote', source_quote_number: 'Q-1' }],
    ['a choice with a reason, which Save price does not give', { pick: { id: 'theirs', reason: 'Agreed', by: 'u2', by_name: 'Olive Office', at: '2026-12-02T15:00:00Z' } }],
  ])('keeps it when what is saved is not what was sent: %s', async (_, over) => {
    await pressOne('dropped');
    db.picks = { P1: 'theirs' };
    db.change = price(over);
    await readAgain();
    await waitFor(() => expect(left()).toEqual(['Wetter', 'Crop Oil']));
    expect(warning()).toBeInTheDocument();
  });

  it('drops it when someone else saved that very price, which leaves nothing to press', async () => {
    await pressOne('dropped');
    db.picks = { P1: 'theirs' };
    db.change = price({ pick: { id: 'theirs', reason: null, by: 'u2', by_name: 'Sam Seller', at: '2026-12-02T15:00:00Z' } });
    await readAgain();
    await waitFor(() => expect(left()).toEqual(['Wetter', 'Crop Oil']));
    expect(warning()).not.toBeInTheDocument();
    expect(writes).toHaveLength(1);
  });

  it('keeps the warning of a lost split choice, also when a fresh read shows it in use', async () => {
    const split = (using: 'field_setup' | 'job_split') => (p: BillPreview): BillPreview => ({ ...p, splits: [{
      field_id: 'F1', field_name: 'North', using, differs: true, can_use_job_split: true, pick_lapsed: false,
      pick: using === 'job_split' ? { id: 'choice-1', reason: null, by: 'u1', by_name: 'Rita Rep', at: '2026-12-02T15:00:00Z' } : null,
      job_split: [{ customer_id: 'C1', name: 'Hill Farm', percent: 100 }],
      field_setup: [{ spray_day: '2026-12-01', customer_id: 'C2', name: 'Lake Farm', product_percent: 100, application_percent: 100 }],
      payer_totals: null, payer_totals_other: null }] });
    db.change = split('field_setup');
    onWrite = { 1: () => 'lost' };
    show();
    fireEvent.click(await screen.findByRole('button', { name: "Use the job's split on North" }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer came back, so this may already have gone through.');
    db.change = split('job_split');
    await readAgain();
    expect(await screen.findByRole('button', { name: 'Use Field Setup on North' })).toBeInTheDocument();
    expect(warning()).toBeInTheDocument();
  });
});
