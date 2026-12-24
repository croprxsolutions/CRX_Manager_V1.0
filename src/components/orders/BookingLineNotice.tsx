import { PackageOpen } from 'lucide-react';
import type { OpenBooking } from '../../lib/openBookings';

/**
 * T1.6: the blue notice on a New Order line whose product is on one of the customer's open bookings. Information
 * only: ordering here stays allowed and nothing blocks Save.
 */
export default function BookingLineNotice({ booking }: { booking: Pick<OpenBooking, 'quote_number'> }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-[#bae6fd] bg-[#f0f9ff] px-3 py-2 text-[13px] text-[#075985]">
      <PackageOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-[200px] flex-1">
        This product is on open booking <strong>{booking.quote_number}</strong>.
      </span>
    </div>
  );
}
