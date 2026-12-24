// T1.6: the blue notice on a New Order line whose product is on an open booking. Fake data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import BookingLineNotice from './BookingLineNotice';

afterEach(() => vi.restoreAllMocks());

describe('BookingLineNotice', () => {
  it('says the product is on the booking and opens its draw window in a new tab', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<BookingLineNotice booking={{ id: 'quote-1', quote_number: 'Q-1042' }} productName="Glyphosate 5.5" />);
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent('This product is on booking Q-1042. Order it from the booking?');
    expect(screen.getByText('Q-1042').tagName).toBe('STRONG');
    const draw = screen.getByRole('button', { name: 'Create an order for Glyphosate 5.5 from booking Q-1042 (opens in a new tab)' });
    expect(draw).toHaveTextContent('Create order from Q-1042 ↗');
    expect(draw).toHaveAttribute('title', 'Opens Q-1042 in a new tab to order this product at the booked price. This order stays open; remove this line after.');
    fireEvent.click(draw);
    expect(open).toHaveBeenCalledWith('/quotes/quote-1?draw=1', '_blank', 'noopener');
  });
});
