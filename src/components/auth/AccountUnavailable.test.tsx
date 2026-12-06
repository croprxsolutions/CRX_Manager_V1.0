import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AccountUnavailable from './AccountUnavailable';

const auth = vi.hoisted(() => ({ reloadProfile: vi.fn(), signOut: vi.fn() }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

describe('AccountUnavailable', () => {
  it('says so when Try again fails and keeps Sign out usable during a retry', async () => {
    let finish: (ok: boolean) => void = () => {};
    auth.reloadProfile.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<AccountUnavailable reason="unavailable" />);
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.getByRole('button', { name: /try again/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(auth.signOut).toHaveBeenCalled();
    finish(false);
    expect(await screen.findByText(/Still couldn't load/)).toBeInTheDocument();
  });
  it('shows the inactive message', () => {
    render(<AccountUnavailable reason="inactive" />);
    expect(screen.getByText('Your account is inactive')).toBeInTheDocument();
  });
});
