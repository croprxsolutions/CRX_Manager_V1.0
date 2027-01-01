import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDeliveryEntry, ENTRY_KEPT_MESSAGE, ENTRY_PLAN_CHANGED_MESSAGE, keepDeliveryEntry, restoreDeliveryEntry,
} from './deliveryEntryDraft';

const LINES = [{ id: 'a', quantity: 45 }, { id: 'b', quantity: 10 }];
const FULL = { a: 45, b: 10 };
const entry = (quantities: Record<string, number>, issueNotes = '') =>
  ({ quantities, issueType: issueNotes ? 'other' as const : 'none' as const, issueNotes });

beforeEach(() => { localStorage.clear(); vi.useRealTimers(); });

describe('deliveryEntryDraft', () => {
  it('gives back a short amount, and full for the other lines', () => {
    keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 40, b: 10 }));
    expect(restoreDeliveryEntry('u1', 'd1', LINES)).toEqual({
      quantities: { a: 40, b: 10 }, issueType: 'none', issueNotes: '', notice: { type: 'info', message: ENTRY_KEPT_MESSAGE },
    });
  });

  it('keeps an amount of 0 and the issue report', () => {
    keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 45, b: 0 }, 'one drum leaked'));
    expect(restoreDeliveryEntry('u1', 'd1', LINES)).toMatchObject({ quantities: { a: 45, b: 0 }, issueType: 'other', issueNotes: 'one drum leaked' });
  });

  it('says nothing when everything is full and no issue is reported', () => {
    keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 40, b: 10 }));
    keepDeliveryEntry('u1', 'd1', LINES, entry(FULL));
    expect(localStorage.length).toBe(0);
    expect(restoreDeliveryEntry('u1', 'd1', LINES)).toMatchObject({ quantities: FULL, notice: null });
  });

  it('asks for the amounts again when the planned quantity changed or the line is gone', () => {
    keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 40, b: 10 }));
    for (const lines of [[{ id: 'a', quantity: 42 }, { id: 'b', quantity: 10 }], [{ id: 'b', quantity: 10 }]]) {
      const kept = restoreDeliveryEntry('u1', 'd1', lines);
      expect(kept.quantities).toEqual(Object.fromEntries(lines.map((l) => [l.id, l.quantity])));
      expect(kept.notice).toEqual({ type: 'warning', message: ENTRY_PLAN_CHANGED_MESSAGE });
    }
  });

  it('belongs to one person and one delivery, and is gone once cleared or a week old', () => {
    keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 40, b: 10 }));
    expect(restoreDeliveryEntry('u2', 'd1', LINES).quantities).toEqual(FULL);
    expect(restoreDeliveryEntry('u1', 'd2', LINES).quantities).toEqual(FULL);
    vi.useFakeTimers({ now: Date.now() + 8 * 24 * 60 * 60 * 1000 });
    expect(restoreDeliveryEntry('u1', 'd1', LINES).quantities).toEqual(FULL);
    vi.useRealTimers();
    expect(restoreDeliveryEntry('u1', 'd1', LINES).quantities.a).toBe(40);
    clearDeliveryEntry('u1', 'd1');
    expect(restoreDeliveryEntry('u1', 'd1', LINES).quantities).toEqual(FULL);
  });

  it('ignores a copy dated far in the future, but allows a phone clock set back by hours', () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 40, b: 10 }));
    vi.setSystemTime(now - 5 * 60 * 60 * 1000);
    expect(restoreDeliveryEntry('u1', 'd1', LINES).quantities.a).toBe(40);
    vi.setSystemTime(now - 3 * 24 * 60 * 60 * 1000);
    expect(restoreDeliveryEntry('u1', 'd1', LINES).quantities).toEqual(FULL);
  });

  it('says when it could not keep the entry', () => {
    expect(keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 40, b: 10 }))).toBe(true);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(keepDeliveryEntry('u1', 'd1', LINES, entry({ a: 38, b: 10 }))).toBe(false);
    full.mockRestore();
  });

  it('ignores a stored copy it cannot read', () => {
    for (const bad of ['{', '[]', '"x"', JSON.stringify({ savedAt: Date.now(), lines: { a: { planned: 45, delivered: 'x' } }, issueType: 'nope' })]) {
      localStorage.setItem('crx_delivery_entry_u1_d1', bad);
      expect(restoreDeliveryEntry('u1', 'd1', LINES)).toMatchObject({ quantities: FULL, issueType: 'none', issueNotes: '' });
    }
  });
});
