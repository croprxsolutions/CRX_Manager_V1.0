import { supabase, supabaseUntyped } from './db';
import { formatCents } from './money';
import { chunkIds } from './dispatchDisplay';
import { PAGE_RETURNED_NO_LIST } from './pagedRead';

export interface InvoiceBillingCoverage {
  order_id: string | null;
  invoice_type: string;
  status: string;
  deleted_at: string | null;
}

export interface DeliveryInvoiceCoverage extends InvoiceBillingCoverage {
  delivery_id: string | null;
}

export interface ActiveInvoiceCoverageRow extends DeliveryInvoiceCoverage {
  id: string;
  total_amount_cents: number;
  /** Set on a Bill Split (or field split) group's invoices. */
  invoice_group_id?: string | null;
}

const INVOICE_COVERAGE_PAGE_SIZE = 1000;
const INVOICE_COVERAGE_ID_CHUNK_SIZE = 200;

/**
 * Fetch every active invoice row for a set of orders without trusting the
 * gateway URL limit or PostgREST server row cap. Order ids are de-duplicated
 * and chunked before each paginated query. Advancing by the rows actually
 * returned also keeps the loop complete when a deployment uses a cap below
 * our requested size.
 */
export async function fetchActiveInvoiceCoveragePages(orderIds: string[]) {
  const rows: ActiveInvoiceCoverageRow[] = [];
  if (orderIds.length === 0) return { data: rows, error: null };

  const uniqueOrderIds = [...new Set(orderIds)];
  for (const orderIdChunk of chunkIds(uniqueOrderIds, INVOICE_COVERAGE_ID_CHUNK_SIZE)) {
    for (let from = 0; ;) {
      const { data, error } = await supabase
        .from('invoices')
        .select('id, order_id, delivery_id, total_amount_cents, invoice_type, status, deleted_at, invoice_group_id')
        .in('order_id', orderIdChunk)
        .not('status', 'in', '("voided","cancelled")')
        .is('deleted_at', null)
        .order('id', { ascending: true })
        .range(from, from + INVOICE_COVERAGE_PAGE_SIZE - 1);

      if (error) return { data: null, error };
      // A page with no list is a failed read, not "no invoices": callers would show
      // every order as 0% invoiced or every delivery as unbilled (To-Do 10.5).
      if (!data) return { data: null, error: { message: PAGE_RETURNED_NO_LIST } };
      const page = data as ActiveInvoiceCoverageRow[];
      if (page.length === 0) break;
      rows.push(...page);
      from += page.length;
    }
  }

  return { data: rows, error: null };
}

const NON_COVERING_STATUSES = new Set(['voided', 'cancelled']);

export function activeInvoiceCountsTowardBilling(
  invoice: InvoiceBillingCoverage,
): boolean {
  return invoice.invoice_type !== 'credit_memo'
    && !NON_COVERING_STATUSES.has(invoice.status)
    && invoice.deleted_at === null;
}

/**
 * A return credit changes AR; it does not prove that the sale was billed.
 * Keep every order-level billing surface on the same active-sale predicate.
 */
export function activeInvoiceCoversOrder(
  invoice: InvoiceBillingCoverage,
  orderId: string,
): boolean {
  return invoice.order_id === orderId
    && activeInvoiceCountsTowardBilling(invoice);
}

/**
 * Mirrors the server-side delivery invoice guards. Credit memos reverse a sale;
 * they never prove that a delivery was billed.
 */
export function activeInvoiceCoversDelivery(
  invoice: DeliveryInvoiceCoverage,
  deliveryId: string,
  orderId: string,
): boolean {
  return activeInvoiceCoversOrder(invoice, orderId)
    && (invoice.delivery_id === deliveryId || invoice.delivery_id === null);
}

export interface DeliveryBillingRemainder {
  /** Units delivered on the lines that are not fully billed. */
  deliveredQty: number;
  unbilledQty: number;
  /** What Create Invoice would draft for those units. */
  unbilledCents: number;
  /**
   * These units' share of billing the order's whole rest (a whole-order invoice, rest_order). The rows of one order
   * add up to what the server drafts; unbilledCents rounds per delivery and can be a cent off (audit 2026-11-30, #2666).
   */
  orderRestCents: number;
}

/**
 * A4: completed deliveries an active invoice bills only in part (delivery_billing_remainders: delivered vs billed
 * units per order line; whole-order invoices count too). Returns only deliveries with units still unbilled, summed
 * over their short lines. Such a delivery stays on Unbilled even though an invoice covers it.
 */
export async function fetchDeliveryBillingRemainders(deliveryIds: string[]) {
  const remainders = new Map<string, DeliveryBillingRemainder>();
  for (const idChunk of chunkIds([...new Set(deliveryIds)], INVOICE_COVERAGE_ID_CHUNK_SIZE)) {
    // Paged by the rows returned, like the invoice read above: a server row cap must not drop short lines.
    for (let from = 0; ;) {
      const { data, error } = await supabaseUntyped
        .from('delivery_billing_remainders')
        .select('delivery_id, order_item_id, product_id, delivered_qty, unbilled_qty, unbilled_cents, order_rest_cents')
        .in('delivery_id', idChunk)
        .gt('unbilled_qty', 0)
        .order('delivery_id', { ascending: true })
        .order('order_item_id', { ascending: true })
        .order('product_id', { ascending: true })
        .range(from, from + INVOICE_COVERAGE_PAGE_SIZE - 1);
      if (error) return { data: null, error };
      if (!data) return { data: null, error: { message: PAGE_RETURNED_NO_LIST } };
      const page = data as Array<{ delivery_id: string; delivered_qty: number; unbilled_qty: number; unbilled_cents: number; order_rest_cents: number }>;
      if (page.length === 0) break;
      for (const row of page) {
        const sum = remainders.get(row.delivery_id) ?? { deliveredQty: 0, unbilledQty: 0, unbilledCents: 0, orderRestCents: 0 };
        sum.deliveredQty += Number(row.delivered_qty);
        sum.unbilledQty += Number(row.unbilled_qty);
        sum.unbilledCents += Number(row.unbilled_cents);
        sum.orderRestCents += Number(row.order_rest_cents);
        remainders.set(row.delivery_id, sum);
      }
      from += page.length;
    }
  }
  return { data: remainders, error: null };
}

/**
 * Audit 3 Dec on #2782: the completed deliveries every unit of which was returned before any of it was billed (some
 * units returned, none left unbilled). Nothing is left to bill, so they leave the Unbilled list, and Bill the rest
 * refuses them (UNBILLED_ALL_RETURNED). The server's test, _deliveries_all_returned_unbilled_20270416() (dashboard and
 * Month-End), on the same view. Units are compared at the view's 4 decimals.
 */
export async function fetchAllReturnedDeliveryIds(deliveryIds: string[]) {
  const seen = new Map<string, { returned: boolean; unbilled: boolean }>();
  for (const idChunk of chunkIds([...new Set(deliveryIds)], INVOICE_COVERAGE_ID_CHUNK_SIZE)) {
    for (let from = 0; ;) {
      const { data, error } = await supabaseUntyped
        .from('delivery_billing_remainders')
        .select('delivery_id, order_item_id, product_id, delivered_qty, billed_qty, unbilled_qty')
        .in('delivery_id', idChunk)
        .order('delivery_id', { ascending: true })
        .order('order_item_id', { ascending: true })
        .order('product_id', { ascending: true })
        .range(from, from + INVOICE_COVERAGE_PAGE_SIZE - 1);
      if (error) return { data: null, error };
      if (!data) return { data: null, error: { message: PAGE_RETURNED_NO_LIST } };
      const page = data as Array<{ delivery_id: string; delivered_qty: number; billed_qty: number; unbilled_qty: number }>;
      if (page.length === 0) break;
      for (const row of page) {
        const s = seen.get(row.delivery_id) ?? { returned: false, unbilled: false };
        const units = (n: number) => Math.round(Number(n) * 1e4);
        if (units(row.delivered_qty) - units(row.billed_qty) - units(row.unbilled_qty) > 0) s.returned = true;
        if (units(row.unbilled_qty) > 0) s.unbilled = true;
        seen.set(row.delivery_id, s);
      }
      from += page.length;
    }
  }
  return { data: new Set([...seen].filter(([, s]) => s.returned && !s.unbilled).map(([id]) => id)), error: null };
}

/**
 * A4: everything an order's whole-order invoice leaves unbilled, over all its completed deliveries; null on a failed
 * read. Its cents are the order's rest priced as the server drafts it (order_rest_cents), not the per-delivery sum.
 */
export async function fetchOrderBillingRemainder(orderId: string): Promise<DeliveryBillingRemainder | null> {
  const { data, error } = await supabaseUntyped
    .from('delivery_billing_remainders')
    .select('delivered_qty, unbilled_qty, order_rest_cents')
    .eq('order_id', orderId)
    .gt('unbilled_qty', 0);
  if (error || !data) return null;
  const rest = (data as Array<{ delivered_qty: number; unbilled_qty: number; order_rest_cents: number }>).reduce(
    (sum, row) => ({
      deliveredQty: sum.deliveredQty + Number(row.delivered_qty),
      unbilledQty: sum.unbilledQty + Number(row.unbilled_qty),
      orderRestCents: sum.orderRestCents + Number(row.order_rest_cents),
    }),
    { deliveredQty: 0, unbilledQty: 0, orderRestCents: 0 },
  );
  return { ...rest, unbilledCents: rest.orderRestCents };
}

const qty = (n: number) => String(Number(n.toFixed(4)));

/** "4 of 10 not billed ($160.00)" */
export function unbilledRemainderLabel(r: DeliveryBillingRemainder): string {
  return `${qty(r.unbilledQty)} of ${qty(r.deliveredQty)} not billed (${formatCents(r.unbilledCents)})`;
}
