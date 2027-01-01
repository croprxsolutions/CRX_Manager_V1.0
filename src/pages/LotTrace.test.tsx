/**
 * LotTrace.test.tsx — B1 Lot Capture & Trace (2026-06-22)
 *
 * Mock-only proof of the recall lookup page (the lotRpc shim is mocked). The
 * get_lot_application_trace RPC is in the parked migration, so the live walkthrough
 * moves to post-apply; this pins the page's contract: it traces the entered lot,
 * renders the result rows, shows an empty state for no matches, surfaces errors,
 * and refuses a blank search.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
import LotTrace from './LotTrace';

const { mockTraceLot, mockToast, mockFrom } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockTraceLot: vi.fn(),
  mockToast: vi.fn(),
}));

vi.mock('../lib/lotRpc', () => ({ traceLot: mockTraceLot }));
vi.mock('../lib/db', () => ({ supabase: { from: mockFrom }, sanitizeError: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const ROW = {
  application_record_id: 'r1',
  record_number: 'AR-1001',
  product_id: 'p1',
  product_name: 'Herbicide A',
  lot_number: 'LOT-9',
  quantity_from_lot: null,
  unit: null,
  application_date: '2026-05-01',
  customer_id: 'c1',
  customer_name: 'Farm Alpha',
  applicator_id: 'a1',
  applicator_name: 'Joe Driver',
  field_names: 'North 40',
  invoice_id: 'inv-1',
  source_receiving_record_id: 'rcv-1',
};

const field = (farm: string, name: string | null) => ({ field_name: 'North 40', customer_id: farm, customer: name ? { farm_name: name } : null });
const record = (id: string, ...fields: Array<ReturnType<typeof field> | null>) => ({ id, field: fields[0], application_record_fields: fields.map((one, at) => ({ id: `${id}-${at}`, sort_order: at, field: one })) });
const own = field('c1', 'Farm Alpha');

beforeEach(() => {
  vi.clearAllMocks();
  mockFrom.mockImplementation(() => buildInMemoryQuery([record('r1', own), record('r2', own)]));
});

describe('LotTrace', () => {
  it('traces the entered lot and renders the result rows', async () => {
    mockTraceLot.mockResolvedValue([ROW]);
    render(<LotTrace />);

    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'lot-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));

    await waitFor(() => expect(mockTraceLot).toHaveBeenCalledWith('lot-9'));
    expect(await screen.findByText('Herbicide A')).toBeInTheDocument();
    expect(screen.getByText('Farm Alpha')).toBeInTheDocument();
    expect(screen.getByText('North 40')).toBeInTheDocument();
    expect(screen.getByText('Joe Driver')).toBeInTheDocument();
  });

  it('says when a record is being corrected and when a correction cleared the lot', async () => {
    mockTraceLot.mockResolvedValue([{ ...ROW, being_corrected: true, lot_cleared: true }]);
    render(<LotTrace />);
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));
    expect(await screen.findByText('Being corrected')).toBeInTheDocument();
    expect(screen.getByText('Cleared by a correction')).toBeInTheDocument();
    // Near the front of the table, so a phone shows the mark without a sideways scroll.
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)[1]).toContain('Record #');
  });

  it('counts one spray record when multiple product rows share its record', async () => {
    const secondProductRow = { ...ROW, product_id: 'p2', product_name: 'Herbicide B' };
    mockTraceLot.mockResolvedValue([ROW, secondProductRow]);
    render(<LotTrace />);

    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));

    const summary = await screen.findByText(
      (_text, element) => element?.tagName.toLowerCase() === 'p' && element.textContent?.includes('used lot') === true,
    );
    expect(summary).toHaveTextContent('1 spray record used lot LOT-9.');
    expect(screen.getByRole('row', { name: /Herbicide A/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Herbicide B/ })).toBeInTheDocument();
  });

  it('points at the old field when a correction moved the pass that used the lot', async () => {
    mockTraceLot.mockResolvedValue([ROW, { ...ROW, field_names: 'South 80', lot_cleared: true }]);
    render(<LotTrace />);
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));
    expect(await screen.findByText('South 80')).toBeInTheDocument();
    expect(screen.getByText(/1 spray record used lot/)).toHaveTextContent('A correction cleared the lot from 1 row below. Check those fields too, and who owns them');
  });

  it('warns when a correction changed the lot between reading the trace and the owners', async () => {
    mockTraceLot.mockResolvedValueOnce([ROW]).mockResolvedValueOnce([{ ...ROW, lot_cleared: true }]);
    render(<LotTrace />);
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('a record changed just now');
  });

  it('counts different application records separately', async () => {
    const secondApplicationRow = {
      ...ROW,
      application_record_id: 'r2',
      product_id: 'p2',
      product_name: 'Herbicide B',
    };
    mockTraceLot.mockResolvedValue([ROW, secondApplicationRow]);
    render(<LotTrace />);

    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));

    const summary = await screen.findByText(
      (_text, element) => element?.tagName.toLowerCase() === 'p' && element.textContent?.includes('used lot') === true,
    );
    expect(summary).toHaveTextContent('2 spray records used lot LOT-9.');
  });

  it('shows an empty state when no application used the lot', async () => {
    mockTraceLot.mockResolvedValue([]);
    render(<LotTrace />);
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));

    expect(await screen.findByText(/No applications found for "nope"/i)).toBeInTheDocument();
  });

  it('surfaces an error toast when the trace RPC fails', async () => {
    mockTraceLot.mockRejectedValue(new Error('relation does not exist'));
    render(<LotTrace />);
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-X' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('relation does not exist')));
    // a FAILED lookup must show an error state, never the false-negative "no results" empty state
    expect(await screen.findByText(/failed lookup, not a confirmed/i)).toBeInTheDocument();
    expect(screen.queryByText(/No applications found/i)).not.toBeInTheDocument();
  });

  it('refuses a blank search without calling the RPC', async () => {
    render(<LotTrace />);
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Enter a lot number')));
    expect(mockTraceLot).not.toHaveBeenCalled();
  });

  it('clears the prior lot results while a re-search is loading (no stale rows under the new lot)', async () => {
    const rowA = { ...ROW, product_name: 'Alpha Herb', lot_number: 'LOT-A' };
    const rowB = { ...ROW, product_name: 'Beta Chem', lot_number: 'LOT-B' };
    let resolveSecond: (v: Array<typeof ROW>) => void = () => {};
    const second = new Promise<Array<typeof ROW>>((r) => { resolveSecond = r; });
    mockTraceLot.mockImplementation((lot: string) => (lot === 'lot-a' ? Promise.resolve([rowA]) : second));

    render(<LotTrace />);

    // First search resolves with lot A's results.
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'lot-a' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));
    expect(await screen.findByText('Alpha Herb')).toBeInTheDocument();

    // Re-search for a different lot. While the 2nd lookup is still pending, the result
    // summary must NOT remain on screen showing the PRIOR lot's count under the new lot
    // label — the recall-count bug Codex flagged. (The DataTable hides its own rows while
    // loading, but the summary <p> above it is not gated by the table's loading state, so
    // it's the summary that leaks the stale count.)
    const staleSummary = () =>
      screen.queryByText(
        (_t, el) => el?.tagName.toLowerCase() === 'p' && /used lot/i.test(el.textContent ?? '')
      );
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'lot-b' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));
    await waitFor(() => expect(staleSummary()).not.toBeInTheDocument());

    // Resolving the second search shows lot B's results + a summary labeled with the
    // searched query (the page echoes the query string the user typed, 'lot-b').
    resolveSecond([rowB]);
    expect(await screen.findByText('Beta Chem')).toBeInTheDocument();
    expect(staleSummary()).toHaveTextContent('lot-b');
  });

  it('ignores a superseded out-of-order trace response (older lookup resolving last)', async () => {
    const rowA = { ...ROW, product_name: 'Alpha Herb', lot_number: 'LOT-A' };
    const rowB = { ...ROW, product_name: 'Beta Chem', lot_number: 'LOT-B' };
    let resolveA: (v: Array<typeof ROW>) => void = () => {};
    let resolveB: (v: Array<typeof ROW>) => void = () => {};
    const first = new Promise<Array<typeof ROW>>((r) => { resolveA = r; });
    const second = new Promise<Array<typeof ROW>>((r) => { resolveB = r; });
    mockTraceLot.mockImplementation((lot: string) => (lot === 'lot-a' ? first : second));

    const { container } = render(<LotTrace />);
    const form = container.querySelector('form') as HTMLFormElement;
    const input = screen.getByLabelText('Lot number');

    // Two lookups in flight at once. The button disables while loading, so drive the form
    // directly — the handler must be robust to concurrent submits, not lean on the disabled
    // button as a correctness guard. Search A, then B before A resolves.
    fireEvent.change(input, { target: { value: 'lot-a' } });
    fireEvent.submit(form);
    fireEvent.change(input, { target: { value: 'lot-b' } });
    fireEvent.submit(form);

    // B (the newer search) resolves first and is shown.
    resolveB([rowB]);
    expect(await screen.findByText('Beta Chem')).toBeInTheDocument();

    // A (the older search) resolves LAST; its stale response must be IGNORED — the page must
    // keep lot B, never swap in lot A's row under lot B's label (a false trace).
    resolveA([rowA]);
    await waitFor(() => expect(screen.getByText('Beta Chem')).toBeInTheDocument());
    expect(screen.queryByText('Alpha Herb')).not.toBeInTheDocument();
  });
});

describe('LotTrace: the farms to call', () => {
  const trace = async (rows: unknown[]) => {
    mockTraceLot.mockResolvedValue(rows);
    render(<LotTrace />);
    fireEvent.change(screen.getByLabelText('Lot number'), { target: { value: 'LOT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /trace lot/i }));
    await screen.findByText(/used lot/);
  };

  it("adds the farm that owns a sprayed field to the job's customer", async () => {
    mockFrom.mockImplementation(() => buildInMemoryQuery([record('r1', own, field('c2', 'Farm Beta'))]));
    await trace([ROW]);
    expect(screen.getByText('Farm Alpha, Farm Beta')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('marks the farm of a field filed at 0 acres, unless no field of the record has more', async () => {
    const filed = (...acres: number[]) => ({ ...record('r1', own, field('c2', 'Farm Beta')), application_record_fields: acres.map((one, at) => ({ id: String(at), sort_order: at, acres: one, field: at === 0 ? own : field('c2', 'Farm Beta') })) });
    mockFrom.mockImplementation(() => buildInMemoryQuery([filed(40, 0), { ...filed(0, 0), id: 'r2' }, { ...filed(0, 40), id: 'r3' }]));
    await trace([ROW, ...['r2', 'r3'].map((id) => ({ ...ROW, application_record_id: id }))]);
    expect(screen.getByText('Farm Alpha, Farm Beta (0 ac)')).toBeInTheDocument();
    expect(screen.getByText('Farm Alpha, Farm Beta')).toBeInTheDocument();
    // The record's own customer too.
    expect(screen.getByText('Farm Alpha (0 ac), Farm Beta')).toBeInTheDocument();
  });

  it.each<[string, () => unknown]>([
    ['the read fails', () => { throw new Error('offline'); }],
    ['a record does not come back', () => buildInMemoryQuery([])],
    ['a field cannot be read', () => buildInMemoryQuery([record('r1', own, null)])],
    ["an owner's name cannot be read", () => buildInMemoryQuery([record('r1', own, field('c2', null))])],
  ])('keeps the rows and says an owner may be missing when %s', async (_why, answer) => {
    mockFrom.mockImplementation(answer);
    await trace([ROW]);
    expect(screen.getByText(/^Farm Alpha(, another farm)?$/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The owners of some fields could not be read');
  });

  it("does not give a cleared row the owner of the record's fields now", async () => {
    mockFrom.mockImplementation(() => buildInMemoryQuery([record('r1', field('c2', 'Farm Beta'))]));
    await trace([{ ...ROW, lot_cleared: true }]);
    expect(screen.getByText('Farm Alpha')).toBeInTheDocument();
    expect(screen.getByText(/used lot/)).toHaveTextContent("Customer there is the job's customer only");
  });
});
