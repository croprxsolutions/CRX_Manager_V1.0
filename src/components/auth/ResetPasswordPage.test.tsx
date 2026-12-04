import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ResetPasswordPage from './ResetPasswordPage';

const recovery = vi.hoisted(() => ({ snapshot: { state: 'none' } as { state: string }, update: vi.fn() }));
vi.mock('../../lib/passwordRecovery', () => ({ subscribe: () => () => {}, getSnapshot: () => recovery.snapshot, markRecoveryPageMounted: () => () => {}, updateRecoveryPassword: recovery.update }));

beforeEach(() => { recovery.snapshot = { state: 'ready' }; recovery.update.mockReset(); });
function show() { render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>); }
function fill() {
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'password1' } });
  fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'password1' } });
}

describe('ResetPasswordPage', () => {
  it('shows expired without an attempt', () => { recovery.snapshot = { state: 'none' }; show(); expect(screen.getByText('Link Expired')).toBeInTheDocument(); });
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
});
