import type { QuoteVersion } from '../types';
import { RpcErrorCodes, rpcCodeDetail } from './db';

/** The lock's refusal (QUOTE_RESEND_REQUIRED) carries a plain-English instruction after its token. */
export function resendRequiredMessage(err: unknown): string {
  return rpcCodeDetail(err, RpcErrorCodes.QUOTE_RESEND_REQUIRED)
    || 'This quote changed after it was last sent. Send it to the customer again, or rewind it to the version last sent, then try again.';
}

/** The refusal of a line raised above the quantity last sent (_expired_quote_raised_line): it says what to do, and a re-send is refused too. */
export const isRaisedLineRefusal = (message: string) => message.includes('so only what was sent keeps that price. ');

/** The one price refusal on screen: it stays until closed, and the next answer (another refusal, or it worked) takes its place. */
export const PRICE_REFUSAL_KEY = 'price-refusal';
export const PRICE_REFUSAL_TOAST = { sticky: true, key: PRICE_REFUSAL_KEY };

/** Who is reading a price refusal, so it only names steps this person can take. */
export interface RefusalReader {
  /** The quote is sent: nothing on it changes until Revise quote is pressed. */
  locked: boolean;
  /** An admin, or the rep who made the quote: save_quote and create_quote_version let nobody else change its quantities or send it. */
  mayRevise: boolean;
  creatorName?: string;
  /** Revise quote sits under the "..." menu there. */
  isPhone: boolean;
  /** With no email address the quote can only be marked as presented, which needs Revise quote. */
  canEmail: boolean;
  /** Without the Jobs page the rep cannot cancel a job. */
  canOpenJobs: boolean;
}

/** What comes before the steps of a price refusal: Revise quote on a locked quote, or who to ask. */
export function refusalLead(message: string, reader: RefusalReader): string {
  // A pass with a job stays locked after Revise, and any rep can make the new quote. Other logins get "Ask the office".
  if (message.includes('Its pass has a job') || message.endsWith('Ask the office.')) return '';
  if (!reader.mayRevise) return `Ask ${reader.creatorName || 'the rep who made this quote'} or an admin: only they can change and send this quote. `;
  // "Expires" can only be changed on a revised quote, so a picked date that has passed is never only a send.
  const onlySend = /\. Send the quote (?:to the customer )?again, then /.test(message) && !message.includes('The expiry date picked');
  if (!reader.locked || (onlySend && reader.canEmail)) return '';
  return `Press Revise quote first${reader.isPhone ? ' (under the "..." menu)' : ''}. `;
}

/** The server's refusal cut to what is wrong and the next step, every number kept. Words it does not know stay as they are. */
export function refusalSteps(message: string, reader: Pick<RefusalReader, 'canOpenJobs'>): string {
  return message
    .replace(/This quote's prices ended ([^,]+, \d{4}), so only what was sent keeps that price\. /, 'Prices ended $1. ')
    .replace('A job takes the whole line and ', '')
    .replace(/at today's price \((\$[\d.]+)\)/, "at today's $1")
    // The server's "job" includes a completed one, which nobody can cancel.
    .replace(', or cancel that job first.', `. Or ${reader.canOpenJobs ? '' : 'ask the office to '}cancel that job first, if it is not completed.`);
}

// The screen's view of the sent-price lock (migration 20261027040000). The database check
// `_assert_quote_prices_as_sent` stays the authority; these mirror it so the page can say in advance
// what Convert, Partial Order and Schedule Job will refuse.

type SentItem = QuoteVersion['snapshot_data']['sections'][number]['items'][number];

export interface PriceLockLine {
  /** The saved quote_items id the page loaded for this line; absent for a line added since. */
  id?: string;
  product_id: string;
  price_per_unit: number;
  /** The price this line had when it was last loaded or saved; absent for a line added since. */
  saved_price_per_unit?: number;
}

/** One quote_price_changes row: a price change save_quote recorded on a sent line. */
export interface QuotePriceChange {
  id: number;
  quote_item_id: string;
  product_id: string;
  new_price_cents: number;
  sent_version: number | null;
  grower_confirmed_by: string | null;
}

/** How one line compares with the version last sent: unchanged (null), not sent, or a different price. */
export type SentLineState = null | { kind: 'new' } | { kind: 'price'; sentCents: number };

export type UnsentQuoteChange = null | 'unreadable' | 'customer' | 'prices';

// Both sides are dollars with at most two decimals (a CHECK keeps quote prices at cent scale).
const toCents = (dollars: number) => Math.round(dollars * 100);

/** Whether two cent-scale dollar prices are the same number of cents. */
export function samePrice(a: number, b: number): boolean {
  return toCents(a) === toCents(b);
}

export function sentItemsOf(version: QuoteVersion | null): SentItem[] {
  return version ? version.snapshot_data.sections.flatMap((section) => section.items) : [];
}

/** Versions written since 20261027040000 name every line; older ones are matched by product. */
function sentItemsCarryLineIds(sentItems: SentItem[]): boolean {
  return sentItems.length > 0 && sentItems.every((item) => Boolean(item.quote_item_id));
}

export function sentLineState(sentItems: SentItem[], line: PriceLockLine): SentLineState {
  if (sentItemsCarryLineIds(sentItems)) {
    const sent = sentItems.find((item) => item.quote_item_id === line.id && item.product_id === line.product_id);
    if (!sent) return { kind: 'new' };
    return samePrice(sent.price_per_unit, line.price_per_unit)
      ? null
      : { kind: 'price', sentCents: toCents(sent.price_per_unit) };
  }
  const sameProduct = sentItems.filter((item) => item.product_id === line.product_id);
  if (sameProduct.length === 0) return { kind: 'new' };
  return sameProduct.some((item) => toCents(item.price_per_unit) === toCents(line.price_per_unit))
    ? null
    : { kind: 'price', sentCents: toCents(sameProduct[0].price_per_unit) };
}

/**
 * Whether the quote needs to be sent again before it is billed: the newest version cannot be read
 * here, the customer changed, or a line differs from the version last sent. For a version without
 * line ids the lines must also pair one to one by product, as the database requires.
 */
export function unsentQuoteChange(args: {
  lastSent: QuoteVersion | null;
  newestVersionNumber: number;
  customerId: string;
  lines: PriceLockLine[];
  /** This quote's recorded price changes (quote_price_changes). */
  priceChanges: QuotePriceChange[];
}): UnsentQuoteChange {
  const { lastSent, newestVersionNumber, customerId, lines, priceChanges } = args;
  if (newestVersionNumber === 0) return null;
  if (!lastSent || lastSent.version_number < newestVersionNumber) return 'unreadable';
  if (customerId && lastSent.snapshot_data.quote.customer_id !== customerId) return 'customer';
  const sentItems = sentItemsOf(lastSent);
  if (!sentItemsCarryLineIds(sentItems)) {
    const repeats = (productIds: string[]) => new Set(productIds).size !== productIds.length;
    if (lines.length !== sentItems.length
      || repeats(lines.map((line) => line.product_id))
      || repeats(sentItems.map((item) => item.product_id))) {
      return 'prices';
    }
  }
  // A changed price on a line the customer was sent needs no re-send when save_quote recorded it
  // since this version was sent (20261029120000, 20261101100000); a raise also needs the grower's
  // tick at that price or higher. A new line, or a version without line ids, still does.
  const carriesIds = sentItemsCarryLineIds(sentItems);
  return lines.some((line) => {
    const state = sentLineState(sentItems, line);
    if (state === null) return false;
    if (!carriesIds || state.kind !== 'price') return true;
    return !priceChangeRecorded(line, state.sentCents, lastSent.version_number, priceChanges);
  }) ? 'prices' : null;
}

function priceChangeRecorded(
  line: PriceLockLine,
  sentCents: number,
  sentVersion: number,
  priceChanges: QuotePriceChange[],
): boolean {
  // An unsaved price is recorded by the save that must come first, which refuses a raise
  // without the grower's tick.
  if (line.saved_price_per_unit !== undefined && !samePrice(line.saved_price_per_unit, line.price_per_unit)) return true;
  const cents = toCents(line.price_per_unit);
  const rows = priceChanges.filter((c) => c.quote_item_id === line.id && c.product_id === line.product_id
    && c.sent_version === sentVersion);
  const latest = rows.reduce<QuotePriceChange | null>((a, c) => (a == null || c.id > a.id ? c : a), null);
  if (!latest || latest.new_price_cents !== cents) return false;
  return cents <= sentCents || rows.some((c) => c.grower_confirmed_by != null && c.new_price_cents >= cents);
}
