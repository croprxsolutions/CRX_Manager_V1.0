import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearRepeatSource, pendingRepeatSource, rememberRepeatSource } from './pendingRepeatSource';

describe('pendingRepeatSource (#4212)', () => {
  afterEach(() => { window.sessionStorage.clear(); vi.restoreAllMocks(); });

  it('keeps the first source for 10 minutes, per rep and customer', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    rememberRepeatSource('rep-1', 'cust-1', 'quote-old');
    rememberRepeatSource('rep-1', 'cust-1', 'quote-copy'); // the retry after reload sees the copy as newest
    expect(pendingRepeatSource('rep-1', 'cust-1')).toBe('quote-old');
    expect(pendingRepeatSource('rep-2', 'cust-1')).toBeNull();
    expect(pendingRepeatSource('rep-1', 'cust-2')).toBeNull();
    now.mockReturnValue(1_000_000 + 11 * 60 * 1000);
    expect(pendingRepeatSource('rep-1', 'cust-1')).toBeNull();
  });

  it('is cleared once the copy is confirmed', () => {
    rememberRepeatSource('rep-1', 'cust-1', 'quote-old');
    clearRepeatSource('rep-1', 'cust-1');
    expect(pendingRepeatSource('rep-1', 'cust-1')).toBeNull();
  });

  it('falls back to no memory when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    rememberRepeatSource('rep-1', 'cust-1', 'quote-old');
    expect(pendingRepeatSource('rep-1', 'cust-1')).toBeNull();
  });
});
