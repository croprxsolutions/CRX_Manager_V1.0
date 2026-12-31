import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const { answers } = vi.hoisted(() => ({ answers: [] as Array<{ data: unknown; error: unknown }> }));
vi.mock('../../lib/db', () => ({
  supabase: { from: () => {
    const chain: Record<string, unknown> = {};
    for (const method of ['select', 'eq']) chain[method] = () => chain;
    chain.order = async () => answers.shift();
    return chain;
  } },
}));

import { useLastPassDay } from './useLastPassDay';

const pass = (day: string, over: object = {}) => ({ application_date: day, spray_date: null, applied_acres: 10, review_decision: null, job_applied_record_fields: [], ...over });
beforeEach(() => { answers.length = 0; });

it('a corrected pass counts as soon as the passes are read again, and a failed read keeps the last answer', async () => {
  answers.push({ data: [pass('2026-06-01')], error: null }, { data: [pass('2026-06-01', { spray_date: '2026-06-05' })], error: null }, { data: null, error: { message: 'down' } });
  const { result } = renderHook(() => useLastPassDay('job-1', 'completed'));
  await waitFor(() => expect(result.current.lastPassLogged).toBe('2026-06-01'));
  act(() => result.current.onPassesRead());
  await waitFor(() => expect(result.current.lastPassLogged).toBe('2026-06-05'));
  act(() => result.current.onPassesRead());
  await waitFor(() => expect(answers).toHaveLength(0));
  await act(async () => {});
  expect(result.current.lastPassLogged).toBe('2026-06-05');
});

it("never shows the last job's day on another job", async () => {
  answers.push({ data: [pass('2026-06-05')], error: null }, { data: [], error: null });
  const { result, rerender } = renderHook(({ id }) => useLastPassDay(id, 'completed'), { initialProps: { id: 'job-1' } });
  await waitFor(() => expect(result.current.lastPassLogged).toBe('2026-06-05'));
  rerender({ id: 'job-2' });
  expect(result.current.lastPassLogged).toBeNull();
  await act(async () => {});
  expect(result.current.lastPassLogged).toBeNull();
});
