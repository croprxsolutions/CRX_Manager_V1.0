import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ rpc: vi.fn(), openTankJobs: vi.fn() }));
vi.mock('./db', () => ({
  supabase: {
    from: (table: string) => {
      const filters: unknown[] = [table];
      const chain: Record<string, unknown> = {};
      for (const name of ['select', 'eq', 'in', 'is']) chain[name] = (...args: unknown[]) => { filters.push([name, ...args]); return chain; };
      chain.limit = async () => H.openTankJobs(filters);
      return chain;
    },
  },
  supabaseUntyped: { rpc: H.rpc },
  assertRpcResult: (value: unknown) => value,
}));

import { sanitizeError } from './errorSanitizer';
import { completionRefusal, readTankWorkOpen } from './tankJobs';

const refused = (message: string) => ({ data: null, error: { code: 'P0001', message } });
beforeEach(() => { H.rpc.mockReset(); H.openTankJobs.mockReset().mockResolvedValue({ data: [], error: null }); });

describe('completionRefusal: the true reason Complete Job was refused', () => {
  const crewRefusal = { code: 'P0001', message: 'Not authorized to complete this job' };

  it('names the tank for crew, who get the same refusal as on a split job', async () => {
    H.rpc.mockResolvedValue({ data: { job_id: 'J1' }, error: null });
    const answer = await completionRefusal(sanitizeError(crewRefusal), 'J1');
    expect(answer).toEqual({ tankJob: true, text: expect.stringMatching(/takes its stock from the tank.*My Field Work.*office closes the job/) });
    expect(H.rpc).toHaveBeenCalledWith('get_field_job_work', { p_job_id: 'J1' });
  });

  it('keeps the split sentence for an ordinary job', async () => {
    H.rpc.mockResolvedValue(refused('FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.'));
    expect(await completionRefusal(sanitizeError(crewRefusal), 'J1')).toEqual({
      tankJob: false, text: 'This job is split with another applicator or crew — the office will complete and close it.',
    });
  });

  it('claims neither when the job cannot be read', async () => {
    H.rpc.mockResolvedValue(refused('Failed to fetch'));
    const { text, tankJob } = await completionRefusal(sanitizeError(crewRefusal), 'J1');
    expect(tankJob).toBe(false);
    expect(text).toMatch(/split with another crew, or its spraying is recorded in My Field Work/);
  });

  it('puts the office refusal in plain words, and leaves any other refusal alone', async () => {
    const office = await completionRefusal(sanitizeError({ code: 'P0001', message: 'BATCH_JOB_COMPLETION_FORBIDDEN: batch jobs close through field review' }), 'J1');
    expect(office.tankJob).toBe(true);
    expect(office.text).not.toMatch(/BATCH_|batch/);
    expect(await completionRefusal(sanitizeError({ code: 'P0001', message: 'Approval timed out' }), 'J1')).toEqual({ tankJob: false, text: 'Approval timed out' });
    expect(H.rpc).not.toHaveBeenCalled();
  });
});

describe('readTankWorkOpen: when the menu shows the tank pages', () => {
  it.each(['admin', 'sales_rep'] as const)('%s: when field stock is on for new jobs', async (role) => {
    H.rpc.mockResolvedValue({ data: 'batch', error: null });
    expect(await readTankWorkOpen(role)).toBe(true);
  });

  it.each([[[], false], [[{ id: 'J1' }], true]])('office with the switch off: only while a tank-stock job is open (%j)', async (data, open) => {
    H.rpc.mockResolvedValue({ data: 'at_completion', error: null });
    H.openTankJobs.mockResolvedValue({ data, error: null });
    expect(await readTankWorkOpen('admin')).toBe(open);
    expect(H.openTankJobs).toHaveBeenCalledWith(['jobs', ['select', 'id'], ['eq', 'stock_path', 'batch'], ['in', 'status', ['scheduled', 'in_progress']], ['is', 'deleted_at', null]]);
  });

  it('office: a setting that could not be read is never taken for "no", but an open tank-stock job still answers', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    await expect(readTankWorkOpen('admin')).rejects.toThrow(/could not be read/);
    H.openTankJobs.mockResolvedValue({ data: [{ id: 'J1' }], error: null });
    expect(await readTankWorkOpen('admin')).toBe(true);
  });

  it.each([[[], false], [[{ job_id: 'J1' }], true]])('crew: only while a tank-stock job is open (%j)', async (data, open) => {
    H.rpc.mockResolvedValue({ data, error: null });
    expect(await readTankWorkOpen('applicator')).toBe(open);
    expect(H.rpc).toHaveBeenCalledExactlyOnceWith('get_mixable_jobs');
  });

  it.each(['driver', 'office'] as const)('%s: never, and nothing is read', async (role) => {
    expect(await readTankWorkOpen(role)).toBe(false);
    expect(H.rpc).not.toHaveBeenCalled();
  });
});
