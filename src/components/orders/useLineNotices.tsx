import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { QuoteNoteMessage } from '../pricing/QuotePriceNote';
import LineQuoteNote from './LineQuoteNote';
import BookingLineNotice from './BookingLineNotice';
import LineNote from './LineNote';
import { lineCents, quoteNoteKind, type QuoteLookupLine } from '../../lib/quotePriceScreens';
import type { OpenBooking } from '../../lib/openBookings';
import type { QuotePriceForLine } from '../../lib/quotePriceMismatch';
import type { NewOrderLine } from './NewOrderLineParts';
import { useLatestRef } from '../../hooks/useLatestRef';

interface LineNoticeArgs {
  /** The lines with a product. */
  lines: NewOrderLine[];
  quoteFor: (line: QuoteLookupLine) => QuotePriceForLine | null | undefined;
  recheck: (line: QuoteLookupLine) => Promise<QuotePriceForLine | null>;
  /** The booking a line's product is on (the page's one rule for the notice and the picker tag). */
  bookingFor: (productId: string, unitSize: string | null) => Pick<OpenBooking, 'quote_number'> | null;
  customerId: string;
  priceLater: boolean;
  saving: boolean;
  typePrice: (item: NewOrderLine, dollars: number) => void;
  /** The message under a line whose product was changed, or null; it comes first. */
  changeNoteFor: (item: NewOrderLine) => ReactNode;
  /** On a rush order, that the product cannot be on one, or that the line's unit size is not the product's own; or null. It comes before everything else. */
  rushUnitFor: (item: NewOrderLine) => string | null;
}

/**
 * T1.6: what each New Order line shows under it: the message of a changed product, and one notice: T1.4's quote note when it shows, else the blue booking notice
 * (information only). A Use press's message is kept here, per line, so it outlives the note (a table/cards switch, or
 * an answer that leaves the line no note); the first change of the line's price, quantity or unit clears it.
 */
export function useLineNotices(a: LineNoticeArgs) {
  // Per line key, outside the line itself (never in the draft or the request).
  const [messages, setMessages] = useState<ReadonlyMap<string, { text: string; stamp: string }>>(new Map());
  const lineKeyOf = (item: NewOrderLine) => JSON.stringify([a.customerId, item._key, item.product_id, item.unit_size, a.priceLater]);
  const stampOf = (item: NewOrderLine, cents = lineCents(item.price_per_unit)) => JSON.stringify([lineKeyOf(item), cents, item.quantity]);
  const stamps = a.lines.map((item) => [item._key, stampOf(item)]);
  const stampsKey = JSON.stringify(stamps);

  // Cleared, not hidden: typing the old price back never brings an old message back.
  useEffect(() => {
    const now = new Map(JSON.parse(stampsKey) as [string, string][]);
    setMessages((prev) => {
      const next = new Map([...prev].filter(([key, m]) => now.get(key) === m.stamp));
      return next.size === prev.size ? prev : next;
    });
  }, [stampsKey]);

  // The note whose Use was pressed last, per line: a press starts with null, and an older note's late answer is dropped.
  const speaker = useRef(new Map<string, object>());
  const quantities = useLatestRef(new Map(a.lines.map((item) => [item._key, item.quantity])));
  const remember = (item: NewOrderLine) => (message: QuoteNoteMessage | null, from: object) => {
    if (message === null) speaker.current.set(item._key, from);
    else if (speaker.current.get(item._key) !== from) return;
    setMessages((prev) => {
      const next = new Map(prev);
      // The answer is about the line's price: a quantity typed since the press does not hide it (the note may be gone, and
      // this handler then holds the line as it was).
      if (message) next.set(item._key, { text: message.text, stamp: stampOf({ ...item, quantity: quantities.current.get(item._key) ?? item.quantity }, message.forCents) });
      else next.delete(item._key);
      return next;
    });
  };

  // Use presses still checking, by what the answer is about: Create waits while one could still change a price on the order.
  const [checks, setChecks] = useState<readonly { about: string }[]>([]);
  const aboutOf = (item: NewOrderLine) => JSON.stringify([lineKeyOf(item), lineCents(item.price_per_unit)]);
  const checked = (item: NewOrderLine, answer: ReturnType<typeof a.recheck>) => {
    const check = { about: aboutOf(item) };
    setChecks((prev) => [...prev, check]);
    // No answer in 10 seconds is a failed check: a lookup must not block a sale, and a late answer changes no price.
    let cap: ReturnType<typeof setTimeout>;
    const capped = Promise.race([answer, new Promise<never>((_, reject) => {
      cap = setTimeout(() => reject(new Error('The quote check took too long')), 10_000);
    })]);
    // A turn later than the note's own handling of the answer, so Create never comes back before the new price is on the line.
    const settled = () => { clearTimeout(cap); setTimeout(() => setChecks((prev) => prev.filter((c) => c !== check)), 0); };
    capped.then(settled, settled);
    return capped;
  };
  // A line changed and changed back has cancelled its press (QuotePriceNote), so its check is dropped for good.
  const aboutsKey = JSON.stringify(a.lines.map(aboutOf));
  useEffect(() => {
    const now = new Set(JSON.parse(aboutsKey) as string[]);
    setChecks((prev) => (prev.every((c) => now.has(c.about)) ? prev : prev.filter((c) => now.has(c.about))));
  }, [aboutsKey]);
  // A line with no quantity is not sent, so its check holds nothing.
  const checkingPrice = checks.length > 0 && a.lines.some((item) => item.quantity > 0 && checks.some((c) => c.about === aboutOf(item)));

  const quoteOrBooking = (item: NewOrderLine): ReactNode => {
    const lookup = { productId: item.product_id, unitSize: item.unit_size };
    const quote = a.quoteFor(lookup);
    const chargedCents = lineCents(item.price_per_unit);
    const kind = quoteNoteKind(quote, chargedCents);
    const booking = a.bookingFor(item.product_id, item.unit_size);
    const said = messages.get(item._key);
    const kept = said && said.stamp === stampOf(item) ? <LineNote tone="amber" role="alert"><strong className="font-semibold">{said.text}</strong></LineNote> : null;
    // R67: the grey "different unit" note carries no action, so a booked line shows the blue notice instead.
    if (kind === 'none' || (kind === 'grey' && booking)) {
      if (!kept && !booking) return null;
      return <div className="space-y-2">{kept}{booking && <BookingLineNotice booking={booking} />}</div>;
    }
    return (
      <div className="space-y-2">
        <LineQuoteNote quote={quote} chargedCents={chargedCents} productName={item.product_name} lineKey={lineKeyOf(item)}
          recheck={() => checked(item, a.recheck(lookup))} onUse={(cents) => a.typePrice(item, cents / 100)}
          disabled={a.saving || a.priceLater} onMessage={remember(item)} />
        {kept}
      </div>
    );
  };

  const noticeFor = (item: NewOrderLine): { id: string; node: ReactNode } | null => {
    const rushUnit = a.rushUnitFor(item);
    const changed = a.changeNoteFor(item);
    const notice = quoteOrBooking(item);
    if (!rushUnit && !changed && !notice) return null;
    // Always the same places, so a changed-product message that goes never remounts the quote note mid-press.
    return { id: `order-line-notice-${item._key}`, node: <div className="space-y-2">{rushUnit && <LineNote tone="amber" role="status"><p className="font-semibold">{rushUnit}</p></LineNote>}{changed}{notice}</div> };
  };

  return { noticeFor, checkingPrice };
}
