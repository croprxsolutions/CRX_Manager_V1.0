/**
 * Compliance.registerRefreshThrows.test.tsx: the RUP Sales Register's Refresh button calls the
 * register read directly, outside the tab loader. A read that throws (a dropped connection) must
 * still end the spinner and show the failure, not leave an unhandled error (#3022 follow-up).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { pagedRpcReply } from '../test-utils/inMemoryQuery';

const H = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn(), capture: vi.fn() }));

vi.mock('../lib/db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const builder: Record<string, unknown> = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
      return () => builder;
    },
  });
  return {
    ...actual,
    supabase: { from: () => builder, rpc: (...args: unknown[]) => pagedRpcReply(H.rpc(...args)) },
    supabaseUntyped: { rpc: (...args: unknown[]) => H.rpc(...args) },
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: 'admin',
    profile: { id: 'u', full_name: 'Test', role: 'admin', is_active: true },
    user: { id: 'u' },
    loading: false,
  }),
}));

const STABLE_TOAST = { toast: H.toast };
vi.mock('../components/ui/Toast', () => ({ useToast: () => STABLE_TOAST }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: H.capture } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: vi.fn() }));

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
const registerCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'get_rup_sales_register');

beforeEach(() => {
  H.rpc.mockReset();
  H.rpc.mockResolvedValue({ data: [], error: null });
  H.toast.mockReset();
  H.capture.mockReset();
});
afterEach(cleanup);

describe('Compliance RUP Sales Register Refresh', () => {
  it('shows the failure, not a stuck spinner, when Refresh hits a thrown read', async () => {
    const { default: Compliance } = await import('./Compliance');
    render(<Compliance />, { wrapper });
    fireEvent.click(await screen.findByRole('button', { name: /RUP Sales Register/ }));
    await waitFor(() => expect(registerCalls().length).toBeGreaterThan(0));
    const refresh = await screen.findByRole('button', { name: /Refresh/ });

    const dropped = new Error('socket hang up');
    H.rpc.mockImplementation((name: string) => {
      if (name === 'get_rup_sales_register') throw dropped;
      return Promise.resolve({ data: [], error: null });
    });
    fireEvent.click(refresh);

    expect(await screen.findByText('The RUP sales register could not be loaded')).toBeTruthy();
    expect(H.toast).toHaveBeenCalledWith('error', 'Failed to load RUP sales register');
    expect(H.capture).toHaveBeenCalledWith(dropped);
  });
});
