/**
 * LotsEditorModal.test.tsx — B1 Lot Capture & Trace (2026-06-22)
 *
 * Mock-only proof of the editor↔data-access contract (the lotRpc shim is mocked).
 * These tests pin the wiring the editor owns:
 *   - existing lots load and render per product
 *   - Save builds the replace-all p_lots payload from every product's rows,
 *     skipping blanks, with p_performed_by = the actor and the idempotency key
 *   - choosing a suggested lot carries its receiving_record_id (provenance link)
 *   - a duplicate (product, lot) is blocked client-side before the save fires
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import LotsEditorModal from './LotsEditorModal';

const { mockFetchRecordLotState, mockFetchRecentLots, mockSaveRecordLots, mockToast, mockGetKey, mockResetKey } = vi.hoisted(() => ({
  mockFetchRecordLotState: vi.fn(),
  mockFetchRecentLots: vi.fn(),
  mockSaveRecordLots: vi.fn(),
  mockToast: vi.fn(),
  mockGetKey: vi.fn(),
  mockResetKey: vi.fn(),
}));

vi.mock('../lib/lotRpc', () => ({
  fetchRecordLotState: mockFetchRecordLotState,
  fetchRecentLots: mockFetchRecentLots,
  saveRecordLots: mockSaveRecordLots,
}));

vi.mock('../lib/db', () => ({
  hasRpcCode: (err: unknown, code: string) =>
    (err instanceof Error ? err.message : String(err ?? '')).startsWith(code),
  RpcErrorCodes: {
    DUPLICATE_LOT: 'DUPLICATE_LOT',
    PRODUCT_NOT_ON_RECORD: 'PRODUCT_NOT_ON_RECORD',
    SOURCE_RECEIPT_MISMATCH: 'SOURCE_RECEIPT_MISMATCH',
    APPLICATION_RECORD_LOTS_STALE: 'APPLICATION_RECORD_LOTS_STALE',
    APPLICATION_RECORD_BEING_CORRECTED: 'APPLICATION_RECORD_BEING_CORRECTED',
    IDEMPOTENCY_INTENT_MISMATCH: 'IDEMPOTENCY_INTENT_MISMATCH',
    LOT_MISSING_NUMBER: 'LOT_MISSING_NUMBER',
    INSUFFICIENT_ROLE: 'INSUFFICIENT_ROLE',
  },
  sanitizeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' } }) }));
vi.mock('./ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: mockGetKey, resetKey: mockResetKey }),
}));

const PID_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const PID_B = 'bbbbbbbb-0000-0000-0000-000000000002';
const RCV_1 = 'cccccccc-0000-0000-0000-000000000003';
const EXISTING_LOT = {
  id: 'dddddddd-0000-0000-0000-000000000004', product_id: PID_A, lot_number: 'EXIST-1',
  source_receiving_record_id: RCV_1, quantity_from_lot: null, unit: null,
};

const RECORD = {
  id: 'rec-1',
  record_number: 'AR-1001',
  product_data: [
    { product_id: PID_A, product_name: 'Herbicide A', quantity: 10, unit: 'gal', rate_per_acre: null, rate_unit: null, epa_registration: null, is_rup: false },
    { product_id: PID_B, product_name: 'Adjuvant B', quantity: 5, unit: 'gal', rate_per_acre: null, rate_unit: null, epa_registration: null, is_rup: false },
  ],
};

// What the database hands the editor when it opens: the record as filed now, its mark, its lots and its version.
function state(lots: unknown[], over: Record<string, unknown> = {}) {
  return { record_id: 'rec-1', record_number: 'AR-1001', being_corrected: false, version: 'ver-1', product_data: RECORD.product_data, lots, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetKey.mockReturnValue('idem-key-1');
  mockFetchRecordLotState.mockResolvedValue(state([EXISTING_LOT]));
  mockFetchRecentLots.mockImplementation((productId: string) =>
    Promise.resolve(
      productId === PID_A
        ? [{ lot_number: 'RCV-A', last_received_at: '2026-06-01T00:00:00Z', receiving_record_id: RCV_1, source: 'receiving' }]
        : []
    )
  );
  mockSaveRecordLots.mockResolvedValue({ success: true, count: 2 });
});

describe('LotsEditorModal', () => {
  it('loads existing lots and builds a replace-all save payload across products', async () => {
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);

    expect(await screen.findByText('Herbicide A')).toBeInTheDocument();
    expect(screen.getByText('Adjuvant B')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByDisplayValue('EXIST-1')).toBeInTheDocument());

    fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[1]); // product B
    fireEvent.change(screen.getByLabelText('Lot number for Adjuvant B'), { target: { value: 'NEW-B' } });
    fireEvent.click(screen.getByRole('button', { name: /save lots/i }));

    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());
    const args = mockSaveRecordLots.mock.calls[0][0];
    expect(args).toMatchObject({
      p_application_record_id: 'rec-1',
      p_performed_by: 'user-1',
      p_expected_lots: { [EXISTING_LOT.id]: RCV_1 },
      p_expected_record_version: 'ver-1',
      p_idempotency_key: 'idem-key-1',
    });
    expect(args.p_lots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ product_id: PID_A, lot_number: 'EXIST-1' }),
        expect.objectContaining({ product_id: PID_B, lot_number: 'NEW-B', source_receiving_record_id: null }),
      ])
    );
  });

  it('reloads after a stale refusal and only saves again after another click', async () => {
    const newerLot = { ...EXISTING_LOT, id: 'new-a' };
    const addedLot = { ...EXISTING_LOT, id: 'new-b', product_id: PID_B, lot_number: 'ADDED-B', source_receiving_record_id: null };
    mockFetchRecordLotState.mockResolvedValueOnce(state([EXISTING_LOT])).mockResolvedValueOnce(state([newerLot, addedLot], { version: 'ver-2' }));
    mockSaveRecordLots.mockRejectedValueOnce(new Error('APPLICATION_RECORD_LOTS_STALE'));
    const onClose = vi.fn();
    render(<LotsEditorModal open record={RECORD} onClose={onClose} />);

    fireEvent.change(await screen.findByDisplayValue('EXIST-1'), { target: { value: 'MY-EDIT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));

    expect(await screen.findByDisplayValue('ADDED-B')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('MY-EDIT')).not.toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith(
      'error', 'This spray record or its lots changed since you opened them, so your changes were NOT saved. The newest version is shown: re-enter your changes and save again.',
    );
    expect(mockFetchRecordLotState.mock.calls).toEqual([['rec-1'], ['rec-1']]);
    expect(mockSaveRecordLots).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));
    expect(mockSaveRecordLots).toHaveBeenLastCalledWith(expect.objectContaining({
      p_expected_lots: { [newerLot.id]: RCV_1, [addedLot.id]: null },
      p_expected_record_version: 'ver-2',
      p_lots: expect.arrayContaining([expect.objectContaining({ lot_number: 'ADDED-B' })]),
    }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('shows a refused save as not done and keeps what was typed', async () => {
    mockSaveRecordLots.mockRejectedValueOnce(new Error('PAGE_ACCESS_DENIED: application-records'));
    const onClose = vi.fn();
    render(<LotsEditorModal open record={RECORD} onClose={onClose} />);
    fireEvent.change(await screen.findByDisplayValue('EXIST-1'), { target: { value: 'MY-EDIT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));

    // sanitizeError is a pass-through in this file; its page message is proven in errorSanitizer.test.ts.
    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', 'PAGE_ACCESS_DENIED: application-records'));
    expect(screen.getByDisplayValue('MY-EDIT')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('reloads when an edited retry reuses a lost-reply save key, then saves again', async () => {
    const savedLot = { ...EXISTING_LOT, id: 'saved-a', lot_number: 'FIRST-SAVE' };
    mockFetchRecordLotState.mockResolvedValueOnce(state([EXISTING_LOT])).mockResolvedValueOnce(state([savedLot]));
    mockSaveRecordLots.mockRejectedValueOnce(new Error('IDEMPOTENCY_INTENT_MISMATCH: different request'));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);

    fireEvent.change(await screen.findByDisplayValue('EXIST-1'), { target: { value: 'SECOND-EDIT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));

    expect(await screen.findByDisplayValue('FIRST-SAVE')).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('earlier save may already have gone through'));
    expect(mockFetchRecordLotState).toHaveBeenCalledTimes(2); // reload starts a fresh save intent (load resets the key)
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));
    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalledTimes(2));
  });

  it('carries the receiving_record_id when a suggested lot is chosen', async () => {
    mockFetchRecordLotState.mockResolvedValue(state([])); // start empty
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    await screen.findByText('Herbicide A');
    await waitFor(() => expect(mockFetchRecentLots).toHaveBeenCalledWith(PID_A));

    fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[0]); // product A
    fireEvent.change(screen.getByLabelText('Lot number for Herbicide A'), { target: { value: 'rcv-a' } }); // case-insensitive match
    fireEvent.click(screen.getByRole('button', { name: /save lots/i }));

    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());
    expect(mockSaveRecordLots.mock.calls[0][0].p_expected_lots).toEqual({});
    expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([
      expect.objectContaining({ product_id: PID_A, lot_number: 'rcv-a', source_receiving_record_id: RCV_1 }),
    ]);
  });

  it('disables save and blocks data loss when existing lots fail to load', async () => {
    mockFetchRecordLotState.mockRejectedValue(new Error('network down'));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load lots'));

    const saveBtn = screen.getByRole('button', { name: /save lots/i });
    expect(saveBtn).toBeDisabled();
    fireEvent.click(saveBtn);
    expect(mockSaveRecordLots).not.toHaveBeenCalled(); // a replace-all here would wipe existing lots
  });

  it('dedupes repeated product_data entries into one section and saves once', async () => {
    mockFetchRecordLotState.mockResolvedValue(state([]));
    // blend-style record: same product_id appears twice in product_data
    mockFetchRecordLotState.mockResolvedValue(state([], { product_data: [RECORD.product_data[0], RECORD.product_data[0]] }));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    await screen.findByText('Herbicide A');

    expect(screen.getAllByText('Herbicide A')).toHaveLength(1); // one section, not two
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }));
    fireEvent.change(screen.getByLabelText('Lot number for Herbicide A'), { target: { value: 'ONE' } });
    fireEvent.click(screen.getByRole('button', { name: /save lots/i }));

    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());
    expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([
      expect.objectContaining({ product_id: PID_A, lot_number: 'ONE' }),
    ]);
  });

  it('drops a stale lot load when the record changes mid-load', async () => {
    let resolveA!: (value: unknown) => void;
    const aDeferred = new Promise<unknown>((r) => { resolveA = r; });
    mockFetchRecordLotState
      .mockReturnValueOnce(aDeferred) // record A — resolves late
      .mockResolvedValueOnce(state(
        [{ ...EXISTING_LOT, id: 'lot-b', product_id: PID_B, lot_number: 'B-FRESH', source_receiving_record_id: null }],
        { record_id: 'rec-B', product_data: [RECORD.product_data[1]] },
      )); // record B — resolves immediately
    mockFetchRecentLots.mockResolvedValue([]);

    const recA = { id: 'rec-A', record_number: 'AR-A' };
    const recB = { id: 'rec-B', record_number: 'AR-B' };

    const { rerender } = render(<LotsEditorModal open record={recA} onClose={vi.fn()} />);
    rerender(<LotsEditorModal open record={recB} onClose={vi.fn()} />); // switch before A resolves
    await waitFor(() => expect(screen.getByDisplayValue('B-FRESH')).toBeInTheDocument());

    resolveA(state([{ ...EXISTING_LOT, lot_number: 'A-STALE' }], { record_id: 'rec-A', product_data: [RECORD.product_data[0]] }));
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.queryByDisplayValue('A-STALE')).not.toBeInTheDocument(); // stale load ignored
    expect(screen.getByDisplayValue('B-FRESH')).toBeInTheDocument();
  });

  it('blocks a duplicate (product, lot) before calling save', async () => {
    mockFetchRecordLotState.mockResolvedValue(state([]));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    const section = (await screen.findByText('Herbicide A')).closest('div')!.parentElement as HTMLElement;

    const addA = screen.getAllByRole('button', { name: 'Add lot' })[0];
    fireEvent.click(addA);
    fireEvent.click(addA);
    const inputs = within(section).getAllByLabelText('Lot number for Herbicide A');
    fireEvent.change(inputs[0], { target: { value: 'DUP' } });
    fireEvent.change(inputs[1], { target: { value: ' dup ' } }); // same after normalize

    fireEvent.click(screen.getByRole('button', { name: /save lots/i }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('more than once')));
    expect(mockSaveRecordLots).not.toHaveBeenCalled();
  });

  it('blocks every modal close path while a save is in flight (no lost edits on a switched record)', async () => {
    const onClose = vi.fn();
    let resolveSave: (v: { success: boolean; count: number }) => void = () => {};
    mockSaveRecordLots.mockReturnValueOnce(new Promise((r) => { resolveSave = r; }));

    render(<LotsEditorModal open record={RECORD} onClose={onClose} />);
    await waitFor(() => expect(screen.getByDisplayValue('EXIST-1')).toBeInTheDocument());

    // Start a save; the deferred promise keeps the modal in its `saving` state.
    fireEvent.click(screen.getByRole('button', { name: /save lots/i }));
    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());

    // While saving, the X button and Escape (and the backdrop, same onClose) must NOT close the
    // modal — otherwise the user could switch records and this save's completion would close/
    // overwrite the new one, dropping its unsaved lot edits.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Once the save completes, the success path closes the modal normally (exactly once).
    resolveSave({ success: true, count: 1 });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
  // Sol r10 HIGH: the boxes come from the record as the database holds it now, never from the list row the editor was opened from.
  it('builds its boxes from the record it reads when it opens, not from the list row', async () => {
    const staleRow = { id: 'rec-1', record_number: 'AR-1001', product_data: [RECORD.product_data[0]] }; // the list still shows only A
    const lotB = { ...EXISTING_LOT, id: 'lot-b', product_id: PID_B, lot_number: 'B-ADDED', source_receiving_record_id: null };
    mockFetchRecordLotState.mockResolvedValue(state([EXISTING_LOT, lotB], { version: 'ver-after-correction' }));
    render(<LotsEditorModal open record={staleRow} onClose={vi.fn()} />);

    expect(await screen.findByText('Adjuvant B')).toBeInTheDocument();
    expect(screen.getByDisplayValue('B-ADDED')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));
    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());
    const args = mockSaveRecordLots.mock.calls[0][0];
    expect(args.p_lots).toEqual(expect.arrayContaining([expect.objectContaining({ product_id: PID_B, lot_number: 'B-ADDED' })]));
    expect(args.p_expected_record_version).toBe('ver-after-correction');
  });

  it('shows a lot whose product the record no longer lists, so Save cannot delete it unseen', async () => {
    const orphan = { ...EXISTING_LOT, id: 'lot-x', product_id: 'eeeeeeee-0000-0000-0000-000000000009', lot_number: 'ORPHAN-1' };
    mockFetchRecordLotState.mockResolvedValue(state([EXISTING_LOT, orphan]));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    expect(await screen.findByDisplayValue('ORPHAN-1')).toBeInTheDocument();
    expect(screen.getByText('A product no longer on this record')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));
    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());
    expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual(expect.arrayContaining([expect.objectContaining({ lot_number: 'ORPHAN-1' })]));
  });

  it('says the record is being corrected before anyone types, and cannot save', async () => {
    mockFetchRecordLotState.mockResolvedValue(state([], { being_corrected: true }));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('This spray record is being corrected');
    expect(screen.queryByRole('button', { name: 'Add lot' })).not.toBeInTheDocument();
    const saveBtn = screen.getByRole('button', { name: 'Save lots' });
    expect(saveBtn).toBeDisabled();
    fireEvent.click(saveBtn);
    expect(mockSaveRecordLots).not.toHaveBeenCalled();
  });

  it('reads the record again when a correction began after it opened, and shows the mark', async () => {
    mockFetchRecordLotState.mockResolvedValueOnce(state([EXISTING_LOT])).mockResolvedValueOnce(state([], { being_corrected: true }));
    mockSaveRecordLots.mockRejectedValueOnce(new Error('APPLICATION_RECORD_BEING_CORRECTED: This spray record is being corrected.'));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save lots' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('being corrected');
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('NOT saved'));
    expect(mockFetchRecordLotState).toHaveBeenCalledTimes(2);
  });

  it('locks every box while a save runs', async () => {
    let resolveSave: (v: { success: boolean; count: number }) => void = () => {};
    mockSaveRecordLots.mockReturnValueOnce(new Promise((r) => { resolveSave = r; }));
    render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByDisplayValue('EXIST-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));
    await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalled());
    expect(screen.getByDisplayValue('EXIST-1')).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Add lot' })[0]).toBeDisabled();
    resolveSave({ success: true, count: 1 });
  });

  // #4013: Save replaces the record's whole lot list, so a row left out of it is a lot lost from every recall search.
  describe('a lot row needs a lot number', () => {
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save lots' }));
    const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

    it.each([
      ['a quantity', 'Quantity from lot for Adjuvant B', '2.5'],
      ['a quantity of zero', 'Quantity from lot for Adjuvant B', '0'],
      ['a unit', 'Unit for Adjuvant B', 'gal'],
    ])('refuses a new row with only %s, and keeps it', async (_what, label, value) => {
      const onClose = vi.fn();
      render(<LotsEditorModal open record={RECORD} onClose={onClose} />);
      await screen.findByDisplayValue('EXIST-1');
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[1]); // product B
      type(label, value);
      save();

      expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Adjuvant B'));
      expect(mockSaveRecordLots).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByDisplayValue(value)).toBeInTheDocument();
      expect(screen.getByLabelText('Lot number for Adjuvant B')).toBeInvalid();
      expect(screen.getByLabelText('Lot number for Herbicide A')).toBeValid();
    });

    it('refuses when the number of a saved lot is cleared, even with no quantity or unit', async () => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      type('Lot number for Herbicide A', '');
      save();

      expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Herbicide A'));
      expect(mockSaveRecordLots).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Lot number for Herbicide A')).toBeInvalid();
      expect(screen.getByLabelText('Lot number for Herbicide A')).toHaveAccessibleDescription('Enter the lot number, or remove this row.');
    });

    it.each([['the receipt it came with', RCV_1], ['no receipt, when it had none', null]])('gives a saved lot back %s when its number is cleared and typed back', async (_what, receipt) => {
      mockFetchRecordLotState.mockResolvedValue(state([{ ...EXISTING_LOT, source_receiving_record_id: receipt }]));
      mockFetchRecentLots.mockResolvedValue([{ lot_number: 'EXIST-1', last_received_at: null, receiving_record_id: 'another-receipt', source: 'receiving' }]);
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      await waitFor(() => expect(mockFetchRecentLots).toHaveBeenCalledWith(PID_A));
      type('Lot number for Herbicide A', '');
      save();
      type('Lot number for Herbicide A', 'EXIST-1');
      save();
      await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalledTimes(1));
      expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([expect.objectContaining({ lot_number: 'EXIST-1', source_receiving_record_id: receipt })]);
    });

    it('leaves the retry key alone when it refuses, so an earlier save with no reply keeps its protection', async () => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      mockResetKey.mockClear(); // opening the editor starts a fresh key
      type('Lot number for Herbicide A', '');
      save();
      expect(mockGetKey).not.toHaveBeenCalled();
      expect(mockResetKey).not.toHaveBeenCalled();
    });

    // A number box would report "1e" as empty, so the row would look blank or save without its quantity.
    it.each(['1e', '1.', '.', '-', '-2', '1,5', '9'.repeat(309)])('refuses the quantity %s and keeps it, with the lot number or without', async (qty) => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[1]);
      type('Quantity from lot for Adjuvant B', qty);
      save();
      expect(mockToast).toHaveBeenLastCalledWith('error', expect.stringContaining('Adjuvant B'));
      type('Lot number for Adjuvant B', 'B-2');
      save();
      expect(mockToast).toHaveBeenLastCalledWith('error', 'Invalid quantity for lot "B-2"');
      expect(screen.getByLabelText('Quantity from lot for Adjuvant B')).toHaveValue(qty);
      expect(mockSaveRecordLots).not.toHaveBeenCalled();
    });

    it.each([['0', 0], ['.5', 0.5], [' 12.25 ', 12.25], ['1e-7', 1e-7]])('saves the quantity %s as a number', async (typed, saved) => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      type('Quantity from lot for Herbicide A', typed);
      save();
      await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalledTimes(1));
      expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([expect.objectContaining({ quantity_from_lot: saved })]);
    });

    it('keeps a half-typed quantity with its own row when a row above it is removed', async () => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[0]);
      fireEvent.change(screen.getAllByLabelText('Quantity from lot for Herbicide A')[1], { target: { value: '1e' } });
      fireEvent.click(screen.getByRole('button', { name: 'Remove lot 1 for Herbicide A' }));
      expect(screen.getByLabelText('Quantity from lot for Herbicide A')).toHaveValue('1e');
      save();
      expect(mockSaveRecordLots).not.toHaveBeenCalled();
    });

    it('counts a lot number of only spaces as missing', async () => {
      mockFetchRecordLotState.mockResolvedValue(state([]));
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      fireEvent.click((await screen.findAllByRole('button', { name: 'Add lot' }))[0]);
      type('Lot number for Herbicide A', '   ');
      type('Quantity from lot for Herbicide A', '4');
      save();
      expect(mockSaveRecordLots).not.toHaveBeenCalled();
    });

    it('still ignores a new row nobody filled in', async () => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[1]);
      save();
      await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalledTimes(1));
      expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([expect.objectContaining({ lot_number: 'EXIST-1' })]);
    });

    it('still deletes a saved lot removed with the trash button', async () => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      fireEvent.click(screen.getByRole('button', { name: 'Remove lot 1 for Herbicide A' }));
      save();
      await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalledTimes(1));
      expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([]);
    });

    it('names every product with a missing number, and saves each row once after they are filled in', async () => {
      render(<LotsEditorModal open record={RECORD} onClose={vi.fn()} />);
      await screen.findByDisplayValue('EXIST-1');
      type('Lot number for Herbicide A', '');
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[1]);
      type('Quantity from lot for Adjuvant B', '3');
      // A duplicate elsewhere must not hide the missing numbers.
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[0]);
      fireEvent.click(screen.getAllByRole('button', { name: 'Add lot' })[0]);
      screen.getAllByLabelText('Lot number for Herbicide A').slice(1).forEach((box) => fireEvent.change(box, { target: { value: 'DUP' } }));
      save();
      expect(mockToast).toHaveBeenCalledTimes(1);
      expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/Herbicide A.*Adjuvant B/));

      // Removing rows above or beside a marked one must not move its mark.
      fireEvent.click(screen.getByRole('button', { name: 'Remove lot 3 for Herbicide A' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove lot 2 for Herbicide A' }));
      expect(screen.getByLabelText('Lot number for Herbicide A')).toBeInvalid();
      type('Lot number for Herbicide A', 'A-2');
      expect(screen.getByLabelText('Lot number for Herbicide A')).toBeValid();
      expect(screen.getByLabelText('Lot number for Adjuvant B')).toBeInvalid();
      type('Lot number for Adjuvant B', 'B-2');
      save();
      await waitFor(() => expect(mockSaveRecordLots).toHaveBeenCalledTimes(1));
      expect(mockSaveRecordLots.mock.calls[0][0].p_lots).toEqual([
        expect.objectContaining({ product_id: PID_A, lot_number: 'A-2' }),
        expect.objectContaining({ product_id: PID_B, lot_number: 'B-2', quantity_from_lot: 3 }),
      ]);
    });
  });
});
