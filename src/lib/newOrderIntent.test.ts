import { beforeEach, describe, expect, it } from 'vitest';
import { findFinishedOrder, findFinishedSignature, markEffectsRan, markDraftFinished, plainId } from './newOrderIntent';

describe('plainId (finished-sale marker)', () => {
  beforeEach(() => window.localStorage.clear());

  it('keeps a database id exactly', () => {
    const id = '3f2b9c1e-8a47-4d0b-b6e5-0123456789ab';
    expect(plainId(id)).toBe(id);
    expect(plainId(id.toUpperCase())).toBe(id.toUpperCase());
    markDraftFinished('draft-1', id);
    expect(findFinishedOrder('draft-1')).toBe(id);
  });

  it('drops anything that is not an id character', () => {
    expect(plainId('order_5 <x>"')).toBe('order_5x');
  });
});

describe('finished form signatures', () => {
  beforeEach(() => window.localStorage.clear());

  it('round-trips a signature and keeps it after effects run', () => {
    markDraftFinished('draft-1', 'order-1', 'sold-form');
    expect(findFinishedSignature('draft-1')).toBe('sold-form');
    markEffectsRan('draft-1');
    expect(findFinishedSignature('draft-1')).toBe('sold-form');
  });

  it('ignores non-string signatures and missing entries', () => {
    window.localStorage.setItem('crx_new_order_finished', JSON.stringify({
      'draft-1': { orderId: 'order-1', atMs: Date.now(), sig: 123 },
    }));
    expect(findFinishedSignature('draft-1')).toBeNull();
    expect(findFinishedSignature('missing')).toBeNull();
  });
});
