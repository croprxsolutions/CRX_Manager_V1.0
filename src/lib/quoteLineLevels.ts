import type { BookingConfidence, QuoteLineLevel } from '../types';
import { sanitizeError } from './errorSanitizer';

/** A level a rep picks for a line: Firm, Maybe, or null = Just quoting. */
export type LinePick = BookingConfidence | null;

/**
 * The p_levels list set_quote_line_levels takes. A pick equal to the section's saved level stores null, so the
 * line follows its section; a different pick stores the line's own level ('none' = Just quoting). Unsaved lines
 * (no id) are left out: they have no row to set yet.
 */
export function lineLevelRequest(items: { id?: string }[], sectionSaved: string | null | undefined, pick: LinePick) {
  const level: QuoteLineLevel | null = pick === (sectionSaved ?? null) ? null : (pick ?? 'none');
  return items.filter((item): item is { id: string } => !!item.id).map((item) => ({ item_id: item.id, level }));
}

export interface LineLevelWarning { product_id: string; product_name: string; short_by: number; other_customers: string[] }

/** One toast line per short product: saved anyway, the rep is told whose holds use the stock. */
export function lineLevelWarningText(warnings: LineLevelWarning[]): string | null {
  if (!warnings.length) return null;
  return warnings.map((w) => {
    const others = w.other_customers.length ? `; held for ${w.other_customers.join(', ')}` : '';
    return `${w.product_name} is short by ${w.short_by}${others}`;
  }).join('. ') + '. Saved as Firm anyway.';
}

const MESSAGES: [RegExp, string][] = [
  [/^QUOTE_STALE_WRITE/, 'This quote changed since you opened it. Reload it, then set the level again.'],
  [/^CONFIDENCE_VIA_REVISE/, 'Another rep\'s booking: an admin or its rep changes Firm / Maybe / Just quoting.'],
  [/^BOOKING_CLOSED/, 'This booking is closed, so its lines\' levels can no longer change.'],
];

/** The server's refusal in plain words; the codes below already name the product or section in plain words. */
export function lineLevelErrorMessage(err: unknown): string {
  const message = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : String(err ?? '');
  const known = MESSAGES.find(([pattern]) => pattern.test(message));
  if (known) return known[1];
  if (/^(LINE_ALREADY_DRAWN|LINE_DRAW_WOULD_MOVE|LINE_UNIT_CHECK|LINE_PRODUCT_INACTIVE|ROLLOVER_LEVELS_AFTER_SEND|ROLLOVER_SOURCE_LEVELS_LOCKED|CUSTOMER_CHANGE_LINE_DRAWN):/.test(message)) return message.slice(message.indexOf(':') + 1).trim();
  return sanitizeError(err);
}
