import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ResetPasswordPage from './ResetPasswordPage';

const recovery = vi.hoisted(() => ({ snapshot: { state: 'none' } as { state: string }, update: vi.fn() }));
vi.mock('../../lib/passwordRecovery', () => ({ subscribe: () => () => {}, getSnapshot: () => recovery.snapshot, markRecoveryPageMounted: () => () => {}, updateRecoveryPassword: recovery.update }));

const auth = vi.hoisted(() => ({ email: null as string | null, loading: false, signOut: vi.fn(async () => {}) }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ session: auth.email ? { user: { email: auth.email } } : null, loading: auth.loading, signOut: auth.signOut }),
}));

beforeEach(() => { recovery.snapshot = { state: 'ready' }; recovery.update.mockReset(); auth.email = null; auth.loading = false; auth.signOut.mockClear(); });
function show() { render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>); }
function fill() {
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'password1' } });
  fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'password1' } });
}

describe('ResetPasswordPage', () => {
  it('shows expired without an attempt', () => { recovery.snapshot = { state: 'none' }; show(); expect(screen.getByText('Link Expired')).toBeInTheDocument(); });
  it.each([
    [null, 'Back to Sign In', '/login'],
    ['pat@example.com', 'Back to Home', '/'],
  ])('links an expired reset to the destination for the current session', (email, label, path) => {
    auth.email = email;
    recovery.snapshot = { state: 'none' };
    show();
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', path);
  });
  it('updates the return link when session loading finishes', () => {
    auth.loading = true;
    recovery.snapshot = { state: 'none' };
    const { rerender } = render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/login');
    auth.loading = false;
    rerender(<MemoryRouter><ResetPasswordPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Back to Sign In' })).toHaveAttribute('href', '/login');
  });
  it('shows the home link while a signed-in profile is loading', () => {
    auth.email = 'pat@example.com';
    auth.loading = true;
    recovery.snapshot = { state: 'none' };
    show();
    expect(screen.getByRole('link', { name: 'Back to Home' })).toHaveAttribute('href', '/');
  });
  it('shows the form for a ready attempt', () => { show(); expect(screen.getByLabelText('New Password')).toBeInTheDocument(); });
  it('sends only one request on double submit', () => {
    recovery.update.mockReturnValue(new Promise(() => {}));
    show(); fill();
    const form = screen.getByRole('button', { name: 'Update Password' }).closest('form')!;
    fireEvent.submit(form); fireEvent.submit(form);
    expect(recovery.update).toHaveBeenCalledTimes(1);
  });
  it('ignores a busy result', async () => {
    recovery.update.mockResolvedValue({ kind: 'busy' });
    show(); fill(); fireEvent.submit(screen.getByRole('button', { name: 'Update Password' }).closest('form')!);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update Password' })).toBeEnabled());
    expect(screen.queryByText('Password Updated')).not.toBeInTheDocument();
  });
  it.each([['unknown', "We couldn't confirm whether your password changed. Sign out and sign in with your new password to check. If that fails, request a new link."], ['ok', 'Password Updated']])('shows terminal %s result', async (kind, message) => {
    recovery.update.mockResolvedValue({ kind });
    show(); fill(); fireEvent.submit(screen.getByRole('button', { name: 'Update Password' }).closest('form')!);
    await waitFor(() => expect(screen.getByText((text) => text.includes(message))).toBeInTheDocument());
  });
  it('names the account that Sign out will sign out on the check screen (#3060)', async () => {
    auth.email = 'pat@example.com';
    recovery.update.mockResolvedValue({ kind: 'unknown' });
    show(); fill(); fireEvent.submit(screen.getByRole('button', { name: 'Update Password' }).closest('form')!);
    expect(await screen.findByText('pat@example.com')).toBeInTheDocument();
    expect(screen.getByText(/Signed in on this device as/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out pat@example.com' }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
  });
});
