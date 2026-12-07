import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

// Mason's #3146 review (LOW): a rep not on the split, or a role with Customers hidden, is refused the read as expected;
// that leaves the lines out without a Sentry report. Any other failure is still reported.
const { loadSpy, captureSpy } = vi.hoisted(() => ({ loadSpy: vi.fn(), captureSpy: vi.fn() }));
vi.mock('../../lib/openingBalances', () => ({ loadOpeningBalances: loadSpy }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: captureSpy } }));

import { useOpeningBalances } from './useOpeningBalances';

describe('useOpeningBalances', () => {
  beforeEach(() => { loadSpy.mockReset(); captureSpy.mockReset(); });

  it.each(['CUSTOMER_SCOPE_DENIED', 'PAGE_ACCESS_DENIED: customers'])('an expected refusal (%s) leaves the lines out, unreported', async (message) => {
    loadSpy.mockRejectedValueOnce({ message });
    const { result } = renderHook(() => useOpeningBalances('c1', true));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.items).toEqual([]);
    expect(captureSpy).not.toHaveBeenCalled();
  });

  it('any other failure is reported and said', async () => {
    loadSpy.mockRejectedValueOnce({ message: 'boom' });
    const { result } = renderHook(() => useOpeningBalances('c1', true));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(captureSpy).toHaveBeenCalledTimes(1);
  });
});
