import { AlertTriangle, Info } from 'lucide-react';
import { formatCents } from '../../lib/money';
import { compareToQuote, quotePriceNote, type QuotePriceForLine } from '../../lib/quotePriceMismatch';
import { sameUnit, signedPerUnit } from '../../lib/quotePriceScreens';

interface Props {
  /** The lookup's answer; undefined while it loads or after it failed (no note then). */
  quote: QuotePriceForLine | null | undefined;
  /** The line's price in whole cents, or null when it cannot be read exactly. */
  chargedCents: number | null;
  lineUnit: string | null;
  productName: string;
  /** Sets the line price to the quoted one through the page's own price path. */
  onUse: (cents: number) => void;
  /** Spacing from the page, on the note itself, so a line with no note takes no room. */
  className?: string;
  /** While the page saves: the button is off so the price cannot change mid-save. */
  disabled?: boolean;
}

/**
 * T1.4: the note on a sale line whose price differs from the customer's presented quote (board MisOrder). Information
 * only: it never stops a save. A quote in another unit gets a grey "not compared" note and no button.
 */
export default function QuotePriceNote({ quote, chargedCents, lineUnit, productName, onUse, className = '', disabled = false }: Props) {
  if (!quote || chargedCents === null) return null;
  if (!quote.comparable) {
    // Not comparable in the same unit means the newest quote has two prices for it: no note rather than a wrong one.
    if (quote.price_cents === null || !lineUnit?.trim() || sameUnit(lineUnit, quote.unit_size)) return null;
    return (
      <p role="status" className={`${className} flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-[13px] text-secondary`}>
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        Quoted {formatCents(quote.price_cents)} per {quote.unit_size} on {quote.quote_number}; different unit, not compared.
      </p>
    );
  }
  const c = compareToQuote(chargedCents, quote);
  const sentence = quotePriceNote(c);
  if (!sentence || c.quotedCents === null) return null;
  const quoted = formatCents(c.quotedCents);
  const quotedCents = c.quotedCents;
  return (
    <div role="status" className={`${className} flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800`}>
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-[200px] flex-1">
        <strong>{sentence}</strong>{' '}
        <span className="tabular-nums">({signedPerUnit(c.diffCents, quote.unit_size)})</span>
      </span>
      <button
        type="button"
        aria-label={`Use the quoted ${quoted} for ${productName}`}
        onClick={() => onUse(quotedCents)}
        disabled={disabled}
        className="min-h-11 disabled:cursor-not-allowed disabled:opacity-50 w-full whitespace-nowrap rounded-lg border border-amber-300 bg-white px-3 text-[13px] font-medium text-amber-800 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green sm:w-auto"
      >
        Use {quoted}
      </button>
    </div>
  );
}
