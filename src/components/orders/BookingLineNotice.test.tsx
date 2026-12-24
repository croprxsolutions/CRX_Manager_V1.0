// T1.6: the blue notice on a New Order line whose product is on an open booking. Fake data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import BookingLineNotice, { BookingOpenedNotice } from './BookingLineNotice';

afterEach(() => vi.restoreAllMocks());

describe('BookingLineNotice', () => {
  it('says the product is on the booking; its button runs the page\'s onDraw', () => {
    const onDraw = vi.fn();
    render(<BookingLineNotice booking={{ id: 'quote-1', quote_number: 'Q-1042' }} productName="Glyphosate 5.5" onDraw={onDraw} />);
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent('This product is on booking Q-1042. Order it from the booking?');
    expect(screen.getByText('Q-1042').tagName).toBe('STRONG');
    const draw = screen.getByRole('button', { name: 'Create an order for Glyphosate 5.5 from booking Q-1042 (opens in a new tab)' });
    expect(draw).toHaveTextContent('Create order from Q-1042 ↗');
    expect(draw).toHaveAttribute('title', 'Opens Q-1042 in a new tab to order this product at the booked price. This order stays open; remove this line after.');
    fireEvent.click(draw);
    expect(onDraw).toHaveBeenCalledTimes(1);
  });

  it('opened: the lasting instruction, Remove line, and the booking button still there', () => {
    const onDraw = vi.fn();
    const onRemove = vi.fn();
    render(<BookingOpenedNotice booking={{ id: 'quote-1', quote_number: 'Q-1042' }} productName="Glyphosate 5.5" onDraw={onDraw} onRemove={onRemove} />);
    expect(screen.getByRole('status')).toHaveTextContent('Opened Q-1042 in a new tab. If you ordered Glyphosate 5.5 there, remove this line so it is not ordered twice.');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Glyphosate 5.5 from this order' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Create an order for Glyphosate 5.5 from booking Q-1042 (opens in a new tab)' }));
    expect(onDraw).toHaveBeenCalledTimes(1);
  });
});
