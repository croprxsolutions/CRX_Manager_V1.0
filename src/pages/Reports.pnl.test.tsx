import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Answer = { data: unknown; error: { message: string } | null };

const H = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; args: Record<string, string> }>,
  answer: null as ((name: string, args: Record<string, string>) => Promise<Answer>) | null,
  auth: { role: 'admin', profile: { id: 'admin-1', role: 'admin' }, deniedPages: [] as string[] },
  capture: vi.fn(),
  toast: vi.fn(),
  phone: false,
}));

vi.mock('../lib/db', () => {
  const builder = (result: () => Promise<Answer>) => {
    const b: Record<string, unknown> = { then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => result().then(ok, no) };
    for (const k of ['select', 'eq', 'order', 'limit', 'is', 'in', 'gte', 'lte', 'not', 'range']) b[k] = () => b;
    return b;
  };
  return {
    supabase: {
      from: () => builder(() => Promise.resolve({ data: [], error: null })),
      rpc: (name: string, args: Record<string, string>) => {
        H.calls.push({ name, args });
        return builder(() => H.answer!(name, args));
      },
    },
    assertRpcResult: <T,>(data: T) => { if (data == null) throw new Error('RPC returned no data'); return data; },
    sanitizeError: (e: unknown) => String(e),
  };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => H.auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../hooks/useIsPhone', () => ({ useIsPhone: () => H.phone, useIsBelowXl: () => H.phone, useIsBelowLg: () => H.phone }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: H.capture } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/csvExport', async (original) => ({ ...(await original<typeof import('../lib/csvExport')>()), exportToCSV: vi.fn() }));
vi.mock('../lib/yearEndSummaryPdf', () => ({ downloadYearEndSummaryPdf: vi.fn(), downloadBatchYearEndSummaries: vi.fn() }));
vi.mock('../components/reports/LogbookReport', () => ({ default: () => null }));
vi.mock('../components/reports/YearEndSummaryDialog', () => ({ default: () => null }));

import Reports from './Reports';
import { readPnlCommissionDetail, sumCents } from '../lib/pnlCommissionDetail';
import { exportToCSV } from '../lib/csvExport';

const share = (cents: number) => Math.round((cents / 150025) * 1000) / 10;
/** A P&L of $1,500.25 billed at a cost of $1,000.10, with this commission. */
const pnl = (cents: number) => [
  { line_item: 'Revenue', amount: 1500.25, pct_of_revenue: 100 },
  { line_item: 'Cost of Goods Sold', amount: 1000.1, pct_of_revenue: 66.7 },
  { line_item: 'Gross Profit', amount: 500.15, pct_of_revenue: 33.3 },
  { line_item: 'Commissions', amount: cents / 100, pct_of_revenue: share(cents) },
  { line_item: 'Net Profit', amount: (50015 - cents) / 100, pct_of_revenue: share(50015 - cents) },
];
const withAmount = (line: string, amount: number, cents = 17102) => pnl(cents).map((r) => (r.line_item === line ? { ...r, amount } : r));
const entry = (kind: 'earned' | 'return', id: string, amount_cents: number, more: Record<string, unknown> = {}) => ({
  kind, id, date: '2027-01-10', rep: 'Rep Example', order_id: 'o-1', order_number: 'ORD-2027-0001', job_id: null, job_number: null,
  invoices: kind === 'earned' ? [{ id: 'i-1', number: 'CS-2027-0001' }] : [], amount_cents, ...more,
});
const detail = (args: Record<string, string>, entries: ReturnType<typeof entry>[], more: Record<string, unknown> = {}) => {
  const sum = (kind: string) => entries.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount_cents, 0);
  const net = sum('earned') + sum('return');
  return { start_date: args.p_start_date, end_date: args.p_end_date, earned_cents: sum('earned'), adjustment_cents: sum('return'), net_cents: net, pnl: pnl(net), entries, ...more };
};
const SALE = [entry('earned', 'c1', 18540), entry('return', '1', -238), entry('return', '2', -1200)];
const ok = (data: unknown): Promise<Answer> => Promise.resolve({ data, error: null });
const asked = () => H.calls.filter((c) => c.name === 'get_pnl_commission_detail');
const serve = (answer: (args: Record<string, string>) => Promise<Answer>, cents: (args: Record<string, string>) => number = () => 17102) => {
  H.answer = (name, args) => (name === 'get_pnl_commission_detail' ? answer(args) : ok(name === 'get_bottom_line_pnl' ? pnl(cents(args)) : []));
};

const setDates = (start: string, end: string) => {
  fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: start } });
  fireEvent.change(screen.getByLabelText('End Date'), { target: { value: end } });
};
const openers = () => screen.getAllByRole('button', { name: /Commissions.*View details/ });
async function showPnl() {
  const view = render(<MemoryRouter><Reports /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Financial' }));
  setDates('2027-01-01', '2027-01-31');
  await waitFor(() => expect(openers()).toHaveLength(2));
  await waitFor(() => expect(openers()[0]).toBeEnabled());
  return view;
}

beforeEach(() => {
  H.calls = []; H.phone = false; H.auth.role = 'admin';
  H.capture.mockReset(); H.toast.mockReset(); vi.mocked(exportToCSV).mockReset();
  serve((args) => ok(detail(args, SALE)));
});
afterEach(cleanup);

describe('reading the commission detail', () => {
  const read = (cents: number, amount: number) => readPnlCommissionDetail(detail({ p_start_date: '2027-01-01', p_end_date: '2027-01-31' },
    cents === 0 ? [] : [entry(cents > 0 ? 'earned' : 'return', 'c1', cents)], { pnl: withAmount('Commissions', amount, cents) }), '2027-01-01', '2027-01-31').netCents;

  it('takes the P&L commission only to the exact cent', () => {
    expect(read(17102, 171.02)).toBe(17102);
    for (const amount of [171.021, 171.019, 171.0249, 171.0199999, 171.03]) expect(() => read(17102, amount)).toThrow(/refused/);
  });

  it('matches every cent of either sign, and large amounts', () => {
    for (let cents = -1200; cents <= 1200; cents += 1) expect(read(cents, cents / 100)).toBe(cents);
    for (const cents of [100_000_001, -98_765_432_109]) expect(read(cents, cents / 100)).toBe(cents);
  });
});

describe('the share of revenue', () => {
  const read = (rows: [number, number][]) => readPnlCommissionDetail({ start_date: '2027-01-01', end_date: '2027-01-31', earned_cents: 0, adjustment_cents: 0, net_cents: 0, entries: [],
    pnl: ['Revenue', 'Cost of Goods Sold', 'Gross Profit', 'Commissions', 'Net Profit'].map((line_item, i) => ({ line_item, amount: rows[i][0], pct_of_revenue: rows[i][1] })) }, '2027-01-01', '2027-01-31');

  it('is taken as the database rounds it, with and without revenue', () => {
    for (const rows of [
      [[0, 100], [0, 0], [0, 0], [0, 0], [0, 0]],
      [[-5, 100], [1, 0], [-6, 0], [0, 0], [-6, 0]],
      [[20, 100], [0.01, 0.1], [19.99, 100], [0, 0], [19.99, 100]],  // halves: 0.05 and 99.95
      [[0.03, 100], [0.01, 33.3], [0.02, 66.7], [0, 0], [0.02, 66.7]],
    ] as [number, number][][]) expect(read(rows).pnl).toHaveLength(5);
  });
});

describe('adding up the commission detail', () => {
  it('is exact when the parts are larger than a number can add', () => {
    const big = Number.MAX_SAFE_INTEGER;
    const entries = [entry('return', '1', big), entry('return', '2', 3), entry('return', '3', -big), entry('return', '4', 9)];
    const answer = detail({ p_start_date: '2027-01-01', p_end_date: '2027-01-31' }, [], { adjustment_cents: 12, net_cents: 12, pnl: pnl(12), entries });
    const read = readPnlCommissionDetail(answer, '2027-01-01', '2027-01-31');
    expect(read.netCents).toBe(12);
    expect(sumCents(read.entries.slice(0, 2))).toBe(BigInt(big) + 3n);
  });
});

describe('a day in the commission detail', () => {
  const read = (date: string) => readPnlCommissionDetail(detail({ p_start_date: '2026-12-01', p_end_date: '2028-12-31' },
    [entry('earned', 'c1', 1900, { date })]), '2026-12-01', '2028-12-31').entries[0].date;

  it('may be in a range that ends past the year 9999', () => {
    const args = { p_start_date: '2027-01-01', p_end_date: '10000-12-31' };
    expect(readPnlCommissionDetail(detail(args, SALE), args.p_start_date, args.p_end_date).entries).toHaveLength(3);
    expect(() => readPnlCommissionDetail(detail(args, [entry('earned', 'c1', 1, { date: '2026-12-31' })]), args.p_start_date, args.p_end_date)).toThrow(/outside the dates/);
  });

  it('has to exist', () => {
    for (const day of ['2026-12-31', '2027-01-01', '2028-02-29']) expect(read(day)).toBe(day);
    for (const day of ['2026-12-32', '2027-02-29', '2027-02-30', '2027-04-31', '2027-13-01', '2027-00-10', '2027-1-1']) expect(() => read(day)).toThrow(/refused/);
  });
});

describe('P&L', () => {
  it('shows the cents of every figure, on the cards and in the table, and exports what it always did', async () => {
    await showPnl();
    for (const text of ['$1,500.25', '$1,000.10', '$500.15', '$171.02', '$329.13']) expect(screen.getAllByText(text)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const [rows, cols, file] = vi.mocked(exportToCSV).mock.calls[0];
    expect(rows).toEqual(pnl(17102));
    expect(file).toBe('bottom_line_pnl');
    expect(cols.map((c) => [c.header, c.format?.((rows[1] as Record<string, unknown>)[c.key as string], rows[1]) ?? null]))
      .toEqual([['Line Item', null], ['Amount', '$1000.10'], ['% of Revenue', '66.7%']]);
  });

  it('shows a loss and a commission given back with their minus', async () => {
    H.answer = (name) => ok(name === 'get_bottom_line_pnl' ? [{ line_item: 'Commissions', amount: -80, pct_of_revenue: 0 }, { line_item: 'Net Profit', amount: -0.05, pct_of_revenue: 0 }] : []);
    await showPnl();
    expect(screen.getAllByText('-$80.00')).toHaveLength(2);
    expect(screen.getAllByText('-$0.05')).toHaveLength(2);
  });

  it.each([0, 1])('opens the commission detail for the same dates from opener %i, and gives focus back', async (which) => {
    await showPnl();
    openers()[which].focus();
    fireEvent.click(openers()[which]);
    const dialog = await screen.findByRole('dialog', { name: 'Commissions' });
    expect(within(dialog).getByText('Jan 1, 2027 to Jan 31, 2027')).toBeInTheDocument();
    await within(dialog).findByText('Commissions earned');
    expect(asked().map((c) => c.args)).toEqual([{ p_start_date: '2027-01-01', p_end_date: '2027-01-31' }]);
    const tile = (label: string) => within(dialog).getByText(label).parentElement!;
    expect(tile('Commissions earned')).toHaveTextContent('$185.40');
    expect(tile('Return adjustments')).toHaveTextContent('-$14.38');
    expect(tile('Net commission')).toHaveTextContent('$171.02');
    const rows = within(dialog).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      'Jan 10, 2027Rep ExampleEarnedORD-2027-0001 (opens in a new tab)CS-2027-0001 (opens in a new tab)$185.40',
      'Jan 10, 2027Rep ExampleTaken backORD-2027-0001 (opens in a new tab)--$2.38',
      'Jan 10, 2027Rep ExampleTaken backORD-2027-0001 (opens in a new tab)--$12.00',
    ]);
    expect(within(rows[0]).getByRole('link', { name: /CS-2027-0001/ })).toHaveAttribute('href', '/invoices/i-1');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(openers()[which]).toHaveFocus();
  });

  it('lists a credit given back beside the one it undoes, a field job, and an entry with no rep', async () => {
    serve((args) => ok(detail(args, [entry('return', '1', -1200), entry('return', '2', 1200, { rep: null }),
      entry('earned', 'j', 3000, { order_id: null, order_number: null, job_id: 'j-1', job_number: 'JOB-2027-0001', invoices: [{ id: 'f-1', number: 'INV-2027-0001' }] })])), () => 3000);
    await showPnl();
    fireEvent.click(openers()[0]);
    expect(await screen.findByText('-$12.00 taken back, $12.00 given back')).toBeInTheDocument();
    expect(screen.getByText('Given back')).toBeInTheDocument();
    expect(screen.getByText('Rep unavailable')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /JOB-2027-0001/ })).toHaveAttribute('href', '/jobs/j-1');
    expect(screen.getByRole('link', { name: /INV-2027-0001/ })).toHaveAttribute('href', '/field-invoices/f-1');
  });

  it('says there was no activity', async () => {
    serve((args) => ok(detail(args, [])), () => 0);
    await showPnl();
    fireEvent.click(openers()[0]);
    expect(await screen.findByText('No commission activity in these dates')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getAllByText('$0.00')).toHaveLength(3);
  });

  it('shows no amounts after a failure, and loads on Try again', async () => {
    let fail = true;
    serve((args) => (fail ? Promise.resolve({ data: null, error: { message: 'PNL_COMMISSION_DETAIL_MISMATCH' } }) : ok(detail(args, SALE))));
    await showPnl();
    fireEvent.click(openers()[0]);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('The commission detail could not be loaded')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('$');
    expect(screen.getAllByText('$171.02')).toHaveLength(2);  // the P&L behind it stays
    expect(H.capture).toHaveBeenCalledTimes(1);
    fail = false;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });  // while it loads, only Close can take focus
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    expect(await within(dialog).findByText('Net commission')).toBeInTheDocument();
  });

  it.each([
    ['other dates', { start_date: '2026-12-01' }],
    ['a total that is not the entries', { earned_cents: 18541, net_cents: 17103 }],
    ['offsetting wrong parts', { earned_cents: 18530, adjustment_cents: -1428 }],
    ['a P&L with another commission', { pnl: pnl(17103) }],
    ['a part of a cent above the P&L commission', { pnl: withAmount('Commissions', 171.021) }],
    ['a part of a cent below the P&L commission', { pnl: withAmount('Commissions', 171.0199) }],
    ['a part of a cent in another P&L line', { pnl: withAmount('Revenue', 1500.255) }],
    ['a P&L commission of the other sign', { pnl: withAmount('Commissions', -171.02) }],
    ['no P&L', { pnl: null }],
    ['a net profit a cent off its P&L', { pnl: withAmount('Net Profit', 329.14) }],
    ['a gross profit a cent off its P&L', { pnl: withAmount('Gross Profit', 500.16) }],
    ['a revenue a cent off its P&L', { pnl: withAmount('Revenue', 1500.26) }],
    ['only the commission line of the P&L', { pnl: [pnl(17102)[3]] }],
    ['a P&L line missing', { pnl: pnl(17102).slice(0, 4) }],
    ['a P&L line twice', { pnl: [...pnl(17102).slice(0, 4), pnl(17102)[0]] }],
    ['a P&L line too many', { pnl: [...pnl(17102), { line_item: 'Other', amount: 1, pct_of_revenue: 0 }] }],
    ['an entry twice', { entries: [SALE[0], SALE[1], SALE[1], entry('return', '3', -962)] }],
    ['an entry outside the dates', { entries: [{ ...SALE[0], date: '2027-02-01' }, SALE[1], SALE[2]] }],
    ['a part of a cent', { entries: [{ ...SALE[0], amount_cents: 18540.5 }, SALE[1], SALE[2]] }],
    ['an unknown kind', { entries: [{ ...SALE[0], kind: 'bonus' }, SALE[1], SALE[2]] }],
    ['no entries list', { entries: null }],
    ['an entry of nothing', { entries: [...SALE, entry('return', '3', 0)] }],
    ['a sale that earned less than nothing', { entries: [entry('earned', 'c1', 18541), entry('earned', 'c2', -1), SALE[1], SALE[2]] }],
    ['a sale with no invoice', { entries: [{ ...SALE[0], invoices: [] }, SALE[1], SALE[2]] }],
    ['an invoice with no id', { entries: [{ ...SALE[0], invoices: [{ id: '', number: 'CS-2027-0001' }] }, SALE[1], SALE[2]] }],
    ['a wrong share of revenue', { pnl: pnl(17102).map((r) => (r.line_item === 'Commissions' ? { ...r, pct_of_revenue: 11.5 } : r)) }],
    ['a return with an invoice', { entries: [SALE[0], { ...SALE[1], invoices: [{ id: 'i-1', number: 'CS-2027-0001' }] }, SALE[2]] }],
  ])('refuses an answer with %s', async (_what, wrong) => {
    serve((args) => ok(detail(args, SALE, wrong)));
    await showPnl();
    fireEvent.click(openers()[0]);
    expect(await screen.findByText('The commission detail could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).not.toHaveTextContent('$');
    // the P&L on the page is left as it was, every line of it
    for (const text of ['$1,500.25', '$1,000.10', '$500.15', '$171.02', '$329.13']) expect(screen.getAllByText(text)).toHaveLength(2);
  });

  it('updates the P&L behind it, and says so, when a return was credited in between', async () => {
    serve((args) => ok(detail(args, [...SALE, entry('return', '3', -1736)])));
    await showPnl();
    openers()[1].focus();
    fireEvent.click(openers()[1]);
    expect(await screen.findByText(/The P&L has been updated to match/)).toBeInTheDocument();
    expect(screen.queryByText('$171.02')).not.toBeInTheDocument();
    expect(screen.getAllByText('$153.66').length).toBeGreaterThanOrEqual(3);
    expect(asked()).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(openers()[1]).toHaveFocus();
  });

  it.each(['older figures', 'an error'])('keeps the P&L of the detail when a refresh begun before it ends with %s', async (late) => {
    const view = await showPnl();
    let finish: (v: Answer) => void = () => {};
    H.answer = (name, args) => (name === 'get_bottom_line_pnl' ? new Promise((done) => { finish = done; })
      : ok(name === 'get_pnl_commission_detail' ? detail(args, [...SALE, entry('return', '3', -1736)]) : []));
    // the detail is asked for, then the sign-in refreshes and the page reloads its P&L
    fireEvent.click(openers()[0]);
    const before = H.calls.length;
    H.auth.profile = { ...H.auth.profile };
    H.toast = vi.fn();
    view.rerender(<MemoryRouter><Reports /></MemoryRouter>);
    await waitFor(() => expect(H.calls.slice(before).some((c) => c.name === 'get_bottom_line_pnl')).toBe(true));
    expect(await screen.findByText('Net commission')).toBeInTheDocument();
    await act(async () => finish(late === 'an error' ? { data: null, error: { message: 'offline' } } : { data: pnl(17102), error: null }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(openers()[0]).toBeEnabled());
    expect(screen.getAllByText('$153.66')).toHaveLength(2);
    expect(screen.queryByText('$171.02')).not.toBeInTheDocument();
  });

  it('reads the detail again when the page reads newer figures while it is open', async () => {
    let entries = SALE;
    serve((args) => ok(detail(args, entries)), () => entries.reduce((s, e) => s + e.amount_cents, 0));
    const view = await showPnl();
    fireEvent.click(openers()[0]);
    const dialog = await screen.findByRole('dialog');
    (await within(dialog).findByRole('link', { name: /CS-2027-0001/ })).focus();
    entries = [...SALE, entry('return', '3', -1736)];
    H.auth.profile = { ...H.auth.profile };
    H.toast = vi.fn();
    view.rerender(<MemoryRouter><Reports /></MemoryRouter>);
    expect(await within(dialog).findByText(/The P&L has been updated to match/)).toBeInTheDocument();
    expect(within(dialog).getByText('Net commission').parentElement).toHaveTextContent('$153.66');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(asked()).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getAllByText('$153.66')).toHaveLength(2);
  });

  it('ignores an answer that arrives after closing', async () => {
    let release: (v: Answer) => void = () => {};
    let args: Record<string, string> = {};
    serve((a) => { args = a; return new Promise((done) => { release = done; }); });
    await showPnl();
    fireEvent.click(openers()[0]);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => release({ data: detail(args, [...SALE, entry('return', '3', -1736)]), error: null }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getAllByText('$171.02')).toHaveLength(2);
  });

  it('never shows, opens or exports one period\'s figures under other dates', async () => {
    const waiting: Array<() => void> = [];
    let hold = false;
    H.answer = (name, args) => {
      if (name !== 'get_bottom_line_pnl') return ok(name === 'get_pnl_commission_detail' ? detail(args, SALE) : []);
      const answer = { data: pnl(args.p_start_date === '2027-01-01' ? 17102 : 5000), error: null };
      return hold ? new Promise((done) => waiting.push(() => done(answer))) : Promise.resolve(answer);
    };
    await showPnl();
    hold = true;
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2027-01-15' } });
    expect(screen.queryByText('$171.02')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /View details/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    // the first change answers after the second one
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2027-01-01' } });
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => { for (const go of waiting.reverse()) go(); });
    await waitFor(() => expect(openers()[0]).toBeEnabled());
    expect(screen.getAllByText('$171.02')).toHaveLength(2);
    expect(screen.queryByText('$50.00')).not.toBeInTheDocument();
  });

  it('names the year that was asked for, however early', async () => {
    await showPnl();
    setDates('0027-01-01', '0027-01-31');
    serve((args) => ok(detail(args, [])), () => 0);
    await waitFor(() => expect(openers()[0]).toBeEnabled());
    fireEvent.click(openers()[0]);
    expect(await screen.findByText('Jan 1, 27 to Jan 31, 27')).toBeInTheDocument();
  });

  it('offers Try again when the P&L itself fails', async () => {
    let fail = true;
    H.answer = (name) => (name !== 'get_bottom_line_pnl' ? ok([]) : fail ? Promise.resolve({ data: null, error: { message: 'offline' } }) : ok(pnl(17102)));
    render(<MemoryRouter><Reports /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Financial' }));
    setDates('2027-01-01', '2027-01-31');
    const again = await screen.findByRole('button', { name: 'Try again' });
    await waitFor(() => expect(again).toBeEnabled());
    expect(screen.queryByRole('button', { name: /View details/ })).not.toBeInTheDocument();
    fail = false;
    fireEvent.click(again);
    expect(await screen.findAllByText('$171.02')).toHaveLength(2);
  });

  it('closes, and asks for nothing more, when the admin loses the role', async () => {
    const view = await showPnl();
    fireEvent.click(openers()[0]);
    await screen.findByText('Net commission');
    H.auth.role = 'sales_rep';
    view.rerender(<MemoryRouter><Reports /></MemoryRouter>);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('$171.02')).not.toBeInTheDocument();
    expect(asked()).toHaveLength(1);
  });

  it('searches every entry, and never hides that there are more', async () => {
    const many = Array.from({ length: 250 }, (_, n) => entry('earned', `c${n}`, 100, { rep: n === 249 ? 'Last Rep' : 'Rep Example' }));
    serve((args) => ok(detail(args, many)), () => 25000);
    await showPnl();
    fireEvent.click(openers()[0]);
    expect(await screen.findByText(/Showing 200 of 250 entries/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search rep, order, job or invoice'), { target: { value: 'last rep' } });
    expect(screen.getByText('Last Rep')).toBeInTheDocument();
    expect(screen.getByText(/1 matching entry, net/)).toHaveTextContent('$1.00');
    fireEvent.change(screen.getByLabelText('Search rep, order, job or invoice'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(within(screen.getByRole('dialog')).getAllByRole('row')).toHaveLength(251);
    // the button is gone: focus is on the count, and Tab from there stays in the window
    expect(screen.getByText(/Showing 250 of 250 entries/)).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('lists the P&L on a phone, and opens the detail from its Commissions line', async () => {
    H.phone = true;
    await showPnl();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem').slice(-5).map((li) => li.textContent)).toEqual([
      'Revenue$1,500.25100.0% of revenue', 'Cost of Goods Sold$1,000.1066.7% of revenue', 'Gross Profit$500.1533.3% of revenue',
      'CommissionsView details$171.0211.4% of revenue', 'Net Profit$329.1321.9% of revenue']);
    fireEvent.click(openers()[1]);
    expect(await within(await screen.findByRole('dialog')).findByText('Net commission')).toBeInTheDocument();
  });

  it('gives focus to the Commissions card when the row that opened the detail went with a change of width', async () => {
    H.phone = true;
    const view = await showPnl();
    openers()[1].focus();
    fireEvent.click(openers()[1]);
    await screen.findByText('Net commission');
    const dialog = screen.getByRole('dialog');
    within(dialog).getByRole('link', { name: /CS-2027-0001/ }).focus();
    H.phone = false;
    H.auth.profile = { ...H.auth.profile };
    view.rerender(<MemoryRouter><Reports /></MemoryRouter>);
    await waitFor(() => expect(document.querySelectorAll('button[aria-haspopup="dialog"]:enabled')).toHaveLength(2));
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(openers()[0]).toHaveFocus();
  });

  it('lists the entries as cards on a phone', async () => {
    H.phone = true;
    await showPnl();
    fireEvent.click(openers()[0]);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Net commission');
    expect(within(dialog).queryByRole('table')).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole('listitem')[1]).toHaveTextContent(/Rep Example-\$2\.38Taken back Jan 10, 2027ORD-2027-0001/);
  });
});
