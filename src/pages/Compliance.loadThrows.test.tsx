/**
 * Compliance.loadThrows.test.tsx (#3022): a tab read that throws, here the register read, shows
 * the tab's Try again state and a toast. Before, the page's load stopped at the throw, so its
 * loading flag never cleared and the register table spun forever.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { pagedRpcReply } from '../test-utils/inMemoryQuery';

const H = vi.hoisted(() => ({
  rpc: vi.fn(),
  role: { current: 'admin' as string },
  active: { current: true },
  toast: vi.fn(),
}));

// Chainable stub: every query builder method returns the builder, and awaiting it yields no rows.
vi.mock('../lib/db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const builder: Record<string, unknown> = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
      return () => builder;
    },
  });
  // The register is read page by page; pagedRpcReply serves the mocked reply like the server.
  return {
    ...actual,
    supabase: { from: () => builder, rpc: (...args: unknown[]) => pagedRpcReply(H.rpc(...args)) },
    supabaseUntyped: { rpc: (...args: unknown[]) => H.rpc(...args) },
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: H.role.current,
    profile: { id: 'u', full_name: 'Test', role: H.role.current, is_active: H.active.current },
    user: { id: 'u' },
    loading: false,
  }),
}));

const STABLE_TOAST = { toast: H.toast };
vi.mock('../components/ui/Toast', () => ({ useToast: () => STABLE_TOAST }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: vi.fn() }));

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

async function renderPage() {
  const { default: Compliance } = await import('./Compliance');
  return render(<Compliance />, { wrapper });
}

const registerCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'get_rup_sales_register');

beforeEach(() => {
  H.rpc.mockReset();
  H.toast.mockReset();
  H.role.current = 'admin';
  H.active.current = true;
  // The register read throws (as the client does when the request itself fails to build or send).
  H.rpc.mockImplementation((name: string) => {
    if (name === 'get_rup_sales_register') throw new Error('socket hang up');
    return Promise.resolve({ data: [], error: null });
  });
});
afterEach(cleanup);

describe('Compliance tab read that throws', () => {
  it('shows Try again and a toast instead of a spinner that never clears', async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /RUP Sales Register/ }));

    expect(await screen.findByText('The RUP sales register could not be loaded')).toBeInTheDocument();
    // The tab load or the register read itself may catch the throw; either way an error toast shows.
    expect(H.toast).toHaveBeenCalledWith('error', expect.stringMatching(/^Failed to load/));
    expect(registerCalls().length).toBeGreaterThan(0);
  });

  it('ignores an older register read that fails after a newer one has loaded', async () => {
    let rejectOlder: (err: Error) => void = () => {};
    let registerReads = 0;
    H.rpc.mockImplementation((name: string) => {
      if (name !== 'get_rup_sales_register') return Promise.resolve({ data: [], error: null });
      registerReads += 1;
      // The first read hangs until the test fails it; every later read loads an empty register.
      if (registerReads === 1) return new Promise((_resolve, reject) => { rejectOlder = reject; });
      return Promise.resolve({ data: [], error: null });
    });
    const { container } = await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /RUP Sales Register/ }));
    await waitFor(() => expect(registerCalls().length).toBe(1));

    // New dates start a newer read, which loads.
    fireEvent.change(container.querySelectorAll('input[type="date"]')[0], { target: { value: '2026-01-01' } });
    await waitFor(() => expect(registerCalls().length).toBe(2));
    await act(async () => { await Promise.resolve(); });

    // Only now does the older read fail; the newer register must stay up.
    await act(async () => { rejectOlder(new Error('socket hang up')); await Promise.resolve(); });
    expect(screen.queryByText('The RUP sales register could not be loaded')).not.toBeInTheDocument();
    expect(H.toast).not.toHaveBeenCalledWith('error', 'Failed to load this tab. Try again.');
  });
});
