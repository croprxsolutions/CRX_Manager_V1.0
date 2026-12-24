import { PackageOpen } from 'lucide-react';
import { openBookingDraw } from '../../lib/bookingLines';
import type { OpenBooking } from '../../lib/openBookings';

const drawTitle = (quoteNumber: string) =>
  `Opens ${quoteNumber} in a new tab to order this product at the booked price. This order stays open; remove this line after.`;

/** The "Create order from Q-… ↗" button the blue notice and T1.4's amber note share. */
export function DrawButton({ quoteNumber, productName, onDraw, className = '' }: { quoteNumber: string; productName: string; onDraw: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onDraw}
      aria-label={`Create an order for ${productName} from booking ${quoteNumber} (opens in a new tab)`}
      title={drawTitle(quoteNumber)}
      className={`min-h-11 lg:min-h-10 w-full sm:w-auto whitespace-nowrap rounded-lg border bg-white px-3 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green ${className}`}
    >
      Create order from {quoteNumber} ↗
    </button>
  );
}

/**
 * T1.6: the blue notice on a New Order line whose product is on one of the customer's open bookings. Information
 * only: ordering here stays allowed and nothing blocks Save.
 */
export default function BookingLineNotice({ booking, productName }: { booking: Pick<OpenBooking, 'id' | 'quote_number'>; productName: string }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-[#bae6fd] bg-[#f0f9ff] px-3 py-2 text-[13px] text-[#075985]">
      <PackageOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-[200px] flex-1">
        This product is on booking <strong>{booking.quote_number}</strong>. Order it from the booking?
      </span>
      <DrawButton quoteNumber={booking.quote_number} productName={productName} onDraw={() => openBookingDraw(booking.id)}
        className="border-[#bae6fd] text-[#075985] hover:bg-sky-100" />
    </div>
  );
}
