import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: mockFrom } }));

import { readCrewJobsUnchanged } from './crewJobSnapshot';

// Each call to the stamp read returns the next updated_at in the list.
function stampsReturn(...stamps: string[]) {
  const queue = [...stamps];
  mockFrom.mockImplementation(() => ({
    select: () => ({ in: async () => ({ data: [{ id: 'j1', updated_at: queue.shift() }], error: null }) }),
  }));
}

describe('readCrewJobsUnchanged', () => {
  beforeEach(() => mockFrom.mockReset());

  it('returns the read when the job did not change', async () => {
    stampsReturn('t1', 't1');
    const read = vi.fn().mockResolvedValue('ok');
    await expect(readCrewJobsUnchanged(['j1'], read)).resolves.toBe('ok');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads again when an office save lands mid-read', async () => {
    stampsReturn('t1', 't2', 't2', 't2');
    const read = vi.fn().mockResolvedValueOnce('mixed').mockResolvedValueOnce('clean');
    await expect(readCrewJobsUnchanged(['j1'], read)).resolves.toBe('clean');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('throws instead of returning a mixed read after three tries', async () => {
    stampsReturn('a', 'b', 'c', 'd', 'e', 'f');
    const read = vi.fn().mockResolvedValue('mixed');
    await expect(readCrewJobsUnchanged(['j1'], read)).rejects.toThrow(/changed while it was loading/);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
