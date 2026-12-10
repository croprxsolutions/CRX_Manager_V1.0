import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ForgotPasswordPage from './ForgotPasswordPage';

const resetPasswordForEmail = vi.hoisted(() => vi.fn());
vi.mock('../../lib/db', () => ({ supabase: { auth: { resetPasswordForEmail } } }));

describe('ForgotPasswordPage', () => {
  beforeEach(() => resetPasswordForEmail.mockReset());

  it('confirms the address submitted even if the field changes while waiting', async () => {
    let resolveRequest!: (value: { error: null }) => void;
    resetPasswordForEmail.mockReturnValue(new Promise((resolve) => { resolveRequest = resolve; }));
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    const input = screen.getByLabelText('Email Address');
    fireEvent.change(input, { target: { value: 'first@example.com' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'second@example.com' } });
    resolveRequest({ error: null });
    expect(await screen.findByText('first@example.com')).toBeInTheDocument();
    expect(resetPasswordForEmail).toHaveBeenCalledWith('first@example.com', expect.any(Object));
  });

  it('shows the address from a successful retry after a failed request', async () => {
    resetPasswordForEmail.mockResolvedValueOnce({ error: { message: 'Please retry' } });
    resetPasswordForEmail.mockResolvedValueOnce({ error: null });
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
    const input = screen.getByLabelText('Email Address');
    fireEvent.change(input, { target: { value: 'first@example.com' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText('Please retry')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'second@example.com' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText('second@example.com')).toBeInTheDocument();
  });
});
