import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '../types';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../lib/tankJobs', () => ({ readTankWorkOpen: read }));

import { useTankWorkOpen } from './useTankWorkOpen';

const settle = () => act(async () => { await Promise.resolve(); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const comeBack = () => act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
const show = async (role: UserRole | undefined = 'applicator') => {
  const shown = renderHook((props: { role: UserRole | undefined; page: string }) => useTankWorkOpen(props.role, props.page, true), { initialProps: { role, page: '/field' } });
  await settle();
  return shown;
};

beforeEach(() => { vi.useFakeTimers(); read.mockReset().mockResolvedValue(false); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('useTankWorkOpen', () => {
  it('finds a tank job made after the app was opened, when the person comes back to the window', async () => {
    const { result } = await show();
    expect(result.current).toBe(false);
    read.mockResolvedValue(true);
    await wait(61_000);
    expect(read).toHaveBeenCalledTimes(1); // no timer asks on its own
    await comeBack();
    expect(result.current).toBe(true);
    expect(read).toHaveBeenCalledTimes(2); // one return fires two events and asks once
  });

  it('finds it when the person moves to another page, and hides the links again once the tank work is done', async () => {
    const { result, rerender } = await show();
    read.mockResolvedValue(true);
    await wait(61_000);
    rerender({ role: 'applicator', page: '/jobs' });
    await settle();
    expect(result.current).toBe(true);
    read.mockResolvedValue(false);
    await wait(61_000);
    rerender({ role: 'applicator', page: '/field' });
    await settle();
    expect(result.current).toBe(false);
  });

  it('asks at most once a minute', async () => {
    const { rerender } = await show();
    await wait(30_000);
    await comeBack();
    for (const page of ['/jobs', '/team-board', '/field']) rerender({ role: 'applicator', page });
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not ask while the window is hidden', async () => {
    await show();
    await wait(61_000);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await comeBack();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('recovers after a failed first read, and a later failure keeps the last answer', async () => {
    read.mockRejectedValueOnce(new Error('Failed to fetch'));
    const { result } = await show();
    expect(result.current).toBe(false);
    read.mockResolvedValue(true);
    await wait(61_000);
    await comeBack();
    expect(result.current).toBe(true);
    read.mockRejectedValue(new Error('Failed to fetch'));
    await wait(61_000);
    await comeBack();
    expect(read).toHaveBeenCalledTimes(3);
    expect(result.current).toBe(true);
  });

  it('asks at once for another role, and ignores the late answer for the first', async () => {
    let first!: (open: boolean) => void;
    read.mockReturnValueOnce(new Promise((resolve) => { first = resolve; }));
    const { result, rerender } = await show('applicator');
    rerender({ role: 'admin', page: '/field' });
    await settle();
    expect(read).toHaveBeenLastCalledWith('admin', true);
    await act(async () => { first(true); });
    expect(result.current).toBe(false);
  });
});
