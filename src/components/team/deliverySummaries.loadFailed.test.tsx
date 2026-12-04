import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// #2715: a failed dispatch-summary read must not look like an empty day.
const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { rpc: mockRpc } };
});
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), Link: ({ children }: { children: unknown }) => children }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import TodaysDeliveries from './TodaysDeliveries';
import YesterdayRecap from './YesterdayRecap';

describe('Team Board delivery summaries when the read fails', () => {
  it("Today's Deliveries shows a retry, not 'No deliveries', and recovers", async () => {
    mockRpc.mockReset();
    mockRpc
      .mockResolvedValueOnce({ data: null, error: { message: 'Offline' } })
      .mockResolvedValueOnce({ data: { today: [], tomorrow: [], today_total: 0, unassigned_count: 0 }, error: null });
    render(<TodaysDeliveries />);
    expect(await screen.findByText("Today's deliveries could not load")).toBeInTheDocument();
    expect(screen.queryByText('No deliveries scheduled today')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No deliveries scheduled today')).toBeInTheDocument();
    expect(screen.queryByText("Today's deliveries could not load")).not.toBeInTheDocument();
  });

  it("Yesterday's Recap shows a retry instead of hiding, and hides after a quiet day loads", async () => {
    mockRpc.mockReset();
    mockRpc
      .mockResolvedValueOnce({ data: null, error: { message: 'Offline' } })
      .mockResolvedValueOnce({ data: { summary: { total_completed: 0, total_with_issues: 0, total_cancelled: 0 }, issues: [] }, error: null });
    const { container } = render(<YesterdayRecap />);
    expect(await screen.findByText("Yesterday's recap could not load.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(mockRpc).toHaveBeenCalledTimes(2);
  });
});
