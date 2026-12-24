import { useState, type ReactNode } from 'react';
import Button from '../ui/Button';
import Modal, { ALERT_BUTTON } from '../ui/Modal';
import QuotePriceNote, { type QuoteNoteMessage } from '../pricing/QuotePriceNote';
import BookingLineNotice, { BookingOpenedNotice } from './BookingLineNotice';
import { openBookingDraw } from '../../lib/bookingLines';
import { lineCents, quoteNoteKind, type QuoteLookupLine } from '../../lib/quotePriceScreens';
import type { OpenBooking } from '../../lib/openBookings';
import type { QuotePriceForLine } from '../../lib/quotePriceMismatch';
import type { NewOrderLine } from './NewOrderLineParts';

type Booking = Pick<OpenBooking, 'id' | 'quote_number'>;

interface LineNoticeArgs {
  /** The lines with a product. */
  lines: NewOrderLine[];
  quoteFor: (line: QuoteLookupLine) => QuotePriceForLine | null | undefined;
  recheck: (line: QuoteLookupLine) => Promise<QuotePriceForLine | null>;
  /** The booking a line's product is on (the page's one rule for the notice and the picker tag). */
  bookingFor: (productId: string, unitSize: string | null) => Booking | null;
  customerId: string;
  priceLater: boolean;
  saving: boolean;
  typePrice: (item: NewOrderLine, dollars: number) => void;
  removeItem: (key: string) => void;
  /** The page's own Create, run unchanged. */
  onCreate: () => void;
}

const MESSAGE = 'text-[13px] font-medium text-amber-800';

/**
 * T1.6: the one notice each New Order line shows, and the Create press around it.
 * - A line whose booking was opened in a new tab shows that, with Remove line, until it is removed (outside review
 *   r1, HIGH); it wins over every other notice.
 * - Else T1.4's quote note (Create order first when that quote is the line's booking); a Use message stays after the
 *   note itself is gone, until the line or its price changes; else the blue booking notice.
 * - Create with an opened line asks once: "Remove the line" (nothing sent) or "Order it here too" (the page's own
 *   Create, unchanged). Every other Create runs at once.
 */
export function useLineNotices(a: LineNoticeArgs) {
  // Per line key, outside the line itself (never in the draft or the request).
  const [opened, setOpened] = useState<ReadonlyMap<string, Booking>>(new Map());
  const [messages, setMessages] = useState<ReadonlyMap<string, QuoteNoteMessage>>(new Map());
  const [confirming, setConfirming] = useState(false);
  const openLines = a.lines.filter((line) => opened.has(line._key));

  const draw = (item: NewOrderLine, booking: Booking) => {
    openBookingDraw(booking.id);
    setOpened((prev) => new Map(prev).set(item._key, { id: booking.id, quote_number: booking.quote_number }));
  };
  const remember = (lineKey: string) => (message: QuoteNoteMessage | null) => setMessages((prev) => {
    const next = new Map(prev);
    if (message) next.set(lineKey, message);
    else next.delete(lineKey);
    return next;
  });

  const noticeFor = (item: NewOrderLine): { id: string; node: ReactNode } | null => {
    const id = `order-line-notice-${item._key}`;
    const was = opened.get(item._key);
    if (was) {
      return { id, node: <BookingOpenedNotice booking={was} productName={item.product_name} onDraw={() => draw(item, was)} onRemove={() => a.removeItem(item._key)} /> };
    }
    const lookup = { productId: item.product_id, unitSize: item.unit_size };
    const quote = a.quoteFor(lookup);
    const chargedCents = lineCents(item.price_per_unit);
    const kind = quoteNoteKind(quote, chargedCents);
    const booking = a.bookingFor(item.product_id, item.unit_size);
    const lineKey = JSON.stringify([a.customerId, item._key, item.product_id, item.unit_size, a.priceLater]);
    // R67: the grey "different unit" note carries no action, so a booked line shows the blue notice instead.
    if (kind === 'none' || (kind === 'grey' && booking)) {
      const said = messages.get(lineKey);
      if (said && said.forCents === chargedCents) return { id, node: <p role="alert" className={MESSAGE}>{said.text}</p> };
      return booking ? { id, node: <BookingLineNotice booking={booking} productName={item.product_name} onDraw={() => draw(item, booking)} /> } : null;
    }
    const onDraw = booking && kind === 'amber' && booking.id === quote?.quote_id ? () => draw(item, booking) : undefined;
    const node = (
      <QuotePriceNote quote={quote} chargedCents={chargedCents} productName={item.product_name} lineKey={lineKey}
        recheck={() => a.recheck(lookup)} onUse={(cents) => a.typePrice(item, cents / 100)}
        disabled={a.saving || a.priceLater} onDraw={onDraw} onMessage={remember(lineKey)} />
    );
    return { id, node };
  };

  const createPress = () => { if (openLines.length > 0) setConfirming(true); else a.onCreate(); };
  const removeOpened = () => { setConfirming(false); openLines.forEach((line) => a.removeItem(line._key)); };
  const orderToo = () => { setConfirming(false); a.onCreate(); };
  const many = openLines.length > 1;
  const confirm = (
    <Modal open={confirming && openLines.length > 0} onClose={() => setConfirming(false)} title="Order it here as well?" size="alert"
      footer={<>
        <Button onClick={removeOpened} className={ALERT_BUTTON}>{many ? 'Remove the lines' : 'Remove the line'}</Button>
        <Button variant="secondary" onClick={orderToo} className={ALERT_BUTTON}>Order it here too</Button>
      </>}>
      <div className="space-y-1 text-sm text-nav-dark">
        {openLines.map((line) => <p key={line._key}>{line.product_name} was opened on {opened.get(line._key)?.quote_number}. Order it here as well?</p>)}
      </div>
    </Modal>
  );
  const n = openLines.length;
  const barNote = n === 0 ? undefined
    : n === 1 ? '1 line was opened on a booking: remove it if you ordered it there.'
      : `${n} lines were opened on a booking: remove them if you ordered them there.`;
  return { noticeFor, createPress, confirm, barNote };
}
