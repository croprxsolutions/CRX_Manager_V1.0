import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchAuth = vi.fn();
const storedUser = { id: 'already-signed-in', email: 'existing@example.test' };
const recoveryUser = { id: 'recovering-user', email: 'recovering@example.test' };
let db: typeof import('../../lib/db') | undefined;

function openLink(type = 'recovery') {
  window.history.replaceState(null, '', `/reset-password#access_token=link-access-token&refresh_token=link-refresh-token&expires_in=3600&token_type=bearer&type=${type}`);
}

async function loadReset() {
  db = await import('../../lib/db');
  const { default: ResetPasswordPage } = await import('./ResetPasswordPage');
  render(<MemoryRouter initialEntries={['/reset-password']}><ResetPasswordPage /></MemoryRouter>);
  return db;
}

function enterPassword() {
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'new-test-pass123' } });
  fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'new-test-pass123' } });
}

describe('ResetPasswordPage with Supabase URL detection', () => {
  beforeEach(() => {
    vi.resetModules();
    fetchAuth.mockReset();
    window.history.replaceState(null, '', '/reset-password');
    window.localStorage.setItem('sb-test-auth-token', JSON.stringify({
      access_token: 'existing-access-token', refresh_token: 'existing-refresh-token', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: storedUser,
    }));
    fetchAuth.mockImplementation((url: string, options?: RequestInit) => {
      if (!url.endsWith('/auth/v1/user')) throw new Error('Unexpected auth request');
      const access = new Headers(options?.headers).get('Authorization');
      if (access !== 'Bearer link-access-token') throw new Error('Used the wrong account credential');
      return Promise.resolve(Response.json(recoveryUser));
    });
    vi.stubGlobal('fetch', fetchAuth);
  });

  afterEach(async () => {
    window.dispatchEvent(new Event('pagehide'));
    db?.passwordRecovery.clear();
    await db?.supabase.auth.stopAutoRefresh();
    db = undefined;
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
  });

  it('rejects a reset page opened with only an existing session', async () => {
    const { supabase } = await loadReset();
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe(storedUser.id);
    expect(screen.getByText(/This reset link is invalid or expired/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request New Link' })).toHaveAttribute('href', '/forgot-password');
    expect(screen.queryByRole('button', { name: 'Update Password' })).not.toBeInTheDocument();
    expect(fetchAuth).not.toHaveBeenCalled();
  });

  it('rejects an expired recovery token even when a different session remains signed in', async () => {
    openLink();
    fetchAuth.mockResolvedValueOnce(Response.json({ msg: 'Expired token' }, { status: 401 }));
    const { supabase } = await loadReset();
    expect(await screen.findByText(/This reset link is invalid or expired/)).toBeInTheDocument();
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe(storedUser.id);
    expect(fetchAuth).toHaveBeenCalledTimes(1);
  });

  it('opens from a verified recovery event and updates only the recovered account', async () => {
    openLink();
    await loadReset();
    await screen.findByRole('button', { name: 'Update Password' });
    enterPassword();
    fireEvent.click(screen.getByRole('button', { name: 'Update Password' }));
    expect(await screen.findByText('Password Updated')).toBeInTheDocument();
    const requests = fetchAuth.mock.calls.filter(([, options]) => options?.method === 'PUT');
    expect(requests).toHaveLength(1);
    expect(new Headers(requests[0][1].headers).get('Authorization')).toBe('Bearer link-access-token');
    expect(JSON.parse(requests[0][1].body)).toEqual({ password: 'new-test-pass123' });
  });

  it('closes when the account changes while the reset form is open', async () => {
    openLink();
    const { supabase } = await loadReset();
    await screen.findByRole('button', { name: 'Update Password' });
    enterPassword();
    fetchAuth.mockResolvedValueOnce(Response.json({
      access_token: 'second-access-token', refresh_token: 'second-refresh-token',
      token_type: 'bearer', expires_in: 3600, user: storedUser,
    }));

    await act(async () => {
      const { error } = await supabase.auth.signInWithPassword({ email: storedUser.email, password: 'another-password' });
      expect(error).toBeNull();
    });
    expect(await screen.findByText(/This reset link is invalid or expired/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update Password' })).not.toBeInTheDocument();
    expect(fetchAuth.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  });

  it('ends the recovery visit when the document is left', async () => {
    openLink();
    await loadReset();
    await screen.findByRole('button', { name: 'Update Password' });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(await screen.findByText(/This reset link is invalid or expired/)).toBeInTheDocument();
  });

  it('refuses submit if the stored account changed before its auth event arrived', async () => {
    openLink();
    await loadReset();
    await screen.findByRole('button', { name: 'Update Password' });
    enterPassword();
    const key = 'sb-test-auth-token';
    const storedSession = JSON.parse(window.localStorage.getItem(key)!);
    window.localStorage.setItem(key, JSON.stringify({
      ...storedSession, user: storedUser, access_token: 'existing-access-token',
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Update Password' }));
    expect(await screen.findByText(/This reset link is invalid or expired/)).toBeInTheDocument();
    expect(fetchAuth.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  });
});
