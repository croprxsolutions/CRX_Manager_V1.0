import { supabase } from './db';
import { Sentry } from './sentry';
import { toSentryError } from './sentryError';

export interface OpenBooking {
  id: string;
  quote_number: string;
  status: string;
  /** T1.6: the distinct products with something left to draw; [] when the read gives none (nothing is tagged then). */
  product_ids: string[];
}

type Draw = { product_id: string; quantity_drawn: number | null };
type OpenBookingRow = Omit<OpenBooking, 'product_ids'> & {
  quote_items?: Array<{ product_id: string | null; total_units_needed: number | null }> | null;
  quote_product_draws?: Draw[] | null;
  job_product_draws?: Draw[] | null;
};

/** The draw screen's rule: booked minus what orders and jobs drew, in whole hundredths so float sums cannot leave a crumb. */
function drawableProducts(row: OpenBookingRow): string[] {
  const left = new Map<string, number>();
  const add = (id: string | null, qty: number | null, sign: 1 | -1) => {
    if (id) left.set(id, (left.get(id) ?? 0) + sign * (Number(qty) || 0));
  };
  (row.quote_items ?? []).forEach((line) => add(line.product_id, line.total_units_needed, 1));
  [...(row.quote_product_draws ?? []), ...(row.job_product_draws ?? [])].forEach((d) => add(d.product_id, d.quantity_drawn, -1));
  return [...left].filter(([, qty]) => Math.round(qty * 100) > 0).map(([id]) => id);
}

/**
 * Per the quote lifecycle, a sent/revised quote is an OPEN BOOKING that can be
 * drawn down into orders at locked prices (`draw_down_quote`). Order-entry
 * surfaces warn before selling the same product outside the booking.
 * `withProducts` (New Order) also reads what each booking has left; Quick Delivery shows only that there is a booking, so it never waits for that.
 */
export async function fetchOpenBookings(customerId: string, withProducts = false): Promise<OpenBooking[]> {
  try {
    // Both reads name their columns in place, so the cost-column scan (costFields.test) checks them.
    const full = withProducts ? await supabase
      .from('quotes')
      .select('id, quote_number, status, quote_items(product_id, total_units_needed), quote_product_draws(product_id, quantity_drawn), job_product_draws(product_id, quantity_drawn)')
      .eq('customer_id', customerId)
      .in('status', ['sent', 'revised'])
      .is('deleted_at', null)
      .order('quote_number') : null;
    let data: OpenBookingRow[] | null = full?.data ?? null;
    let error = full?.error ?? null;
    if (error) Sentry.captureException(error, { tags: { source: 'fetch', action: 'open_bookings_lines' } });
    // After a failed full read too: that the customer has a booking matters more than which products are on it.
    if (!full || error) {
      ({ data, error } = await supabase
        .from('quotes')
        .select('id, quote_number, status')
        .eq('customer_id', customerId)
        .in('status', ['sent', 'revised'])
        .is('deleted_at', null)
        .order('quote_number'));
    }
    if (error) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'open_bookings' } });
      return [];
    }

    return (data || []).map((row) => ({
      id: row.id, quote_number: row.quote_number, status: row.status, product_ids: drawableProducts(row),
    }));
  } catch (error) {
    Sentry.captureException(
      toSentryError(error),
      { tags: { source: 'fetch', action: 'open_bookings' } }
    );
    return [];
  }
}
