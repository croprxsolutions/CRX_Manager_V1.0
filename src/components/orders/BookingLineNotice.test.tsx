// T1.6: the blue notice on a New Order line whose product is on an open booking. Fake data only.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import BookingLineNotice from './BookingLineNotice';

describe('BookingLineNotice', () => {
  it('says the product is on the open booking, as information only (no button, no question)', () => {
    render(<BookingLineNotice booking={{ quote_number: 'Q-1042' }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^This product is on open booking Q-1042\.$/);
    expect(screen.getByText('Q-1042').tagName).toBe('STRONG');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
