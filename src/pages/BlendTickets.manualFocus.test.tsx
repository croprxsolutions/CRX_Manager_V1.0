import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { BlendTickets } from './BlendTickets';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ role: 'admin', profile: { id: 'admin-1' } }),
}));

vi.mock('../lib/db', () => {
  const emptyResult = Promise.resolve({ data: [], error: null, count: 0 });
  return {
    supabase: {
      from: () => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        is: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range: () => emptyResult,
        then: emptyResult.then.bind(emptyResult),
      }),
    },
  };
});

it.each([
  { entry: 'header', buttonIndex: 0 },
  { entry: 'empty state', buttonIndex: 1 },
])('focuses the Customer field when Create Manual is clicked in the $entry', async ({ buttonIndex }) => {
  render(<MemoryRouter initialEntries={['/blend-tickets']}><BlendTickets /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'No blend tickets found' });

  const buttons = screen.getAllByRole('button', { name: 'Create Manual' });
  expect(buttons).toHaveLength(2);
  const trigger = buttons[buttonIndex];
  trigger.focus();
  expect(trigger).toHaveFocus();

  await act(async () => { fireEvent.click(trigger); });

  expect(screen.getByRole('combobox', { name: 'Customer' })).toHaveFocus();
});
