import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { formatCents } from '../../lib/money';
import { compareToQuote, quotePriceNote, type QuotePriceForLine } from '../../lib/quotePriceMismatch';
import { quoteNoteKind, signedPerUnit } from '../../lib/quotePriceScreens';
import { DrawButton } from '../orders/BookingLineNotice';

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
  /** Undefined: the page dropped the answer (its line can no longer be compared); nothing is applied or said. */
  recheck: () => Promise<QuotePriceForLine | null | undefined>;
  /** Sets the line price to the quoted one through the page's own price path. */
  onUse: (cents: number) => void;
  /** Spacing from the page, on the note itself, so a line with no note takes no room. */
  className?: string;
  /** While the page saves: the button is off so the price cannot change mid-save. */
  disabled?: boolean;
  /** T1.6 (New Order): the quote is the line's open booking; "Create order from Q-… ↗" comes first and the wording says booking. */
  onDraw?: () => void;
  /**
   * T1.6 (New Order): told every message this note shows or clears, also when the answer arrives after the note itself
   * is gone (the fresh answer leaves the line no note), so the page can keep showing it in the note's place.
   */
  onMessage?: (message: QuoteNoteMessage | null) => void;
}

/** A Use press's message, for the price it was shown for. */
export interface QuoteNoteMessage { text: string; forCents: number | null }

const CHANGED = 'The quote changed. Check the new price.';
const FAILED = "Couldn't check the quote. Try again.";

/**
 * T1.4: the note on a sale line whose price differs from the customer's presented quote (board MisOrder). Information
 * only: it never stops a save. A quote in another unit gets a grey "not compared" note and no button. Use $X asks the
 * lookup again and applies the price only when the fresh answer still quotes exactly that price (R74): the note may
 * be an answer from earlier, the price applied never is.
 */
export default function QuotePriceNote({ quote, chargedCents, productName, lineKey, recheck, onUse, className = '', disabled = false, onDraw, onMessage }: Props) {
  const [busy, setBusy] = useState(false);
  // The message belongs to the price it was shown for: a new price on the line clears it.
  const [message, setMessage] = useState<{ text: string; forCents: number | null; forKey: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The line as it is now, for the answer to a press: its write goes through the page's newest onUse (I1).
  // Updated before paint, so no frame sees the old line's key or handler.
  // Any change of the line or its price after a press cancels that press, even if it later changes back (item 3).
  const latest = useRef({ lineKey, chargedCents, onUse, disabled, onMessage });
  const press = useRef(0);
  useLayoutEffect(() => {
    if (latest.current.lineKey !== lineKey || latest.current.chargedCents !== chargedCents) press.current += 1;
    latest.current = { lineKey, chargedCents, onUse, disabled, onMessage };
  });

  async function use(pressed: number) {
    const at = { lineKey, chargedCents, id: ++press.current };
    // Shown here while the note is on screen; the page's onMessage hears it too, even once the note is gone.
    const say = (text: string | null) => {
      if (mounted.current) setMessage(text === null ? null : { text, forCents: at.chargedCents, forKey: at.lineKey });
      latest.current.onMessage?.(text === null ? null : { text, forCents: at.chargedCents });
    };
    setBusy(true);
    say(null);
    try {
      const fresh = await recheck();
      // Another line, a price typed meanwhile, or a price field no longer editable (saving, price later): the answer
      // is dropped; that line's note comes from its own lookup.
      if (fresh === undefined || latest.current.disabled || press.current !== at.id) return;
      const applies = fresh?.comparable && fresh.price_cents === pressed;
      // A note gone before its answer applies nothing; only a page that listens still hears "changed" (T1.6).
      if (!mounted.current) { if (!applies) say(CHANGED); return; }
      if (applies) latest.current.onUse(pressed);
      else say(CHANGED);
    } catch {
      if (press.current === at.id) say(FAILED);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  let note: ReactNode = null;
  // quoteNoteKind is the one rule for which note shows (T1.6 reads it too, so a line never gets two notices).
  const kind = quoteNoteKind(quote, chargedCents);
  if (quote && kind === 'grey') {
    note = (
      <p role="status" className={`${className} flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-[13px] text-secondary`}>
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        Quoted {formatCents(quote.price_cents)} per {quote.unit_size} on {quote.quote_number}; different unit, not compared.
      </p>
    );
  } else if (quote && chargedCents !== null && kind === 'amber') {
    const c = compareToQuote(chargedCents, quote);
    const sentence = quotePriceNote(c);
    const quotedCents = c.quotedCents;
    if (sentence && quotedCents !== null) {
      const quoted = formatCents(quotedCents);
      note = (
        <div role="status" className={`${className} flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800`}>
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-[200px] flex-1">
            <strong>{onDraw ? `On booking ${quote.quote_number} at ${quoted}; this line ${formatCents(c.chargedCents)}` : sentence}</strong>{' '}
            <span className="tabular-nums">({signedPerUnit(c.diffCents, quote.unit_size)})</span>
            {onDraw && '. Order from the booking?'}
          </span>
          {onDraw && <DrawButton quoteNumber={quote.quote_number} productName={productName} onDraw={onDraw} className="border-amber-300 text-amber-800 hover:bg-amber-100" />}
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
