import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { formatCents } from '../../lib/money';
import { compareToQuote, quotePriceNote, type QuotePriceForLine } from '../../lib/quotePriceMismatch';
import { signedPerUnit } from '../../lib/quotePriceScreens';

interface Props {
  /** The lookup's answer; undefined while it loads or after it failed (no note then). */
  quote: QuotePriceForLine | null | undefined;
  /** The line's price in whole cents, or null when it cannot be read exactly. */
  chargedCents: number | null;
  productName: string;
  /**
   * The line as Use sees it: customer, line identity (never its position), product, unit, quote line and anything
   * else that makes it another line. A late answer is applied only if this and the price are unchanged since the press.
   */
  lineKey: string;
  /** Asks the lookup again now; the page shows its answer as the new note. */
  recheck: () => Promise<QuotePriceForLine | null>;
  /** Sets the line price to the quoted one through the page's own price path. */
  onUse: (cents: number) => void;
  /** Spacing from the page, on the note itself, so a line with no note takes no room. */
  className?: string;
  /** While the page saves: the button is off so the price cannot change mid-save. */
  disabled?: boolean;
}

const CHANGED = 'The quote changed. Check the new price.';
const FAILED = "Couldn't check the quote. Try again.";

/**
 * T1.4: the note on a sale line whose price differs from the customer's presented quote (board MisOrder). Information
 * only: it never stops a save. A quote in another unit gets a grey "not compared" note and no button. Use $X asks the
 * lookup again and applies the price only when the fresh answer still quotes exactly that price (R74): the note may
 * be an answer from earlier, the price applied never is.
 */
export default function QuotePriceNote({ quote, chargedCents, productName, lineKey, recheck, onUse, className = '', disabled = false }: Props) {
  const [busy, setBusy] = useState(false);
  // The message belongs to the price it was shown for: a new price on the line clears it.
  const [message, setMessage] = useState<{ text: string; forCents: number | null } | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The line as it is now, for the answer to a press: its write goes through the page's newest onUse (I1).
  // Updated before paint, so no frame sees the old line's key or handler.
  const latest = useRef({ lineKey, chargedCents, onUse, disabled });
  useLayoutEffect(() => { latest.current = { lineKey, chargedCents, onUse, disabled }; });

  async function use(pressed: number) {
    const at = { lineKey, chargedCents };
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await recheck();
      // Another line, a price typed meanwhile, or a price field no longer editable (saving, price later): the answer
      // is dropped; that line's note comes from its own lookup.
      if (!mounted.current || latest.current.disabled || latest.current.lineKey !== at.lineKey || latest.current.chargedCents !== at.chargedCents) return;
      const apply = latest.current.onUse;
      if (fresh?.comparable && fresh.price_cents === pressed) apply(pressed);
      else setMessage({ text: CHANGED, forCents: chargedCents });
    } catch {
      if (mounted.current && latest.current.lineKey === at.lineKey) setMessage({ text: FAILED, forCents: chargedCents });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  let note: ReactNode = null;
  if (quote && chargedCents !== null && !quote.comparable) {
    // Only a quote in another unit says so; two prices for the line's unit (conflicting_prices) shows nothing.
    if (quote.not_comparable_reason === 'different_unit' && quote.price_cents !== null) {
      note = (
        <p role="status" className={`${className} flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-[13px] text-secondary`}>
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Quoted {formatCents(quote.price_cents)} per {quote.unit_size} on {quote.quote_number}; different unit, not compared.
        </p>
      );
    }
  } else if (quote && chargedCents !== null) {
    const c = compareToQuote(chargedCents, quote);
    const sentence = quotePriceNote(c);
    const quotedCents = c.quotedCents;
    if (sentence && quotedCents !== null) {
      const quoted = formatCents(quotedCents);
      note = (
        <div role="status" className={`${className} flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800`}>
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-[200px] flex-1">
            <strong>{sentence}</strong>{' '}
            <span className="tabular-nums">({signedPerUnit(c.diffCents, quote.unit_size)})</span>
          </span>
          <button
            type="button"
            aria-label={`Use the quoted ${quoted} for ${productName}`}
            aria-busy={busy}
            onClick={() => { void use(quotedCents); }}
            disabled={disabled || busy}
            className="min-h-11 disabled:cursor-not-allowed disabled:opacity-50 w-full whitespace-nowrap rounded-lg border border-amber-300 bg-white px-3 text-[13px] font-medium text-amber-800 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green sm:w-auto"
          >
            {busy ? 'Checking…' : `Use ${quoted}`}
          </button>
        </div>
      );
    }
  }
  const shown = message && message.forCents === chargedCents
    ? <p role="alert" className={`${className} text-[13px] font-medium text-amber-800`}>{message.text}</p>
    : null;
  if (!note && !shown) return null;
  return <>{note}{shown}</>;
}
