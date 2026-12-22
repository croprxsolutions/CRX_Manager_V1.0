import { supabase } from './db';
import { Sentry } from './sentry';
import { exactDecimalSum } from './chemCalculator';
import { fetchAllRows, pageWithList } from './pagedRead';

type OpenLoadLine = { order_item_id: string | null; quantity: number | null };

/** Decimal-exact sum: 1 - 0.7 - 0.3 is 0, not 5.55e-17. A non-finite amount makes the total 0. */
function exactSum(...amounts: number[]): number {
  const sum = exactDecimalSum(amounts);
  return sum ? Number(`${sum.coefficient}e-${sum.scale}`) : 0;
}

/** `total` less every amount in `taken`, never below zero. */
export const unitsLeft = (total: number, ...taken: number[]): number =>
  Math.max(0, exactSum(total, ...taken.map((amount) => -amount)));

function sumByOrderLine(rows: readonly OpenLoadLine[]): Record<string, number> {
  const byOrderLine: Record<string, number> = {};
  for (const di of rows) {
    if (di.order_item_id) byOrderLine[di.order_item_id] = exactSum(byOrderLine[di.order_item_id] ?? 0, Number(di.quantity ?? 0));
  }
  return byOrderLine;
}

/**
 * Figures for one line of the delivery page's Products table (F05).
 *
 * `orderDelivered` is the order line's delivered total now, which already includes this load once it is
 * completed. `otherOpen` is what the order's other scheduled or in-progress loads hold. "Remaining after"
 * follows the F05 rule (delivered + open loads <= ordered): what is still neither delivered nor on a load.
 */
export function deliveryLineFigures(input: {
  status: string;
  ordered: number;
  orderDelivered: number;
  otherOpen: number;
  scheduled: number;
  actual: number;
}): { prevDelivered: number; remainingAfter: number } {
  const { status, ordered, orderDelivered, otherOpen, scheduled, actual } = input;
  const countedDelivered = status === 'completed' ? actual : 0;
  const stillHeld = status === 'scheduled' || status === 'in_progress' ? scheduled : 0;
  return {
    prevDelivered: Math.max(0, orderDelivered - countedDelivered),
    remainingAfter: unitsLeft(ordered, orderDelivered, otherOpen, stillHeld),
  };
}

/**
 * Units each order line has on the order's OTHER scheduled or in-progress loads (F05).
 * shortcut: a reader whose RLS hides other loads sees them as 0, as before this read existed.
 */
export async function fetchOtherOpenByOrderLine(
  orderId: string,
  deliveryId: string,
): Promise<Record<string, number>> {
  const { data, error } = await supabase
    .from('delivery_items')
    .select('order_item_id, quantity, delivery:deliveries!inner(order_id, status, deleted_at)')
    .eq('delivery.order_id', orderId)
    .is('delivery.deleted_at', null)
    .in('delivery.status', ['scheduled', 'in_progress'])
    .neq('delivery_id', deliveryId);
  // Fail open: the column falls back to the old figure; the server still enforces the rule.
  if (error) Sentry.captureException(error, { extra: { context: 'load_delivery_other_open_loads', deliveryId } });
  return sumByOrderLine(data ?? []);
}

/**
 * Units each order line already has on open loads, for scheduling a NEW load. It counts the same rows as the cap in
 * create_delivery_with_items (scheduled and in-progress, with no deleted_at test), so the form never offers what the
 * server refuses. Null when the read failed: the caller must stop, not offer the whole remainder.
 */
export async function fetchOpenLoadsByOrderLine(orderId: string): Promise<Record<string, number> | null> {
  const { data, error } = await fetchAllRows((from, to) => pageWithList(supabase
    .from('delivery_items')
    .select('id, order_item_id, quantity, delivery:deliveries!inner(order_id, status)', { count: 'exact' })
    .eq('delivery.order_id', orderId)
    .in('delivery.status', ['scheduled', 'in_progress'])
    .order('id')
    .range(from, to)));
  if (error || !data) {
    Sentry.captureException(error ?? new Error('open loads read returned no list'), { tags: { source: 'fetch', action: 'load_open_loads' } });
    return null;
  }
  return sumByOrderLine(data);
}
