import { formatExactCents } from './money';

/** What get_quote_price_for_line returns for a line (NULL when the customer has no presented quote for the product). */
export interface QuotePriceForLine {
  quote_id: string;
  quote_number: string;
  quote_item_id: string;
  price_cents: number | null;
  unit_size: string | null;
  comparable: boolean;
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
  const comparable = !!quote && quote.comparable && quote.price_cents !== null;
  if (!quote || !comparable) {
    return { mismatch: false, comparable: false, quotedCents: quote?.price_cents ?? null, chargedCents, diffCents: 0, quoteNumber: quote?.quote_number ?? null };
  }
  const quotedCents = quote.price_cents as number;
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
