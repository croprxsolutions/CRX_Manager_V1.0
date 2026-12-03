import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LoginPage from './LoginPage';

const mockSignIn = vi.fn();
const mockRetry = vi.fn();
const mockSignOut = vi.fn();
let mockProfile: { id: string; is_active: boolean } | null = null;
let mockSession: { user: { id: string } } | null = null;

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    signIn: mockSignIn,
    session: mockSession,
    profile: mockProfile,
    retryProfile: mockRetry,
    signOut: mockSignOut,
  }),
}));

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<p>Home route</p>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('LoginPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSession = null;
    mockProfile = null;
  });

  it('renders the login form', () => {
    renderLogin();
    expect(screen.getByLabelText('Email Address')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByText('Sign In')).toBeInTheDocument();
  });

  it('renders welcome heading', () => {
    renderLogin();
    expect(screen.getByText('Welcome')).toBeInTheDocument();
    expect(screen.getByText('Back')).toBeInTheDocument();
  });

  it('shows and hides the password without submitting', () => {
    renderLogin();
    const password = screen.getByLabelText('Password');
    expect(password).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(mockSignIn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
  });

  it('hides a shown password again on submit', async () => {
    mockSignIn.mockResolvedValue({ error: 'Invalid login' });
    renderLogin();
    const password = screen.getByLabelText('Password');
    fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'test@test.com' } });
    fireEvent.change(password, { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));

    fireEvent.click(screen.getByText('Sign In'));

    await waitFor(() => expect(mockSignIn).toHaveBeenCalled());
    expect(password).toHaveAttribute('type', 'password');
  });

  it('submits credentials and waits for auth state before redirecting', async () => {
    mockSignIn.mockResolvedValue({ error: null });
    renderLogin();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'test@test.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByText('Sign In'));

    await waitFor(() => {
      expect(mockSignIn).toHaveBeenCalledWith('test@test.com', 'password123');
    });

    expect(screen.queryByText('Home route')).not.toBeInTheDocument();
  });

  it('shows error message on failed login', async () => {
    mockSignIn.mockResolvedValue({ error: 'Invalid credentials' });
    renderLogin();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'bad@test.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'wrong' },
    });
    fireEvent.click(screen.getByText('Sign In'));

    await waitFor(() => {
      expect(screen.getByText('Invalid credentials')).toBeInTheDocument();
    });
  });

  it('disables submit button while loading', async () => {
    // Make signIn hang
    mockSignIn.mockReturnValue(new Promise(() => {}));
    renderLogin();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'test@test.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'pass' },
    });
    fireEvent.click(screen.getByText('Sign In'));

    await waitFor(() => {
      const submitBtn = screen.getByRole('button', { name: '' });
      expect(submitBtn).toBeDisabled();
    });
  });

  it('redirects to Home when the current account has an active profile', () => {
    mockSession = { user: { id: '123' } };
    mockProfile = { id: '123', is_active: true };
    renderLogin();
    expect(screen.getByText('Home route')).toBeInTheDocument();
  });

  it('keeps Login stable for an unavailable profile and offers Retry and Sign Out', () => {
    mockSession = { user: { id: '123' } };
    renderLogin();
    expect(screen.getByRole('heading', { name: /load your account/i })).toBeInTheDocument();
    expect(screen.queryByText('Home route')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    expect(mockRetry).toHaveBeenCalledOnce();
    expect(mockSignOut).toHaveBeenCalledOnce();
  });

  it('shows the inactive account message without redirecting', () => {
    mockSession = { user: { id: '123' } };
    mockProfile = { id: '123', is_active: false };
    renderLogin();
    expect(screen.getByRole('heading', { name: 'Your account is inactive' })).toBeInTheDocument();
    expect(screen.queryByText('Home route')).not.toBeInTheDocument();
  });
});
