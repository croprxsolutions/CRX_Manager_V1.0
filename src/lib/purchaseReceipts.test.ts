import { describe, expect, it } from 'vitest';
import { applyTableSearchSort } from './tableSearchSort';
import { receivedText, submittedText, withReceivedDates, type PurchaseLine } from './purchaseReceipts';
import type { ChemicalHistoryRow } from '../types';

const row = (reference_number: string, over: Partial<ChemicalHistoryRow> = {}): ChemicalHistoryRow => ({
  transaction_date: '2026-12-15', transaction_type: 'Purchase', reference_number, customer_name: 'Vendor One', quantity: 25, unit: 'gal',
  unit_price: 7.2, total_amount: 180, notes: null, ...over,
});
const line = (po_number: string, received: string[], quantity_received = 25, submitted_date: string | null = '2026-12-15'): PurchaseLine => ({
  id: `${po_number}-${quantity_received}-${received.join()}`, quantity_received, unit_size: 'gal',
  purchase_orders: { po_number, submitted_date }, receiving_records: received.map((received_at) => ({ received_at })),
});

describe('received dates on purchases', () => {
  it('shows a December order received in January, and the span of several receipts in any order', () => {
    const rows = withReceivedDates([row('PO-1'), row('PO-2')], [
      line('PO-1', ['2027-01-05T18:00:00Z']), line('PO-2', ['2027-01-09T18:00:00Z', '2026-12-20T18:00:00Z', '2027-01-02T18:00:00Z'])]);
    expect(rows.map(receivedText)).toEqual(['1/5/2027', '12/20/2026 to 1/9/2027']);
  });

  it('keeps two lines of one product on one order apart', () => {
    const rows = withReceivedDates([row('PO-1'), row('PO-1', { quantity: 10 })], [
      line('PO-1', ['2027-01-05T18:00:00Z']), line('PO-1', ['2027-01-12T18:00:00Z'], 10)]);
    expect(rows.map(receivedText)).toEqual(['1/5/2027', '1/12/2027']);
  });

  it('never guesses between equal lines with different dates, or when the quantity moved between reads', () => {
    const twins = withReceivedDates([row('PO-1'), row('PO-1')], [line('PO-1', ['2027-01-05T18:00:00Z']), line('PO-1', ['2027-01-12T18:00:00Z'])]);
    expect(twins.map(receivedText)).toEqual(['See order', 'See order']);
    const same = withReceivedDates([row('PO-1'), row('PO-1')], [line('PO-1', ['2027-01-05T18:00:00Z']), line('PO-1', ['2027-01-05T20:00:00Z'])]);
    expect(same.map(receivedText)).toEqual(['1/5/2027', '1/5/2027']);
    expect(withReceivedDates([row('PO-1')], [line('PO-1', ['2027-01-05T18:00:00Z', '2027-01-12T18:00:00Z'], 40)]).map(receivedText)).toEqual(['See order']);
  });

  it('uses the Central day, not the UTC one', () => {
    expect(withReceivedDates([row('PO-1')], [line('PO-1', ['2027-01-06T03:00:00Z'])])[0].last_received).toBe('2027-01-05');
  });

  it('says when nothing was received or no receipt exists, and leaves sales out', () => {
    const rows = withReceivedDates([row('PO-1', { quantity: 0 }), row('PO-2'), row('ORD-1', { transaction_type: 'Sale' })], [line('PO-1', [], 0), line('PO-2', [])]);
    expect(rows.map(receivedText)).toEqual(['Not received', 'See order']);
  });

  it('never calls a draft order submitted', () => {
    const rows = withReceivedDates([row('PO-1'), row('PO-2', { quantity: 0 })], [line('PO-1', ['2027-01-05T18:00:00Z']), line('PO-2', [], 0, null)]);
    expect(rows.map(submittedText)).toEqual(['12/15/2026', 'Not submitted (created 12/15/2026)']);
  });

  it('sorts by the latest receipt, with unreceived orders last both ways', () => {
    const rows = withReceivedDates([row('PO-none', { quantity: 0 }), row('PO-late'), row('PO-early')], [
      line('PO-late', ['2027-01-05T18:00:00Z']), line('PO-early', ['2026-12-20T18:00:00Z'])]);
    const order = (dir: 'asc' | 'desc') => applyTableSearchSort(rows, [], '', 'last_received', dir).map((r) => r.reference_number);
    expect(order('asc')).toEqual(['PO-early', 'PO-late', 'PO-none']);
    expect(order('desc')).toEqual(['PO-late', 'PO-early', 'PO-none']);
  });
});
