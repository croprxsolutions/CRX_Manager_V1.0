// T1.4: what the sale screens need for the quote-price note (src/lib/quotePriceMismatch.ts). The note is a side note
// to a sale: lookups throw for the hook to swallow, and nothing here is saved, so it never stops or slows a save
// (Mason, 20 Dec: flag it, never block it).
import { assertRpcResult, supabase } from './db';
import { formatCents, formatCentsMinus } from './money';
import { parseDollarsToCents } from './parseCents';
import type { QuotePriceForLine } from './quotePriceMismatch';

/** A line to look up: its product, its unit (free text) and, for a line made from a quote, that quote line. */
export interface QuoteLookupLine {
  productId: string;
  unitSize: string | null;
  quoteItemId?: string | null;
}

/**
 * A typed dollar price as whole cents. A price with more than two decimals (or not a price) is null: the database
 * rounds it before it compares, so the screen would guess, and it shows no note instead.
 */
export function lineCents(dollars: number): number | null {
  if (!Number.isFinite(dollars) || dollars < 0) return null;
  const cents = parseDollarsToCents(String(dollars));
  return cents !== null && Number.isSafeInteger(cents) ? cents : null;
}

/** "+$15.00" or "−$62.50" (true minus sign). */
function signedCents(cents: number): string {
  return cents > 0 ? `+${formatCents(cents)}` : formatCentsMinus(cents);
}

/** "−$1.25/gal" or "+$0.25/gal". */
export function signedPerUnit(cents: number, unit: string | null): string {
  return `${signedCents(cents)}/${unit?.trim() || 'unit'}`;
}

function parseQuotePrice(value: unknown): QuotePriceForLine {
  const v = value as Record<string, unknown>;
  const ok = typeof v === 'object' && v !== null
    && typeof v.quote_id === 'string' && typeof v.quote_number === 'string' && typeof v.quote_item_id === 'string'
    // A price Use could not put on a dollar field and read back as the same cents is refused (no note, no Use).
    && (v.price_cents === null || (typeof v.price_cents === 'number' && lineCents(v.price_cents / 100) === v.price_cents))
    && (v.unit_size === null || typeof v.unit_size === 'string') && typeof v.comparable === 'boolean'
    && (v.comparable ? v.not_comparable_reason === null : v.not_comparable_reason === 'different_unit' || v.not_comparable_reason === 'conflicting_prices');
  if (!ok) throw new Error('get_quote_price_for_line returned a malformed answer');
  return v as unknown as QuotePriceForLine;
}

/** The quote price the database finds for a line, or null when the customer has no presented quote for it. */
export async function fetchQuotePriceForLine(customerId: string, line: QuoteLookupLine): Promise<QuotePriceForLine | null> {
  const { data, error } = await supabase.rpc('get_quote_price_for_line', {
    p_customer_id: customerId,
    p_product_id: line.productId,
    p_unit_size: line.unitSize,
    p_quote_item_id: line.quoteItemId ?? undefined,
  });
  if (error) throw error;
  // NULL is a real answer here (no quote), so the reply is only asserted when there is one.
  return data === null ? null : parseQuotePrice(assertRpcResult(data, 'get_quote_price_for_line'));
}

/**
 * The order lines (of those given) an invoice may look up the quote for: their order is found, is not a booking draw
 * (that sale carries the quote's price), and is the invoice customer's own order. A split-bill payer's invoice
 * (its customer is not the order's) is never looked up: whose quote applies to a payer is not decided (R71).
 */
export async function quoteCheckedOrderItemIds(orderItemIds: string[], customerId: string): Promise<Set<string>> {
  if (orderItemIds.length === 0) return new Set();
  const lines = await supabase.from('order_items').select('id, order_id').in('id', orderItemIds);
  if (lines.error) throw lines.error;
  const orderIds = [...new Set((lines.data ?? []).map((l) => l.order_id))];
  if (orderIds.length === 0) return new Set();
  const orders = await supabase.from('orders').select('id, booking_draw, customer_id').in('id', orderIds);
  if (orders.error) throw orders.error;
  const checked = new Set((orders.data ?? []).filter((o) => !o.booking_draw && o.customer_id === customerId).map((o) => o.id));
  return new Set((lines.data ?? []).filter((l) => checked.has(l.order_id)).map((l) => l.id));
}
