import { supabase } from './db';
import { Sentry } from './sentry';
import { fetchOpenLoadsByOrderLine } from './deliveryLineRemaining';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';
import { loadStock, sumNeedByProduct, type LoadStockFacts, type ProductLineNeed } from './inventoryShortage';

/** Everything the New Delivery stock warning needs for one product, read together. */
export interface DeliveryStockFacts extends LoadStockFacts {
  /** Stock on hand per location; empty when the product has no stock record. */
  locations: Array<{ location: string; onHand: number }>;
}

type OrderLine = { id: string; product_id: string; quantity_remaining: number };
type StockRow = { id: string; product_id: string; location: string | null; quantity_available: number; quantity_prebooked: number };
type OwedRow = { id: string; order_id: string; product_id: string; quantity_remaining: number };

/**
 * Stock facts for every product an order still has to deliver, or null when they cannot be trusted: a read failed, a
 * figure is not a number, or the order is no longer open for a product the page shows. Contract:
 * docs/plans/2027-01-01-delivery-stock-warning-CONTRACT.md. The reads are separate requests, so a change landing
 * between them can show for one look; the warning never blocks or writes anything.
 */
export async function fetchDeliveryStock(
  orderId: string,
  orderLines: readonly OrderLine[],
): Promise<Record<string, DeliveryStockFacts> | null> {
  const productIds = [...new Set(orderLines.filter((line) => line.quantity_remaining > 0).map((line) => line.product_id))];
  const [stock, owed, openLoads] = await Promise.all([
    fetchAllRowsForIds<StockRow, string>(productIds, (ids, from, to) => pageWithList(supabase
      .from('inventory')
      .select('id, product_id, location, quantity_available, quantity_prebooked', { count: 'exact' })
      .in('product_id', ids)
      .order('id')
      .range(from, to))),
    // What every open order is still owed: the same orders the database's reservation figure is built from.
    fetchAllRowsForIds<OwedRow, string>(productIds, (ids, from, to) => pageWithList(supabase
      .from('order_items')
      .select('id, order_id, product_id, quantity_remaining, order:orders!inner(status, deleted_at)', { count: 'exact' })
      .in('product_id', ids)
      .gt('quantity_remaining', 0)
      .in('order.status', ['confirmed', 'partially_fulfilled'])
      .is('order.deleted_at', null)
      .order('id')
      .range(from, to))),
    fetchOpenLoadsByOrderLine(orderId),
  ]);
  const error = stock.error ?? owed.error;
  if (error) Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_delivery_stock' } });
  if (error || !stock.data || !owed.data || !openLoads) return null;

  const facts: Record<string, DeliveryStockFacts> = {};
  for (const id of productIds) facts[id] = { onHand: 0, reserved: 0, ownRemaining: 0, othersRemaining: 0, ownOpenLoads: 0, locations: [] };
  for (const row of stock.data) {
    const product = facts[row.product_id];
    product.onHand += Number(row.quantity_available);
    product.reserved += Number(row.quantity_prebooked);
    product.locations.push({ location: row.location || 'Unknown', onHand: Number(row.quantity_available) });
  }
  for (const row of owed.data) {
    facts[row.product_id][row.order_id === orderId ? 'ownRemaining' : 'othersRemaining'] += Number(row.quantity_remaining);
  }
  for (const line of orderLines) {
    if (facts[line.product_id]) facts[line.product_id].ownOpenLoads += openLoads[line.id] ?? 0;
  }
  const trusted = Object.values(facts).every((f) => f.ownRemaining > 0
    && [f.onHand, f.reserved, f.ownRemaining, f.othersRemaining, f.ownOpenLoads].every(Number.isFinite));
  return trusted ? facts : null;
}

// As fine as the shortage test itself, so a warning never reads "short 0".
const fmt = (quantity: number) => quantity.toLocaleString('en-US', { maximumFractionDigits: 9 });

/** Plain-words warnings for the load on screen. No line means no shortage. */
export function deliveryStockWarnings(lines: readonly ProductLineNeed[], facts: Record<string, DeliveryStockFacts>): string[] {
  const warnings: string[] = [];
  for (const need of sumNeedByProduct(lines)) {
    const fact = facts[need.productId];
    if (!fact) continue;
    const stock = loadStock(fact, need.quantity);
    if (!stock.loadShort && !stock.orderShort) continue;
    const parts = [fact.locations.length ? `${fmt(fact.onHand)} on hand` : 'no inventory record'];
    if (fact.locations.length > 1) parts[0] += ` (${fact.locations.map((l) => `${l.location}: ${fmt(l.onHand)}`).join(', ')})`;
    if (fact.othersRemaining > 0) parts.push(`${fmt(fact.othersRemaining)} owed to other orders`);
    if (stock.unexplainedReserved > 0) parts.push(`${fmt(stock.unexplainedReserved)} more reserved without an open order`);
    const available = `${fmt(stock.available)} available for this order: ${parts.join(', ')}.`;
    if (stock.loadShort) {
      warnings.push(fact.ownOpenLoads > 0
        ? `${need.label}: this order's loads together are short ${fmt(stock.loadShort)}. They need ${fmt(need.quantity + fact.ownOpenLoads)} (${fmt(need.quantity)} on this load, ${fmt(fact.ownOpenLoads)} on other open loads), with ${available}`
        : `${need.label}: this load is short ${fmt(stock.loadShort)}. It needs ${fmt(need.quantity)}, with ${available}`);
    } else {
      warnings.push(`${need.label}: this load is covered, but the whole order is short ${fmt(stock.orderShort)}. ${fmt(fact.ownRemaining)} still to deliver, with ${available}`);
    }
  }
  return warnings;
}
