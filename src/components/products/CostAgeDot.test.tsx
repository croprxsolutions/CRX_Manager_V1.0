import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCostDateCache } from '../../lib/costDates';
import { parseLocalDate } from '../../lib/dateUtils';
import { CostAgeBadge, CostAgeDot } from './CostAgeDot';

const auth: { profile: { id: string; role: string; is_active: boolean } | null } = { profile: null };
const rpc = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../lib/db', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
  assertRpcResult: (data: unknown) => data,
}));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';

describe('CostAgeDot', () => {
  beforeEach(() => {
    clearCostDateCache();
    rpc.mockReset();
    auth.profile = { id: 'rep-1', role: 'sales_rep', is_active: true };
  });

  it('asks once for every dot on the screen and shows each date', async () => {
    rpc.mockResolvedValue({ data: { [A]: '2026-11-01', [B]: null }, error: null });
    render(<><CostAgeDot productId={A} /><CostAgeDot productId={B} /></>);
    expect(await screen.findByText(/Cost last changed/)).toBeTruthy();
    // The server's Central date is shown as that same day, never shifted a day by a UTC parse.
    expect(screen.getByText((text) => text.startsWith('11/1/26'))).toBeTruthy();
    expect(screen.getByText('No cost date')).toBeTruthy();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('get_product_cost_dates', { p_product_ids: [A, B] });
  });

  it('formats the local calendar date as UTC noon for the shared short date formatter', () => {
    const date = parseLocalDate('2026-11-01');
    const utcDate = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    const utcShortDateFormatter = new Intl.DateTimeFormat(undefined, {
      month: 'numeric', day: 'numeric', year: '2-digit', timeZone: 'UTC',
    });

    render(<CostAgeBadge costUpdatedDate="2026-11-01" utcShortDateFormatter={utcShortDateFormatter} />);

    expect(screen.getByText((text) => text.startsWith(utcShortDateFormatter.format(utcDate)))).toBeTruthy();
    expect(screen.getByTitle(new RegExp(`Cost last changed ${date.toLocaleDateString()}`))).toBeTruthy();
  });

  it('shows nothing, and does not ask, for roles that do not sell', async () => {
    for (const role of ['driver', 'applicator', 'entity_recipient']) {
      auth.profile = { id: `u-${role}`, role, is_active: true };
      const { container, unmount } = render(<CostAgeDot productId={A} />);
      await new Promise((r) => setTimeout(r, 5));
      expect(container.textContent).toBe('');
      unmount();
    }
    auth.profile = { id: 'gone', role: 'sales_rep', is_active: false };
    const { container } = render(<CostAgeDot productId={A} />);
    await new Promise((r) => setTimeout(r, 5));
    expect(container.textContent).toBe('');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('hides the dot, never a false "No cost date", when the read fails', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    const { container } = render(<CostAgeDot productId={A} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 5));
    expect(container.textContent).toBe('');
  });

  it('hides the dot for a product the server does not know', async () => {
    rpc.mockResolvedValue({ data: {}, error: null });
    const { container } = render(<CostAgeDot productId={A} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 5));
    expect(container.textContent).toBe('');
  });

  it('drops the last user date when the next user read fails', async () => {
    rpc.mockResolvedValueOnce({ data: { [A]: '2026-11-01' }, error: null });
    const view = render(<CostAgeDot productId={A} />);
    await screen.findByText(/Cost last changed/);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    auth.profile = { id: 'office-2', role: 'office', is_active: true };
    view.rerender(<CostAgeDot productId={A} />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 5));
    expect(view.container.textContent).toBe('');
  });

  it('does not reuse one user\'s dates for the next user', async () => {
    rpc.mockResolvedValue({ data: { [A]: '2026-11-01' }, error: null });
    const first = render(<CostAgeDot productId={A} />);
    await screen.findByText(/Cost last changed/);
    first.unmount();
    auth.profile = { id: 'office-1', role: 'office', is_active: true };
    render(<CostAgeDot productId={A} />);
    await screen.findByText(/Cost last changed/);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
