import { describe, expect, it } from 'vitest';
import { bookingForProduct } from './bookingLines';
import type { OpenBooking } from './openBookings';

describe('bookingForProduct', () => {
  const bookings: OpenBooking[] = [
    { id: 'quote-1', quote_number: 'Q-1001', status: 'sent', product_ids: ['p1'] },
    { id: 'quote-2', quote_number: 'Q-1002', status: 'sent', product_ids: ['p1', 'p2'] },
  ];
  it('takes the booking the quote lookup names when the product is on it, else the first by number', () => {
    expect(bookingForProduct(bookings, 'p1', 'quote-2')?.id).toBe('quote-2');
    expect(bookingForProduct(bookings, 'p1', 'quote-9')?.id).toBe('quote-1');
    expect(bookingForProduct(bookings, 'p1', undefined)?.id).toBe('quote-1');
    expect(bookingForProduct(bookings, 'p2', 'quote-1')?.id).toBe('quote-2');
    expect(bookingForProduct(bookings, 'p3', 'quote-1')).toBeNull();
  });
});
