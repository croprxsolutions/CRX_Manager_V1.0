// T1.4: the Price Mismatches report, on the digest's seven fake sample rows.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { NOT_ASKED_ROW, possible, PRICE_MISMATCH_SAMPLE, CANT_TELL_ROWS, uncountedRow } from '../../test-utils/priceMismatchSample';
import type { PriceMismatchRow } from '../../lib/priceMismatchReport';

const M = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), csv: vi.fn(), belowLg: { value: false }, hold: false, result: { data: [] as unknown, error: null as unknown } }));

function chain(result: () => { data: unknown; error: unknown; count?: number }) {
  const self: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'range', 'abortSignal']) self[m] = () => self;
  self.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => (M.hold ? new Promise(() => {}) : Promise.resolve(result())).then(ok, bad);
  return self;
}
vi.mock('../../lib/db', () => ({
  supabase: {
    rpc: (...args: unknown[]) => { M.rpc(...args); return chain(() => ({ ...M.result, count: Array.isArray(M.result.data) ? M.result.data.length : 0 })); },
    from: (table: string) => { M.from(table); return chain(() => ({ data: [{ id: 'rep-1', full_name: 'Casey (test)' }], error: null })); },
  },
  assertRpcResult: (d: unknown) => d,
}));
vi.mock('../../lib/csvExport', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), exportToCSV: M.csv }));
vi.mock('../../hooks/useIsPhone', () => ({ useIsBelowLg: () => M.belowLg.value, useIsPhone: () => M.belowLg.value, useIsBelowXl: () => M.belowLg.value }));
// The kit DatePicker takes no typed keystrokes in jsdom; a plain field stands in (as Reports.paging.test.tsx).
vi.mock('../ui/DatePicker', () => ({
  default: ({ 'aria-label': name, value, onChange }: { 'aria-label': string; value: string | null; onChange: (v: string | null) => void }) => (
    <input aria-label={name} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} />
  ),
}));
vi.mock('../../lib/dateUtils', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), todayInBusinessTz: () => '2026-12-24' }));

import PriceMismatchReport from './PriceMismatchReport';

const show = () => render(<MemoryRouter><PriceMismatchReport /></MemoryRouter>);
const totalRow = () => within(screen.getByRole('table')).getAllByRole('row').at(-1)!;
const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1, -1);

describe('PriceMismatchReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    M.belowLg.value = false;
    M.hold = false;
    M.result = { data: PRICE_MISMATCH_SAMPLE, error: null };
  });

  it('asks for this month, and the strip and total equal the rows', async () => {
    show();
    const summary = await screen.findByLabelText('Summary');
    expect(M.rpc).toHaveBeenCalledWith('get_price_mismatch_report', { p_from: '2026-12-01', p_to: '2026-12-31', p_rep_id: undefined }, { count: 'exact' });
    expect(summary).toHaveTextContent('Charged under quote: $172.50');
    expect(summary).toHaveTextContent('No reason given: 2 of 7 lines');
    expect(summary).toHaveTextContent('Over quote $64.50 · net −$108.00');
    expect(totalRow()).toHaveTextContent('Total · 7 lines');
    expect(totalRow()).toHaveTextContent('−$108.00');
    expect(bodyRows()).toHaveLength(7);
    expect(bodyRows()[0]).toHaveTextContent('Clethodim 2EC');
    expect(bodyRows()[0]).toHaveTextContent('−$1.25/gal');
    expect(bodyRows()[0]).toHaveTextContent('−$62.50 on the line');
    expect(within(bodyRows()[0]).getByRole('link', { name: 'Invoice INV-2210' })).toHaveAttribute('href', '/invoices/i');
    expect(within(bodyRows()[2]).getByRole('link', { name: 'Invoice INV-5027' })).toBeInTheDocument();
    expect(within(bodyRows()[1]).getByText('No reason given')).toBeInTheDocument();
  });

  it('"Only no reason given" keeps the two blank lines; the strip still counts the whole range', async () => {
    show();
    await screen.findByLabelText('Summary');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only no reason given' }));
    expect(bodyRows().map((r) => within(r).getAllByRole('cell')[2].textContent)).toEqual([expect.stringContaining('Atrazine 4L'), expect.stringContaining('Dicamba DGA 4')]);
    expect(totalRow()).toHaveTextContent('Total · 2 lines');
    expect(screen.getByLabelText('Summary')).toHaveTextContent('2 of 7 lines');
  });

  it.each([['table', false], ['cards', true]])('%s: a line nobody was asked about says "Not asked", outside the count and the filter', async (_name, cards) => {
    M.belowLg.value = cards;
    M.result = { data: [NOT_ASKED_ROW, ...PRICE_MISMATCH_SAMPLE], error: null };
    show();
    expect(await screen.findByLabelText('Summary')).toHaveTextContent('No reason given: 2 of 8 lines');
    const lines = () => (cards ? screen.getAllByRole('listitem') : bodyRows());
    expect(lines()[0]).toHaveTextContent('Metribuzin 75');
    expect(within(lines()[0]).getByText('Not asked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only no reason given' }));
    expect(lines()).toHaveLength(2);
    expect(screen.queryByText('Not asked')).toBeNull();
  });

  it('"Only no reason given" with only a line nobody was asked about: the empty state does not claim it has a reason', async () => {
    M.result = { data: [NOT_ASKED_ROW], error: null };
    show();
    await screen.findByLabelText('Summary');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only no reason given' }));
    expect(screen.getByText('No line in this range is marked "No reason given".')).toBeInTheDocument();
    expect(screen.queryByText('No price mismatches')).toBeNull();
  });

  it('sorts by Charged vs quote', async () => {
    show();
    await screen.findByLabelText('Summary');
    fireEvent.click(screen.getByRole('button', { name: /Charged vs quote/ }));
    await waitFor(() => expect(bodyRows()[0]).toHaveTextContent('Clethodim 2EC'));
    expect(bodyRows()[6]).toHaveTextContent('Mesotrione 4SC');
  });

  it('Last month and a rep ask again with those dates and that rep', async () => {
    show();
    await screen.findByLabelText('Summary');
    fireEvent.click(screen.getByRole('button', { name: 'Last month' }));
    await waitFor(() => expect(M.rpc).toHaveBeenLastCalledWith('get_price_mismatch_report', { p_from: '2026-11-01', p_to: '2026-11-30', p_rep_id: undefined }, { count: 'exact' }));
    expect(M.from).toHaveBeenCalledWith('profile_public_view');
  });

  it('back to an earlier range while the next one still loads: nothing old is shown or exported until the new read lands', async () => {
    show();
    await screen.findByLabelText('Summary');
    M.hold = true;
    fireEvent.click(screen.getByRole('button', { name: 'Last month' }));
    fireEvent.click(screen.getByRole('button', { name: 'This month' }));
    expect(screen.queryByLabelText('Summary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    M.hold = false;
  });

  it('no rows: the empty state names the range', async () => {
    M.result = { data: [], error: null };
    show();
    expect(await screen.findByRole('heading', { name: 'No price mismatches' })).toBeInTheDocument();
    expect(screen.getByText("No mismatches found in Dec 1 – Dec 31, 2026. Only lines with a quoted price on record are compared. Orders priced before this report was added aren't checked.")).toBeInTheDocument();
    expect(screen.queryByLabelText('Summary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  });

  it('a failed read shows as failed, never as empty', async () => {
    M.result = { data: null, error: { message: 'denied' } };
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Price mismatches could not be loaded');
    expect(screen.queryByText('No price mismatches')).toBeNull();
  });

  it('below 1024 px: cards, newest first', async () => {
    M.belowLg.value = true;
    show();
    await screen.findByLabelText('Summary');
    expect(screen.queryByRole('table')).toBeNull();
    const cards = screen.getAllByRole('listitem');
    expect(cards).toHaveLength(7);
    expect(cards[0]).toHaveTextContent('Clethodim 2EC');
    expect(cards[6]).toHaveTextContent('S-metolachlor 7.6');
  });

  it('Export CSV sends the rows shown with the named columns', async () => {
    show();
    await screen.findByLabelText('Summary');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const [rows, columns, name] = M.csv.mock.calls[0];
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({ document: 'Invoice INV-2210', diff_line: '-62.50' });
    expect(columns.map((c: { header: string }) => c.header)[12]).toBe('Reason');
    expect(name).toBe('price_mismatches');
  });

  it('I6: board layout at 1024+: amber strip, coloured differences, hidden caption, total row in the table, From/To shown', async () => {
    show();
    const summary = await screen.findByLabelText('Summary');
    expect(summary).toHaveClass('bg-[#fffbeb]', 'border-[#fde68a]', 'text-[#78350f]');
    expect(within(bodyRows()[0]).getByText('−$1.25/gal')).toHaveClass('text-[#92400e]');
    expect(within(bodyRows()[1]).getByText('+$0.25/gal')).toHaveClass('text-[#2e2e2e]');
    const table = screen.getByRole('table', { name: 'Price mismatches, Dec 1 to Dec 31, 2026, all reps' });
    expect(table.querySelector('caption')).toHaveClass('sr-only');
    const total = within(table).getAllByRole('row').at(-1)!;
    expect(total.closest('tfoot')).not.toBeNull();
    const cells = within(total).getAllByRole('cell');
    expect(cells.map((c) => c.getAttribute('colspan'))).toEqual(['5', null, null, null]);
    expect(cells[0]).toHaveTextContent('Total · 7 lines');
    expect(cells[1]).toHaveTextContent('−$108.00');
    expect(screen.getByRole('textbox', { name: 'From' })).toHaveValue('2026-12-01');
    expect(screen.getByRole('textbox', { name: 'To' })).toHaveValue('2026-12-31');
    expect(screen.getByRole('heading', { level: 2, name: 'Price Mismatches' })).toHaveClass('lg:hidden');
    expect(screen.getByRole('button', { name: 'Export CSV' })).toHaveClass('w-full');
  });

  it('I6: editing a date picks Custom and asks for that range; From after To is a date error, not the empty state', async () => {
    show();
    await screen.findByLabelText('Summary');
    fireEvent.change(screen.getByRole('textbox', { name: 'From' }), { target: { value: '2026-12-10' } });
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(M.rpc).toHaveBeenLastCalledWith('get_price_mismatch_report', { p_from: '2026-12-10', p_to: '2026-12-31', p_rep_id: undefined }, { count: 'exact' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'From' }), { target: { value: '2027-01-05' } });
    expect(await screen.findByText('The From date is after the To date.')).toBeInTheDocument();
    expect(screen.queryByText('No price mismatches')).toBeNull();
  });

  it('a cleared date asks for both dates: no empty state, Export off, no read', async () => {
    show();
    await screen.findByLabelText('Summary');
    const reads = M.rpc.mock.calls.length;
    fireEvent.change(screen.getByRole('textbox', { name: 'To' }), { target: { value: '' } });
    expect(await screen.findByText('Pick both dates.')).toBeInTheDocument();
    expect(screen.queryByText('No price mismatches')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    expect(M.rpc.mock.calls.length).toBe(reads);
  });

  it('the help line names the sort only where the table can sort (1024+)', async () => {
    show();
    await screen.findByLabelText('Summary');
    expect(screen.getByText(/sort by Charged vs quote or Who/)).toBeInTheDocument();
    expect(screen.getByText(/can't tell the quoted price\. Read only\./)).toBeInTheDocument();
    cleanup();
    M.belowLg.value = true;
    show();
    await screen.findByLabelText('Summary');
    expect(screen.queryByText(/sort by/)).toBeNull();
    expect(screen.getByText(/Read only\. Newest first\. A minus means charged less than quoted\./)).toBeInTheDocument();
  });

  it('I6/M6: below 1024 the cards are one column, as drawn, and a missing quote number never reads "on ,"', async () => {
    M.belowLg.value = true;
    M.result = { data: [{ ...PRICE_MISMATCH_SAMPLE[0], quote_number: null } as PriceMismatchRow, ...PRICE_MISMATCH_SAMPLE.slice(1)], error: null };
    show();
    await screen.findByLabelText('Summary');
    const list = screen.getAllByRole('list').find((l) => l.tagName === 'UL')!;
    expect(list.className).not.toMatch(/grid-cols-2/);
    const [first, second] = screen.getAllByRole('listitem');
    expect(first).toHaveTextContent('Quoted $8.50 · charged $7.25 · 50 gal');
    expect(first).not.toHaveTextContent(/on ,|on ·/);
    expect(second).toHaveTextContent('Quoted $5.20 on Q-1042 · charged $5.45 · 60 gal');
    expect(within(first).getByText('−$62.50')).toHaveClass('text-[#92400e]');
    expect(within(second).getByText('+$15.00')).toHaveClass('text-[#2e2e2e]');
    expect(first).toHaveTextContent('Dec 22 · Casey (test)');
  });

  describe('lines whose quoted price is not known', () => {
    const board = [CANT_TELL_ROWS[0], ...PRICE_MISMATCH_SAMPLE.slice(0, 3), CANT_TELL_ROWS[1], ...PRICE_MISMATCH_SAMPLE.slice(3)];
    const uncounted = "2 lines are not counted: can't tell which price the customer got.";

    it('a price in another unit says its unit in the table, which can break before "per"', async () => {
      M.result = { data: [uncountedRow({ possible_prices: [
        possible({ price_cents: 125000, unit_size: '2.5 gal', same_unit: false }),
        possible({ price_cents: 1000 }),
      ] })], error: null };
      show();
      await screen.findByLabelText('Summary');
      const cell = within(bodyRows()[0]).getAllByRole('cell')[3];
      expect(cell).toHaveTextContent("Can't tellQ-1042: $1,250.00 per 2.5 gal, sent$10.00, sent");
      expect(within(cell).getByText('Q-1042: $1,250.00')).toHaveClass('whitespace-nowrap');
      expect(within(cell).getByText('per 2.5 gal,')).toHaveClass('whitespace-nowrap');
    });

    it('the table lists them with every price, outside the totals', async () => {
      M.result = { data: board, error: null };
      show();
      const summary = await screen.findByLabelText('Summary');
      expect(summary).toHaveTextContent('Charged under quote: $172.50');
      expect(summary).toHaveTextContent('No reason given: 2 of 7 lines');
      expect(screen.getByText(uncounted)).toBeInTheDocument();
      expect(totalRow()).toHaveTextContent('Total · 7 lines (2 more not counted)');
      expect(totalRow()).toHaveTextContent('−$108.00');
      const cells = within(bodyRows()[0]).getAllByRole('cell');
      expect(cells[3]).toHaveTextContent("Can't tellQ-1042: $1,225.00, sent$1,250.00, email failed, then sentQ-1050: $1,234.56, sent");
      expect(within(cells[3]).getByText('Q-1042: $1,225.00,')).toHaveClass('whitespace-nowrap');
      expect(cells[5]).toHaveTextContent("Can't tellnot counted");
      expect(cells[7]).toHaveTextContent('Damaged jugs, 2 cases');
      expect(within(bodyRows()[4]).getAllByRole('cell')[7]).toHaveTextContent('Not asked');
      expect(screen.getByText(/and lines where CRX can't tell the quoted price\./)).toBeInTheDocument();
    });

    it('"Only no reason given" leaves them out; sorting by the difference puts them last both ways', async () => {
      M.result = { data: board, error: null };
      show();
      await screen.findByLabelText('Summary');
      const sort = () => fireEvent.click(screen.getByRole('button', { name: /Charged vs quote/ }));
      for (let i = 0; i < 2; i++) {
        sort();
        await waitFor(() => expect(bodyRows().slice(-2).every((r) => r.textContent?.includes('not counted'))).toBe(true));
      }
      fireEvent.click(screen.getByRole('checkbox', { name: 'Only no reason given' }));
      expect(bodyRows()).toHaveLength(2);
      expect(totalRow()).toHaveTextContent('Total · 2 lines');
      expect(totalRow()).not.toHaveTextContent('not counted');
    });

    it('a range with only such lines is not shown as empty', async () => {
      M.result = { data: CANT_TELL_ROWS, error: null };
      show();
      expect(await screen.findByText(uncounted)).toBeInTheDocument();
      expect(bodyRows()).toHaveLength(2);
      expect(screen.queryByText('No price mismatches')).toBeNull();
      expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
    });

    it('below 1024 px: the card says so and lists the prices with their dates', async () => {
      M.belowLg.value = true;
      M.result = { data: board, error: null };
      show();
      await screen.findByLabelText('Summary');
      const card = screen.getByRole('link', { name: 'Invoice INV-5034' }).closest('li')!;
      expect(card).toHaveTextContent("Can't tellnot counted");
      expect(card).toHaveTextContent('Q-1042: $1,225.00 Dec 27, sent $1,250.00 Dec 28, email failed, then sent');
      expect(card).toHaveTextContent('Charged $1,234.56 · 2 gal');
      expect(card).not.toHaveTextContent('Quoted');
      expect(screen.getByRole('link', { name: 'Invoice INV-5024' }).closest('li')!).toHaveTextContent('Not asked');
    });
  });
});
