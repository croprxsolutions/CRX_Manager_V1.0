// Chemical History, Purchases: the report picks purchase orders by submitted date (Mason, 2027-01-01) and
// shows beside each when the product came in, read from the receiving records.
import { parseLocalDate, todayInBusinessTz } from './dateUtils';
import type { ChemicalHistoryRow } from '../types';

export interface PurchaseReceipt { id: string; received_at: string; purchase_orders: { po_number: string } | null }

/** first_received and last_received are business days (YYYY-MM-DD), null when nothing was received on that order. */
export type PurchaseRow = ChemicalHistoryRow & { first_received: string | null; last_received: string | null };

/** The report's purchase rows with their receipt days. `receipts` are this product's, on any order. */
export function withReceivedDates(rows: readonly ChemicalHistoryRow[], receipts: readonly PurchaseReceipt[]): PurchaseRow[] {
  const days = new Map<string, { first: string; last: string }>();
  for (const receipt of receipts) {
    const po = receipt.purchase_orders?.po_number;
    if (!po) continue;
    const day = todayInBusinessTz(new Date(receipt.received_at));
    const seen = days.get(po);
    days.set(po, { first: seen && seen.first < day ? seen.first : day, last: seen && seen.last > day ? seen.last : day });
  }
  return rows.filter((row) => row.transaction_type === 'Purchase').map((row) => {
    // A line with nothing received has no receipt day, even if another line of the same order does.
    const found = Number(row.quantity) > 0 ? days.get(row.reference_number) : undefined;
    return { ...row, first_received: found?.first ?? null, last_received: found?.last ?? null };
  });
}

const show = (day: string) => parseLocalDate(day).toLocaleDateString();

/** "1/5/2027", "12/20/2026 to 1/5/2027" for several days, or why there is none. */
export function receivedText(row: PurchaseRow): string {
  if (!row.first_received || !row.last_received) return Number(row.quantity) > 0 ? 'No receipt date' : 'Not received';
  return row.first_received === row.last_received ? show(row.last_received) : `${show(row.first_received)} to ${show(row.last_received)}`;
}
