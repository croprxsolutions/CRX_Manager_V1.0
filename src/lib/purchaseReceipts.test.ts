import { describe, expect, it } from 'vitest';
import { applyTableSearchSort } from './tableSearchSort';
import { receivedText, withReceivedDates, type PurchaseReceipt } from './purchaseReceipts';
import type { ChemicalHistoryRow } from '../types';

const row = (reference_number: string, over: Partial<ChemicalHistoryRow> = {}): ChemicalHistoryRow => ({
  transaction_date: '2026-12-15', transaction_type: 'Purchase', reference_number, customer_name: 'Vendor One', quantity: 25, unit: 'gal',
  unit_price: 7.2, total_amount: 180, notes: null, ...over,
});
const receipt = (po_number: string, received_at: string): PurchaseReceipt => ({ id: `${po_number}-${received_at}`, received_at, purchase_orders: { po_number } });

describe('received dates on purchases', () => {
  it('shows a December order received in January, and the span of several receipts in any order', () => {
    const rows = withReceivedDates([row('PO-1'), row('PO-2')], [
      receipt('PO-1', '2027-01-05T18:00:00Z'),
      receipt('PO-2', '2027-01-09T18:00:00Z'), receipt('PO-2', '2026-12-20T18:00:00Z'), receipt('PO-2', '2027-01-02T18:00:00Z'),
    ]);
    expect(rows.map(receivedText)).toEqual(['1/5/2027', '12/20/2026 to 1/9/2027']);
  });

  it('uses the Central day, not the UTC one', () => {
    expect(withReceivedDates([row('PO-1')], [receipt('PO-1', '2027-01-06T03:00:00Z')])[0].last_received).toBe('2027-01-05');
  });

  it('says when nothing was received, or a received amount has no receipt, and leaves sales out', () => {
    const rows = withReceivedDates([row('PO-1', { quantity: 0 }), row('PO-2'), row('ORD-1', { transaction_type: 'Sale' })], [receipt('PO-1', '2027-01-05T18:00:00Z')]);
    expect(rows.map(receivedText)).toEqual(['Not received', 'No receipt date']);
  });

  it('sorts by the latest receipt, with unreceived orders last both ways', () => {
    const rows = withReceivedDates([row('PO-none', { quantity: 0 }), row('PO-late'), row('PO-early')], [
      receipt('PO-late', '2027-01-05T18:00:00Z'), receipt('PO-early', '2026-12-20T18:00:00Z')]);
    const order = (dir: 'asc' | 'desc') => applyTableSearchSort(rows, [], '', 'last_received', dir).map((r) => r.reference_number);
    expect(order('asc')).toEqual(['PO-early', 'PO-late', 'PO-none']);
    expect(order('desc')).toEqual(['PO-late', 'PO-early', 'PO-none']);
  });
});
