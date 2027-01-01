/**
 * Inventory shortage arithmetic shared by the delivery and pick-list screens.
 *
 * WHY THIS EXISTS
 * Draw-down splits a booking across price tiers, so a single product can occupy
 * several lines on the same order or delivery. Every shortage check used to walk
 * lines one at a time and compare each against the product's WHOLE net-free
 * stock, so two half-sized tier lines both looked covered while together they
 * exceeded what was on hand — the warning simply stopped appearing on exactly
 * the orders the tier split creates.
 *
 * The need has to be summed per product BEFORE it is compared to stock. This
 * lives in one function so the three screens cannot drift apart again, and so
 * the behaviour can be tested against the code the pages actually run rather
 * than a mirrored copy of it.
 */

export interface ProductLineNeed {
  /** Product the line draws from. Lines sharing this id are one demand. */
  productId: string;
  /** Display name for the warning. The first non-empty one seen wins. */
  label: string;
  /** Units this line needs. Non-positive lines are ignored. */
  quantity: number;
}

export interface AggregatedProductNeed {
  productId: string;
  label: string;
  /** Sum of every positive line for this product. */
  quantity: number;
}

/**
 * Collapse per-line demand into per-product demand, preserving first-seen order
 * so warnings stay in the order the operator sees the lines. Lines with a
 * non-positive or non-finite quantity contribute nothing and cannot, on their
 * own, conjure a product into the result.
 */
export function sumNeedByProduct(
  lines: readonly ProductLineNeed[]
): AggregatedProductNeed[] {
  const byProduct = new Map<string, AggregatedProductNeed>();
  for (const line of lines) {
    if (!line.productId) continue;
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) continue;
    const existing = byProduct.get(line.productId);
    if (existing) {
      existing.quantity += line.quantity;
      if (!existing.label && line.label) existing.label = line.label;
    } else {
      byProduct.set(line.productId, {
        productId: line.productId,
        label: line.label,
        quantity: line.quantity,
      });
    }
  }
  return [...byProduct.values()];
}

export interface DeliveryProductLine {
  /** Delivery the line belongs to. */
  deliveryId: string;
  /** Product the line draws from. */
  productId: string;
  /** Units this line needs. Non-positive lines are ignored. */
  quantity: number;
}

/** Ignores binary-float noise from summing decimal quantities (0.1 + 0.2 > 0.3). */
const QUANTITY_TOLERANCE = 1e-9;

/**
 * Which deliveries the delivery list should flag as short on stock.
 *
 * Deliveries compete for the same shelf: two deliveries that each fit the stock
 * on hand can still need more than it together. So the need is summed per
 * product across EVERY delivery passed in (the active ones), and a delivery is
 * flagged when it needs any product whose combined need exceeds `onHand`
 * (Mason, 2026-10-14: "flag shared shortages"). The flag does not decide which
 * delivery gets the stock first. Because the combined need includes the
 * delivery's own need, a delivery that is short on its own is always flagged.
 * A product missing from `onHand`, or with a non-finite stock value, counts as
 * zero stock, so bad data shows the warning instead of hiding it.
 */
export function findShortDeliveries(
  lines: readonly DeliveryProductLine[],
  onHand: Readonly<Record<string, number>>
): Set<string> {
  const combinedNeed = new Map<string, number>();
  const productsByDelivery = new Map<string, Set<string>>();
  for (const line of lines) {
    if (!line.deliveryId || !line.productId) continue;
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) continue;
    combinedNeed.set(line.productId, (combinedNeed.get(line.productId) ?? 0) + line.quantity);
    const products = productsByDelivery.get(line.deliveryId);
    if (products) products.add(line.productId);
    else productsByDelivery.set(line.deliveryId, new Set([line.productId]));
  }

  const short = new Set<string>();
  for (const [deliveryId, products] of productsByDelivery) {
    for (const productId of products) {
      const stock = onHand[productId];
      const available = Number.isFinite(stock) ? stock : 0;
      if ((combinedNeed.get(productId) ?? 0) - available > QUANTITY_TOLERANCE) {
        short.add(deliveryId);
        break;
      }
    }
  }
  return short;
}

/**
 * Pick list stock for one product on one order (F15).
 *
 * inventory.quantity_prebooked already includes THIS order's own undelivered quantity: it is added when
 * the order is created and lowered as its deliveries complete. Subtracting all of it and then comparing the
 * order's need again counted the order twice (need 20, no stock printed "Available -20 (Short 40)"). So
 * Available here leaves out only the other orders' commitments: max(0, on hand − (prebooked − own remaining)),
 * where that other-orders share never drops below zero. Short = max(0, need − Available).
 * `ownRemaining` is the order's remaining quantity of the product, summed over its lines.
 * Only a reservation the order still holds is added back (Sol r1): the database keeps
 * quantity_prebooked = sum of quantity_remaining over live orders in RESERVING_ORDER_STATUSES
 * (20261007150200 postflight); cancel_order, a quick delivery's cancel, void and Cancel Remaining release it.
 * A cancelled, voided or fulfilled order holds nothing, so its whole need is measured against free stock.
 * No stock row: Available is unknown (null) and nothing is flagged, as before.
 */
const RESERVING_ORDER_STATUSES = new Set(['confirmed', 'partially_fulfilled']);

/**
 * The status to pass to pickListStock, from the order row read at print time (with the stock), never from
 * a list or page loaded earlier (Sol r1 re-review). A deleted or unreadable order holds nothing.
 */
export function liveOrderStatus(row: { status: string; deleted_at: string | null } | undefined): string {
  return row && !row.deleted_at ? row.status : 'not_holding';
}

export function pickListStock(
  stock: { available: number; prebooked: number } | undefined,
  ownRemaining: number,
  orderStatus: string,
): { available: number | null; short: number } {
  if (!stock) return { available: null, short: 0 };
  const held = RESERVING_ORDER_STATUSES.has(orderStatus) ? ownRemaining : 0;
  const others = Math.max(0, stock.prebooked - held);
  // Other orders' own shortage is not charged to this order: Available never drops below 0,
  // so Short is never more than this order's need.
  const available = Math.max(0, stock.available - others);
  const short = ownRemaining - available > QUANTITY_TOLERANCE ? ownRemaining - available : 0;
  return { available, short };
}

/** One product's figures for the New Delivery stock warning. */
export interface LoadStockFacts {
  /** inventory.quantity_available over every location. */
  onHand: number;
  /** inventory.quantity_prebooked over every location. */
  reserved: number;
  /** What this order still has to deliver, including what is on its open loads. */
  ownRemaining: number;
  /** What every other open order still has to deliver. */
  othersRemaining: number;
  /** What this order already has on its other scheduled or in-progress loads. */
  ownOpenLoads: number;
}

/**
 * Stock for a load being scheduled from an order. The order's own reservation is not held against its own load
 * (the pick list's rule above). What other open orders are owed is always held back, even when one of these orders
 * never recorded its reservation, so an old order cannot be handed stock reserved for someone else. A reservation no
 * open order explains is held back too. Loads and the whole order are measured separately: open loads leave from the
 * same stock, so they count with this load, and both are already inside ownRemaining.
 */
export function loadStock(facts: LoadStockFacts, loadQuantity: number): {
  available: number; unexplainedReserved: number; loadShort: number; orderShort: number;
} {
  const over = (need: number, have: number) => (need - have > QUANTITY_TOLERANCE ? need - have : 0);
  const unexplainedReserved = over(facts.reserved, facts.ownRemaining + facts.othersRemaining);
  const available = Math.max(0, facts.onHand - facts.othersRemaining - unexplainedReserved);
  return {
    available,
    unexplainedReserved,
    loadShort: over(loadQuantity + facts.ownOpenLoads, available),
    orderShort: over(facts.ownRemaining, available),
  };
}
