import { formatExactCents } from './money';
import { parseDollarsToCents } from './parseCents';

/** What get_quote_price_for_line returns for a line (NULL when the customer has no presented quote for the product). */
export interface QuotePriceForLine {
  quote_id: string;
  quote_number: string;
  quote_item_id: string;
  /** Never null: every answer, comparable or not, carries the sent price in whole cents. */
  price_cents: number;
  unit_size: string | null;
  comparable: boolean;
  /** Why the line is not compared: null whenever comparable is true. */
  not_comparable_reason: 'different_unit' | 'conflicting_prices' | null;
}

export interface QuotePriceComparison {
  mismatch: boolean;
  comparable: boolean;
  quotedCents: number | null;
  chargedCents: number;
  /** charged - quoted; 0 when there is nothing to compare. */
  diffCents: number;
  quoteNumber: string | null;
}

/**
 * Checks the lookup's answer (not NULL) before a screen shows it. Refused, so no note and no "Use $X": a missing or
 * mistyped key, a reason other than the two (or one that contradicts comparable), and a price that is not
 * non-negative whole cents surviving cents -> dollars -> cents exactly in JavaScript (Sol r1: 7,036,874,417,766,401
 * cents prints a neighbouring cent once divided by 100).
 */
/**
 * The RPC reply as it arrives: NULL is the real answer "no presented quote" (no note); anything else must pass
 * parseQuotePriceForLine. Screens call this, not parseQuotePriceForLine, on get_quote_price_for_line's data.
 */
export function parseQuotePriceAnswer(data: unknown): QuotePriceForLine | null {
  return data === null ? null : parseQuotePriceForLine(data);
}

/** One non-NULL answer; a NULL reply is handled first by parseQuotePriceAnswer (here it is malformed). */
export function parseQuotePriceForLine(value: unknown): QuotePriceForLine {
  const v = value as Record<string, unknown>;
  const cents = v?.price_cents;
  const exact = typeof cents === 'number' && Number.isSafeInteger(cents) && cents >= 0
    && Math.round((cents / 100) * 100) === cents && parseDollarsToCents(String(cents / 100)) === cents;
  const reason = v?.not_comparable_reason;
  const ok = typeof v === 'object' && v !== null && !Array.isArray(v)
    && typeof v.quote_id === 'string' && typeof v.quote_number === 'string' && typeof v.quote_item_id === 'string'
    && exact && (v.unit_size === null || typeof v.unit_size === 'string') && typeof v.comparable === 'boolean'
    && (v.comparable ? reason === null : reason === 'different_unit' || reason === 'conflicting_prices');
  if (!ok) throw new Error('get_quote_price_for_line returned a malformed answer');
  return v as unknown as QuotePriceForLine;
}

function assertCents(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`${label} must be whole cents, got ${value}`);
}

/**
 * Compares a line's price (whole cents) with the quote price the database found for it. A line with no quote price,
 * or quoted in another unit, is never a mismatch. The lookup knows nothing about the line itself, so a screen skips
 * booking-draw lines, invoice lines at their order line's price, pricing-pending lines and a split-bill payer's
 * invoice itself before showing a note (T1.4 R71).
 */
export function compareToQuote(chargedCents: number, quote: QuotePriceForLine | null): QuotePriceComparison {
  assertCents(chargedCents, 'chargedCents');
  const comparable = !!quote && quote.comparable;
  if (!quote || !comparable) {
    return { mismatch: false, comparable: false, quotedCents: quote?.price_cents ?? null, chargedCents, diffCents: 0, quoteNumber: quote?.quote_number ?? null };
  }
  const quotedCents = quote.price_cents;
  assertCents(quotedCents, 'quote price_cents');
  assertCents(chargedCents - quotedCents, 'the difference');
  return {
    mismatch: quotedCents !== chargedCents,
    comparable,
    quotedCents,
    chargedCents,
    diffCents: chargedCents - quotedCents,
    quoteNumber: quote.quote_number,
  };
}

/** The line note: "Quoted $8.50 on Q-1001; this line $7.25", or null when the line matches or cannot be compared. */
export function quotePriceNote(c: QuotePriceComparison): string | null {
  if (!c.mismatch || c.quotedCents === null) return null;
  // Integer maths (Sol r1): every safe integer of cents prints exactly.
  return `Quoted ${formatExactCents(BigInt(c.quotedCents))} on ${c.quoteNumber}; this line ${formatExactCents(BigInt(c.chargedCents))}`;
}
