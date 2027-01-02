import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OfficePurchaseOrderGate from './OfficePurchaseOrderGate';

const auth = { role: 'office' as string, profile: { id: 'office-1' } };
const rpc = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../lib/db', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
  assertRpcResult: (data: unknown) => { if (data == null) throw new Error('no data'); return data; },
}));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const page = <OfficePurchaseOrderGate><p>PO page</p></OfficePurchaseOrderGate>;

describe('OfficePurchaseOrderGate (#3608)', () => {
  beforeEach(() => { rpc.mockReset(); auth.role = 'office'; });

  it('opens the page for Office only when the server allows Purchase Orders', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    render(page);
    expect(await screen.findByText('PO page')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('caller_page_allowed', { p_page: 'purchase-orders' });
  });

  it('says the page is off, never an empty list, when the server says no', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    render(page);
    expect(await screen.findByText('Purchase Orders is not turned on for your account')).toBeTruthy();
    expect(screen.queryByText('PO page')).toBeNull();
  });

  it('shows a retryable failure when the check fails', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    render(page);
    expect(await screen.findByText('Purchase Orders could not be opened')).toBeTruthy();
    expect(screen.queryByText('PO page')).toBeNull();
  });

  it('lets admins and sales reps straight through without a check', () => {
    for (const role of ['admin', 'sales_rep']) {
      auth.role = role;
      const { unmount } = render(page);
      expect(screen.getByText('PO page')).toBeTruthy();
      unmount();
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});
