import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DeliveryCalendar from './DeliveryCalendar';

beforeEach(() => {
  vi.stubEnv('TZ', 'America/Chicago');
  // 11 pm Central on March 31 is already April 1 in UTC.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-04-01T04:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('DeliveryCalendar local date grouping', () => {
  it.each([
    ['date-only schedule', '2026-03-31'],
    ['late-night ISO time', '2026-04-01T04:00:00Z'],
  ])('places the %s on March 31 when it is 11 pm Central (already April 1 UTC)', async (_case, scheduledDate) => {
    expect(new Date().getHours()).toBe(23);
    render(<DeliveryCalendar deliveries={[{
      id: 'delivery-1',
      delivery_number: 'DEL-1',
      customer_name: 'Test Farm',
      driver_name: 'Test Driver',
      scheduled_date: scheduledDate,
      status: 'scheduled',
      item_count: 1,
    }]} onDeliveryClick={vi.fn()} onDateClick={vi.fn()} />);

    const event = await screen.findByText('DEL-1 — Test Farm');
    expect(event.closest('td[data-date]')).toHaveAttribute('data-date', '2026-03-31');
  });
});
