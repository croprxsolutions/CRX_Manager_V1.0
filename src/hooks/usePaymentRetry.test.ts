import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePaymentRetry } from './usePaymentRetry';

const args = { p_customer_id: 'farm', p_total_cents: 10000, p_payment_method: 'ach', p_reference_number: '123' };
const mount = (actor = 'office') => renderHook(() => usePaymentRetry('allocate_payment', actor));

describe('unconfirmed payments', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the key, exact arguments and confirmed date across a reload, separately for each actor', () => {
    const check = { ...args, p_payment_method: 'check' };
    const view = mount();
    const original = view.result.current.begin(check);
    original.refused({ message: 'DUPLICATE_CHECK_RECEIPT: already saved' });
    const confirmation = { token: 'reviewed', paymentDate: '2026-12-14' };
    const override = view.result.current.begin(check, confirmation);
    expect(override.key).toBe(original.key);
    view.unmount();
    const other = mount('other');
    expect(other.result.current.notice).toBeNull();
    expect(other.result.current.begin(check).key).not.toBe(original.key);
    const retry = mount().result.current.begin(check);
    expect(retry).toMatchObject({ key: original.key, confirmation });
    retry.success();
    expect(mount().result.current.notice).toBeNull();
    expect(mount('other').result.current.notice).toBeTruthy();
  });

  it('keeps the earlier send after a failed sign-in and clears it on a definitive refusal', () => {
    const first = mount().result.current.begin(args);
    const retry = mount().result.current.begin(args);
    retry.refused({ code: 'P0001', message: 'Not authorized to allocate payments' });
    const next = mount().result.current.begin(args);
    expect(next.key).toBe(first.key);
    next.refused({ code: 'P0001', message: 'STALE_INVOICE_LIST: nothing was saved' });
    expect(mount().result.current.notice).toBeNull();
    expect(mount().result.current.begin(args).key).not.toBe(first.key);
  });

  it('stops before sending when storage cannot retain the key', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const view = mount();
    expect(() => view.result.current.begin(args)).toThrow('Payment not sent');
  });

  it('does not renew the receipt lifetime on a retry or send after expiry', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const first = mount().result.current.begin(args);
    vi.setSystemTime(start + 23 * 3600000);
    expect(mount().result.current.begin(args).key).toBe(first.key);
    vi.setSystemTime(start + 25 * 3600000);
    const view = mount();
    expect(() => view.result.current.begin(args)).toThrow('Cannot safely retry');
    expect(view.result.current.notice).toBeTruthy();
  });
});
