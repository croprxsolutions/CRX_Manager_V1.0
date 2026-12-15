import { beforeEach, describe, expect, it } from 'vitest';
import { findFinishedOrder, finishedFormDiffers, markEffectsRan, markDraftFinished, plainId } from './newOrderIntent';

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

  it('stores a short hash and keeps it after effects run', () => {
    const signature = JSON.stringify({ notes: 'sold-form'.repeat(1000) });
    markDraftFinished('draft-1', 'order-1', signature);
    const storedSig = () => JSON.parse(window.localStorage.getItem('crx_new_order_finished')!)['draft-1'].sig;
    const sig = storedSig();
    expect(sig.length).toBeLessThan(20);
    expect(sig).not.toBe(signature);
    expect(finishedFormDiffers('draft-1', signature)).toBe(false);
    expect(finishedFormDiffers('draft-1', 'different-form')).toBe(true);
    markEffectsRan('draft-1');
    expect(storedSig()).toBe(sig);
    expect(finishedFormDiffers('draft-1', signature)).toBe(false);
  });

  it('ignores missing, absent and non-string signatures', () => {
    window.localStorage.setItem('crx_new_order_finished', JSON.stringify({
      'draft-1': { orderId: 'order-1', atMs: Date.now(), sig: 123 },
      'draft-2': { orderId: 'order-2', atMs: Date.now() },
    }));
    expect(finishedFormDiffers('draft-1', 'form')).toBe(false);
    expect(finishedFormDiffers('draft-2', 'form')).toBe(false);
    expect(finishedFormDiffers('missing', 'form')).toBe(false);
  });
});
