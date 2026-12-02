import { afterEach, expect, it, vi } from 'vitest';
import { withMapReadDeadline } from './mapReadDeadline';

afterEach(() => vi.useRealTimers());

it('clears the timer when the map read succeeds', async () => {
  vi.useFakeTimers();
  const abortSignal = vi.fn((_signal: AbortSignal) => Promise.resolve('fields'));

  await expect(withMapReadDeadline({ abortSignal })).resolves.toBe('fields');

  expect(vi.getTimerCount()).toBe(0);
  expect(abortSignal.mock.calls[0][0].aborted).toBe(false);
});

it('aborts and rejects at the deadline even if the read never settles', async () => {
  vi.useFakeTimers();
  const abortSignal = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
  const result = expect(withMapReadDeadline({ abortSignal })).rejects.toThrow('Map read timed out');
  const signal = abortSignal.mock.calls[0][0];

  await vi.advanceTimersByTimeAsync(14_999);
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);

  await result;
  expect(signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
