// Chemical History, Purchases: the report picks purchase orders by submitted date (Mason, 2027-01-01) and
// shows beside each line when that line came in, read from its own receiving records.
import { parseLocalDate, todayInBusinessTz } from './dateUtils';
import type { ChemicalHistoryRow } from '../types';

/** One purchase order line with its receipts, read together so its quantity and dates agree. */
export interface PurchaseLine {
  id: string;
  quantity_received: number;
  unit_size: string | null;
  purchase_orders: { po_number: string; submitted_date: string | null } | null;
  receiving_records: { received_at: string }[];
}

/** first_received and last_received are business days (YYYY-MM-DD); received_note says why there are none. */
export type PurchaseRow = ChemicalHistoryRow & { first_received: string | null; last_received: string | null; received_note: string; submitted: boolean };

const lineKey = (po: string, quantity: number, unit: string | null) => JSON.stringify([po, Number(quantity), unit ?? '']);

function receiptDays(line: PurchaseLine) {
  const days = line.receiving_records.map((r) => todayInBusinessTz(new Date(r.received_at))).sort();
  return { first: days[0] ?? null, last: days[days.length - 1] ?? null };
}

/**
 * The report's purchase rows with their receipt days. The report sends no line id, so a row takes the dates of
 * the line with its order, received quantity and unit. If none matches (a delivery was posted between the two
 * reads) or several match with different dates, the row says to see the order instead of guessing.
 */
export function withReceivedDates(rows: readonly ChemicalHistoryRow[], lines: readonly PurchaseLine[]): PurchaseRow[] {
  const byKey = new Map<string, ReturnType<typeof receiptDays>[]>();
  const unsubmitted = new Set<string>();
  for (const line of lines) {
    const po = line.purchase_orders;
    if (!po) continue;
    if (!po.submitted_date) unsubmitted.add(po.po_number);
    const key = lineKey(po.po_number, line.quantity_received, line.unit_size);
    byKey.set(key, [...(byKey.get(key) ?? []), receiptDays(line)]);
  }
  return rows.filter((row) => row.transaction_type === 'Purchase').map((row) => {
    const base = { ...row, first_received: null, last_received: null, submitted: !unsubmitted.has(row.reference_number) };
    if (!(Number(row.quantity) > 0)) return { ...base, received_note: 'Not received' };
    const found = byKey.get(lineKey(row.reference_number, row.quantity, row.unit)) ?? [];
    const [one] = found;
    if (!one?.first || found.some((d) => d.first !== one.first || d.last !== one.last)) return { ...base, received_note: 'See order' };
    return { ...base, first_received: one.first, last_received: one.last, received_note: '' };
  });
}

const show = (day: string) => parseLocalDate(day).toLocaleDateString();

/** "1/5/2027", "12/20/2026 to 1/5/2027" for several days, or why there is none. */
export function receivedText(row: PurchaseRow): string {
  if (!row.first_received || !row.last_received) return row.received_note;
  return row.first_received === row.last_received ? show(row.last_received) : `${show(row.first_received)} to ${show(row.last_received)}`;
}

/** The submitted date. An order never submitted is listed by the day it was created, and says so. */
export function submittedText(row: PurchaseRow): string {
  const day = show(row.transaction_date);
  return row.submitted ? day : `Not submitted (created ${day})`;
}
