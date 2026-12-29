import { formatCents, formatExactCents } from './money';
import { parseDollarsToCents } from './parseCents';
import { parseLocalDate } from './dateUtils';

/** The answer with one known quoted price: what the screens compare with, and what "Use $X" applies. */
export interface QuotePriceForLine {
  quote_id: string;
  quote_number: string;
  quote_item_id: string;
  /** Never null here: comparable or not, the sent price in whole cents. */
  price_cents: number;
  unit_size: string | null;
  comparable: boolean;
  /** Why the line is not compared: null whenever comparable is true. */
  not_comparable_reason: 'different_unit' | 'conflicting_prices' | null;
}

const PRICE_WORDS = {
  sent: 'sent',
  presented: 'presented',
  email_failed: 'email failed',
  email_failed_then_sent: 'email failed, then sent',
  email_not_confirmed: 'email not confirmed',
  saved_not_sent: 'saved, not sent',
} as const;

/** One price the customer could have, and what is known about how it reached them. */
export interface PossibleQuotePrice {
  quote_id: string;
  quote_number: string;
  price_cents: number;
  unit_size: string | null;
  /** False: this price is per another unit than the line's, so it never counts as equal to the line. */
  same_unit: boolean;
  /** YYYY-MM-DD, the business day. */
  on_date: string;
  words: keyof typeof PRICE_WORDS;
}

/** Which price the customer got is not certain: no number, but every price they could have, oldest first per quote. */
export interface CantTellQuotePrice {
  quote_id: null;
  quote_number: null;
  quote_item_id: null;
  price_cents: null;
  unit_size: null;
  comparable: false;
  not_comparable_reason: 'cant_tell';
  possible_prices: PossibleQuotePrice[];
}

/** What get_quote_price_for_line returns for a line (NULL when the customer has no presented quote for the product). */
export type QuotePriceAnswer = QuotePriceForLine | CantTellQuotePrice;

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
 * mistyped key, a reason other than the three (or one that contradicts comparable), and a price that is not
 * non-negative whole cents surviving cents -> dollars -> cents exactly in JavaScript (Sol r1: 7,036,874,417,766,401
 * cents prints a neighbouring cent once divided by 100).
 */
/**
 * The RPC reply as it arrives: NULL is the real answer "no presented quote" (no note); anything else must pass
 * parseQuotePriceForLine. Screens call this, not parseQuotePriceForLine, on get_quote_price_for_line's data.
 */
export function parseQuotePriceAnswer(data: unknown): QuotePriceAnswer | null {
  return data === null ? null : parseQuotePriceForLine(data);
}

const isExactCents = (cents: unknown) => typeof cents === 'number' && Number.isSafeInteger(cents) && cents >= 0
  && Math.round((cents / 100) * 100) === cents && parseDollarsToCents(String(cents / 100)) === cents;

function isPossiblePrice(value: unknown): value is PossibleQuotePrice {
  const p = value as Record<string, unknown> | null;
  return typeof p === 'object' && p !== null && typeof p.quote_id === 'string' && typeof p.quote_number === 'string' && isExactCents(p.price_cents)
    && (p.unit_size === null || typeof p.unit_size === 'string') && typeof p.same_unit === 'boolean'
    && typeof p.on_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.on_date) && typeof p.words === 'string' && Object.hasOwn(PRICE_WORDS, p.words);
}

const isCantTell = (v: Record<string, unknown>) => v?.not_comparable_reason === 'cant_tell' && v.comparable === false && v.price_cents === null
  && Array.isArray(v.possible_prices) && v.possible_prices.length > 0 && v.possible_prices.every(isPossiblePrice);

/** One non-NULL answer; a NULL reply is handled first by parseQuotePriceAnswer (here it is malformed). */
export function parseQuotePriceForLine(value: unknown): QuotePriceAnswer {
  const v = value as Record<string, unknown>;
  if (isCantTell(v)) return v as unknown as CantTellQuotePrice;
  const reason = v?.not_comparable_reason;
  const ok = typeof v === 'object' && v !== null && !Array.isArray(v)
    && typeof v.quote_id === 'string' && typeof v.quote_number === 'string' && typeof v.quote_item_id === 'string'
    && isExactCents(v.price_cents) && (v.unit_size === null || typeof v.unit_size === 'string') && typeof v.comparable === 'boolean'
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
export function compareToQuote(chargedCents: number, quote: QuotePriceAnswer | null): QuotePriceComparison {
  assertCents(chargedCents, 'chargedCents');
  if (!quote?.comparable) {
    return { mismatch: false, comparable: false, quotedCents: quote?.price_cents ?? null, chargedCents, diffCents: 0, quoteNumber: quote?.quote_number ?? null };
  }
  const quotedCents = quote.price_cents;
  assertCents(quotedCents, 'quote price_cents');
  assertCents(chargedCents - quotedCents, 'the difference');
  return {
    mismatch: quotedCents !== chargedCents,
    comparable: true,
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

/** "sent", "email failed, then sent"... as the note, the report and the CSV say it. */
export const priceWords = (p: PossibleQuotePrice): string => PRICE_WORDS[p.words];

/** "per qt" when the price is in another unit than the line, else empty. */
export const possiblePriceUnit = (p: PossibleQuotePrice): string => (!p.same_unit && p.unit_size?.trim() ? `per ${p.unit_size.trim()}` : '');

/** "$12.00", or "$2.50 per qt" in another unit than the line. */
export const possiblePriceText = (p: PossibleQuotePrice): string => [formatCents(p.price_cents), possiblePriceUnit(p)].filter(Boolean).join(' ');

/** "Dec 27" */
export const possiblePriceDate = (p: PossibleQuotePrice): string => parseLocalDate(p.on_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** The prices under their quotes, both in the database's order. */
export function possiblePricesByQuote(prices: PossibleQuotePrice[]) {
  const quotes = new Map<string, { quoteId: string; quoteNumber: string; prices: PossibleQuotePrice[] }>();
  for (const p of prices) {
    const quote = quotes.get(p.quote_id) ?? { quoteId: p.quote_id, quoteNumber: p.quote_number, prices: [] };
    quote.prices.push(p);
    quotes.set(p.quote_id, quote);
  }
  return [...quotes.values()];
}

/**
 * The note's heading for a line whose quoted price is not certain, or null when there is nothing to say: whichever price
 * the customer has, it is the line's. A price in another unit is never equal.
 */
export function cantTellHeading(chargedCents: number, quote: QuotePriceAnswer | null): string | null {
  if (quote?.not_comparable_reason !== 'cant_tell') return null;
  const prices = quote.possible_prices;
  if (prices.every((p) => p.same_unit && p.price_cents === chargedCents)) return null;
  const onlyUnconfirmed = prices.length === 1 && prices[0].words !== 'sent' && prices[0].words !== 'presented';
  return onlyUnconfirmed ? "Can't tell if the customer got this price" : "Can't tell which price the customer got";
}
