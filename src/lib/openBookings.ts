import { supabase } from './db';
import { Sentry } from './sentry';
import { toSentryError } from './sentryError';

export interface OpenBooking {
  id: string;
  quote_number: string;
  status: string;
  /** T1.6: the distinct products on the booking; [] when the read gives none (nothing is tagged then). */
  product_ids: string[];
}

type OpenBookingRow = Omit<OpenBooking, 'product_ids'> & { quote_items?: Array<{ product_id: string | null }> | null };

/**
 * Per the quote lifecycle, a sent/revised quote is an OPEN BOOKING that can be
 * drawn down into orders at locked prices (`draw_down_quote`). Order-entry
 * surfaces warn before selling the same product outside the booking.
 */
export async function fetchOpenBookings(customerId: string): Promise<OpenBooking[]> {
  try {
    const { data, error } = await supabase
      .from('quotes')
      .select('id, quote_number, status, quote_items(product_id)')
      .eq('customer_id', customerId)
      .in('status', ['sent', 'revised'])
      .is('deleted_at', null)
      .order('quote_number');

    if (error) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'open_bookings' } });
      return [];
    }

    return ((data || []) as OpenBookingRow[]).map(({ quote_items: lines, ...booking }) => ({
      ...booking,
      product_ids: [...new Set((lines ?? []).map((line) => line.product_id).filter((id): id is string => !!id))],
    }));
  } catch (error) {
    Sentry.captureException(
      toSentryError(error),
      { tags: { source: 'fetch', action: 'open_bookings' } }
    );
    return [];
  }
}
