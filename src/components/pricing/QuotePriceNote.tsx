import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { formatCents } from '../../lib/money';
import PossibleQuotePrices from './PossibleQuotePrices';
import { cantTellHeading, compareToQuote, quotePriceNote, type QuotePriceAnswer } from '../../lib/quotePriceMismatch';
import { signedPerUnit } from '../../lib/quotePriceScreens';

interface Props {
  /** The lookup's answer; undefined while it loads or after it failed (no note then). */
  quote: QuotePriceAnswer | null | undefined;
  /** The line's price in whole cents, or null when it cannot be read exactly. */
  chargedCents: number | null;
  productName: string;
  /**
   * The line as Use sees it: customer, line identity (never its position), product, unit, quote line and anything
   * else that makes it another line. A late answer is applied only if this and the price are unchanged since the press.
   */
  lineKey: string;
  /** Asks the lookup again now; the page shows its answer as the new note. */
  /** Undefined: the page dropped the answer (its line can no longer be compared); nothing is applied or said. */
  recheck: () => Promise<QuotePriceAnswer | null | undefined>;
  /** Sets the line price to the quoted one through the page's own price path. */
  onUse: (cents: number) => void;
  /** Spacing from the page, on the note itself, so a line with no note takes no room. */
  className?: string;
  /** While the page saves: the button is off so the price cannot change mid-save. */
  disabled?: boolean;
  /** A line already on an order or invoice: sending the quote again does not settle its price, changing it does. */
  savedLine?: boolean;
}

const CHANGED = 'The quote changed. Check the new price.';
const FAILED = "Couldn't check the quote. Try again.";

const GREY = 'flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 text-[13px] text-secondary';

/**
 * No one quoted price to compare with, so grey and no button: a quote in another unit, or every price the customer could
 * have when it is not certain which they got. Two prices for the line's unit (conflicting_prices) shows nothing.
 */
function NotCompared({ quote, chargedCents, savedLine, className }: { quote: QuotePriceAnswer; chargedCents: number; savedLine: boolean; className: string }) {
  if (quote.not_comparable_reason === 'different_unit') {
    return (
      <p role="status" className={`${className} ${GREY} py-2`}>
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        Quoted {formatCents(quote.price_cents)} per {quote.unit_size} on {quote.quote_number}; different unit, not compared.
      </p>
    );
  }
  const heading = cantTellHeading(chargedCents, quote);
  if (!heading || quote.not_comparable_reason !== 'cant_tell') return null;
  return (
    <div role="status" className={`${className} ${GREY} py-2.5`}>
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <strong className="block font-semibold text-nav-dark">{heading}</strong>
        <PossibleQuotePrices prices={quote.possible_prices} className="my-1" />
        <p>
          {savedLine ? "Ask the customer which price they have. If it's different, change the price here. This note doesn't stop you saving."
            : 'Ask the customer which price they have, or email the right quote again. If you showed it to them yourself, mark it as presented. You can still save.'}
        </p>
      </div>
    </div>
  );
}

/**
 * T1.4: the note on a sale line whose price differs from the customer's presented quote (board MisOrder). Information
 * only: it never stops a save. A quote in another unit gets a grey "not compared" note and no button, and so does a line
 * whose quoted price is not certain: it lists every price the customer could have (board MisTellAll). Use $X asks the
 * lookup again and applies the price only when the fresh answer still quotes exactly that price (R74): the note may
 * be an answer from earlier, the price applied never is.
 */
export default function QuotePriceNote({ quote, chargedCents, productName, lineKey, recheck, onUse, className = '', disabled = false, savedLine = false }: Props) {
  const [busy, setBusy] = useState(false);
  // The message belongs to the price it was shown for: a new price on the line clears it.
  const [message, setMessage] = useState<{ text: string; forCents: number | null; forKey: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The line as it is now, for the answer to a press: its write goes through the page's newest onUse (I1).
  // Updated before paint, so no frame sees the old line's key or handler.
  // Any change of the line or its price after a press cancels that press, even if it later changes back (item 3).
  const latest = useRef({ lineKey, chargedCents, onUse, disabled });
  const press = useRef(0);
  useLayoutEffect(() => {
    if (latest.current.lineKey !== lineKey || latest.current.chargedCents !== chargedCents) press.current += 1;
    latest.current = { lineKey, chargedCents, onUse, disabled };
  });

  async function use(pressed: number) {
    const at = { lineKey, chargedCents, id: ++press.current };
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await recheck();
      // Another line, a price typed meanwhile, or a price field no longer editable (saving, price later): the answer
      // is dropped; that line's note comes from its own lookup.
      if (fresh === undefined || !mounted.current || latest.current.disabled || press.current !== at.id) return;
      const apply = latest.current.onUse;
      if (fresh?.comparable && fresh.price_cents === pressed) apply(pressed);
      else setMessage({ text: CHANGED, forCents: at.chargedCents, forKey: at.lineKey });
    } catch {
      if (mounted.current && press.current === at.id) setMessage({ text: FAILED, forCents: at.chargedCents, forKey: at.lineKey });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  let note: ReactNode = null;
  if (quote && chargedCents !== null && !quote.comparable) {
    note = <NotCompared quote={quote} chargedCents={chargedCents} savedLine={savedLine} className={className} />;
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
  const shown = message && message.forCents === chargedCents && message.forKey === lineKey
    ? <p role="alert" className={`${className} text-[13px] font-medium text-amber-800`}>{message.text}</p>
    : null;
  if (!note && !shown) return null;
  return <>{note}{shown}</>;
}
