// T1.4: what the sale screens need for the quote-price note (src/lib/quotePriceMismatch.ts). The note is a side note
// to a sale: lookups throw for the hook to swallow, and a reason is sent after its order is saved, so it never stops
// or slows a save (Mason, 20 Dec: flag it, never block it).
import { Sentry } from './sentry';
import { toSentryError } from './sentryError';
import { generateIdempotencyKey } from './idempotency';
import { assertRpcResult, supabase } from './db';
import { formatCents, formatCentsMinus } from './money';
import { parseDollarsToCents } from './parseCents';
import { parseQuotePriceAnswer, type QuotePriceAnswer } from './quotePriceMismatch';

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
  // 1e-7 prints as "1e-7" and would read as 0 cents: a price that is not exactly these cents has no note (item 7).
  return cents !== null && Number.isSafeInteger(cents) && cents / 100 === dollars ? cents : null;
}

/** "+$15.00" or "−$62.50" (true minus sign). */
export function signedCents(cents: number): string {
  return cents > 0 ? `+${formatCents(cents)}` : formatCentsMinus(cents);
}

/** "−$1.25/gal" or "+$0.25/gal". */
export function signedPerUnit(cents: number, unit: string | null): string {
  return `${signedCents(cents)}/${unit?.trim() || 'unit'}`;
}

/** The quote price the database finds for a line, or null when the customer has no presented quote for it. */
export async function fetchQuotePriceForLine(customerId: string, line: QuoteLookupLine): Promise<QuotePriceAnswer | null> {
  const { data, error } = await supabase.rpc('get_quote_price_for_line', {
    p_customer_id: customerId,
    p_product_id: line.productId,
    p_unit_size: line.unitSize,
    p_quote_item_id: line.quoteItemId ?? undefined,
  });
  if (error) throw error;
  // NULL is a real answer here (no quote), so the reply is only asserted when there is one. A malformed answer
  // throws (the shared parser), which the hook treats as a failed lookup: no note, no Use.
  return data === null ? null : parseQuotePriceAnswer(assertRpcResult(data, 'get_quote_price_for_line'));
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

/**
 * Whether a reason has a character a person can see: the rule of set_price_mismatch_reasons, which refuses the whole list
 * when one has none. Spaces of every kind and zero-width marks do not count.
 */
export const hasVisibleText = (text: string) => /[^\u034f\s\u00ad\u180e\u200b-\u200f\u2060-\u2064\u3164]/.test(text);

/** A reason typed for an order line: an existing line carries its id; a line new in this save has none yet. */
export interface OrderLineReason {
  lineId?: string;
  productId: string;
  unitSize: string | null;
  quantity: number;
  chargedCents: number;
  /** The quoted price the prompt showed: the database keeps the reason only if it kept the same one. */
  quotedCents: number;
  reason: string;
}

/** `work`, asked again after 1 and 4 seconds when it fails. */
async function threeTries<T>(work: () => Promise<T>): Promise<T> {
  for (const wait of [1000, 4000]) {
    try { return await work(); } catch { await new Promise((next) => setTimeout(next, wait)); }
  }
  return work();
}

/**
 * Saves the reasons typed for an order's lines. set_price_mismatch_reasons keeps the first reason for a line's pricing,
 * from an admin or the order's own rep, while the line is still at that price and that quoted
 * price. A save returns no line ids, so new lines are read back and matched by product and price, then by quantity; the
 * unit only breaks ties, because the database may rewrite it to the stock unit. Lines alike in all of these get their
 * reasons only when each has the same one; otherwise nobody can say whose it is, and none is sent: never a guess.
 * `existingLineIds` are the lines on the order before this save: a new line's reason never goes to one of them.
 * `orderVersion` is the order's version as the save answered it (order edit): the reasons are kept only while the order is still
 * at it. New Order's save answers none: its reasons are kept only while the order is as it was created.
 * True when every reason was kept, or there was none; false, never a throw, when one was not.
 */
export async function trySaveOrderLineReasons(
  orderId: string, reasons: OrderLineReason[], userId: string, existingLineIds: string[] = [], orderVersion?: number | null,
): Promise<boolean> {
  const typed = reasons.filter((r) => hasVisibleText(r.reason));
  if (typed.length === 0) return true;
  try {
    let added: { id: string; product_id: string | null; unit_size: string | null; total_units_needed: number; price_per_unit: number }[] = [];
    if (typed.some((r) => !r.lineId)) {
      const known = new Set([...existingLineIds, ...typed.map((r) => r.lineId)]);
      added = (await threeTries(async () => {
        const { data, error } = await supabase.from('order_items').select('id, product_id, unit_size, total_units_needed, price_per_unit').eq('order_id', orderId);
        if (error) throw error;
        return data ?? [];
      })).filter((l) => !known.has(l.id));
    }
    const unit = (u: string | null) => (u ?? '').trim().toLowerCase();
    const fitting = (r: OrderLineReason) => {
      let fits = added.filter((l) => l.product_id === r.productId && lineCents(Number(l.price_per_unit)) === r.chargedCents);
      if (fits.length > 1) fits = fits.filter((l) => Number(l.total_units_needed) === r.quantity);
      const sameUnit = fits.filter((l) => unit(l.unit_size) === unit(r.unitSize));
      return (sameUnit.length > 0 ? sameUnit : fits).map((l) => l.id);
    };
    const newLines = typed.filter((r) => !r.lineId).map((r) => ({ r, ids: fitting(r) }));
    const newLineId = (r: OrderLineReason) => {
      const ids = newLines.find((n) => n.r === r)?.ids ?? [];
      const alike = newLines.filter((n) => n.ids.some((id) => ids.includes(id)));
      return alike.length === ids.length && alike.every((n) => n.r.reason.trim() === r.reason.trim()) ? ids[alike.findIndex((n) => n.r === r)] : undefined;
    };
    const entries = typed.flatMap((r) => {
      const lineId = r.lineId ?? newLineId(r);
      return lineId ? [{ line_id: lineId, reason: r.reason.trim(), charged_cents: r.chargedCents, quoted_cents: r.quotedCents,
        ...(orderVersion ? { order_version: orderVersion } : {}) }] : [];
    });
    if (entries.length === 0) return false;
    const key = generateIdempotencyKey('set_price_mismatch_reasons', userId);
    const kept = await threeTries(async () => {
      // eslint-disable-next-line local-rules/idempotency-key-from-hook -- not fresh per try: `key` is made once, above, and all three tries send it
      const { data, error } = await supabase.rpc('set_price_mismatch_reasons', { p_entries: entries, p_performed_by: userId, p_idempotency_key: key });
      if (error) throw error;
      return assertRpcResult<number>(data, 'set_price_mismatch_reasons');
    });
    return kept === typed.length;
  } catch (error) {
    Sentry.captureException(toSentryError(error), { extra: { context: 'order_price_reasons' } });
    return false;
  }
}
