// T1.6: New Order's per-line booking notice. Its own module: page tests mock openBookings' read alone.
import type { OpenBooking } from './openBookings';

/**
 * The open booking a line's product is on: the one T1.4's quote lookup names for the line when the product is on it,
 * else the first by quote number. Null when no open booking lists the product.
 */
export function bookingForProduct(bookings: readonly OpenBooking[], productId: string, quoteId: string | undefined): OpenBooking | null {
  const on = bookings.filter((b) => b.product_ids.includes(productId));
  return on.find((b) => b.id === quoteId) ?? on[0] ?? null;
}
