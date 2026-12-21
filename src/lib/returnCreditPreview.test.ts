import { describe, expect, it } from 'vitest';
import { billedRateLabel, previewReturnCredit, repReturnableQty, type ReturnLineSource } from './returnCreditPreview';

const lot = (id: string, lotQty: number, lotCents: number, usedQty = 0, usedCents = 0): ReturnLineSource => ({
  order_item_id: 'oi-1', invoice_item_id: id, invoice_number: `INV-${id}`, posted_at: null,
  lot_qty: lotQty, lot_cents: lotCents, used_qty: usedQty, used_cents: usedCents, on_draft: false,
  unlinked_qty: 0, unlinked_cents: 0, unbilled_first_qty: 0,
});
const draft = (id: string, qty: number, cents: number): ReturnLineSource => ({ ...lot(id, qty, cents), on_draft: true });

describe('previewReturnCredit (A2: the same per-line rule as create_return)', () => {
  it('credits what the invoice billed, not the order price ($46.80, not $48.80)', () => {
    const p = previewReturnCredit([lot('a', 10, 46800)], 2);
    expect(p.totalCents).toBe(9360);
    expect(p.parts).toEqual([{ invoiceItemId: 'a', invoiceNumber: 'INV-a', qty: 2, cents: 9360, rateCents: 4680 }]);
    expect(p.unbilledQty).toBe(0);
  });

  it('fills oldest first across two invoices, each at its own rate', () => {
    const p = previewReturnCredit([lot('a', 3, 14640), lot('b', 3, 14040)], 4);
    expect(p.parts.map((x) => [x.invoiceItemId, x.qty, x.cents])).toEqual([['a', 3, 14640], ['b', 1, 4680]]);
    expect(p.totalCents).toBe(19320);
  });

  it('skips a lot already returned and prices from the next one ($110, never a pooled $130)', () => {
    const p = previewReturnCredit([lot('a', 5, 50000, 5, 50000), lot('b', 5, 58440)], 1);
    expect(p.parts).toEqual([{ invoiceItemId: 'b', invoiceNumber: 'INV-b', qty: 1, cents: 11688, rateCents: 11688 }]);
  });

  it('a lot returned in parts adds up to exactly what it billed (odd cent)', () => {
    const first = previewReturnCredit([lot('a', 0.5, 501)], 0.25);
    expect(first.totalCents).toBe(251);
    const second = previewReturnCredit([lot('a', 0.5, 501, 0.25, 251)], 0.25);
    expect(second.totalCents).toBe(250);
  });

  it('never more than what is left of a line after an older over-credit', () => {
    expect(previewReturnCredit([lot('a', 10, 46800, 8, 39040)], 2).totalCents).toBe(7760);
  });

  it('units beyond the posted lines show as not billed, with no credit', () => {
    const p = previewReturnCredit([lot('a', 5, 23400)], 8);
    expect(p.parts.map((x) => x.qty)).toEqual([5]);
    expect(p.unbilledQty).toBe(3);
    expect(p.totalCents).toBe(23400);
    expect(previewReturnCredit([], 2)).toEqual({ parts: [], unbilledQty: 2, draftQty: 0, totalCents: 0 });
  });

  it('units on a draft read as waiting for that draft, not as no credit (Sol r1 M19)', () => {
    const p = previewReturnCredit([lot('a', 5, 23400), draft('d', 3, 14040)], 8);
    expect(p.parts.map((x) => x.invoiceItemId)).toEqual(['a']);
    expect(p.draftQty).toBe(3);
    expect(p.unbilledQty).toBe(0);
    const q = previewReturnCredit([lot('a', 5, 23400), draft('d', 1, 4680)], 8);
    expect([q.draftQty, q.unbilledQty]).toEqual([1, 2]);
  });

  it('a part never credits more than its own units: an old $50 credit is not handed back (Sol r2 #14)', () => {
    expect(previewReturnCredit([lot('a', 10, 100000, 1, 5000)], 1).totalCents).toBe(10000);
  });

  it('old credits that name no line count at what they refunded (Sol r2 #15)', () => {
    const old = { unlinked_qty: 1, unlinked_cents: 15000 };
    const p = previewReturnCredit([{ ...lot('a', 3, 30000), ...old }], 2);
    expect(p.totalCents).toBe(15000);
    expect(p.parts.map((x) => x.qty)).toEqual([2]);
  });
});

describe('previewReturnCredit (X9: a return comes off the units on no invoice first)', () => {
  const off = (rows: ReturnLineSource[], qty: number) => rows.map((r) => ({ ...r, unbilled_first_qty: qty }));

  it('#4025 shows the billed rate even when the first four gallons earn no credit', () => {
    const lines = off([lot('a', 6, 28080)], 4);
    expect(billedRateLabel(lines, 'gal')).toMatch(/billed \$46\.80\/gal.*4 gal unbilled/);
    expect([4, 5, 10].map(qty => previewReturnCredit(lines, qty).totalCents)).toEqual([0, 4680, 28080]);
  });

  it('names the unbilled units first when the billed rest is only on a draft invoice', () => {
    expect(billedRateLabel(off([draft('d', 3, 14040)], 4), 'gal')).toBe('on a draft invoice: post it first · 4 gal unbilled first (no credit)');
  });

  it('10 delivered, 6 billed, 4 returned: the 4 are the unbilled ones, no credit (Taha, 30 Nov Q1)', () => {
    const p = previewReturnCredit(off([lot('a', 6, 28080)], 4), 4);
    expect(p).toEqual({ parts: [], draftQty: 0, unbilledQty: 4, totalCents: 0 });
  });

  it('return 5 when 4 are unbilled: 4 off unbilled, 1 credited from the billed line at its billed rate', () => {
    const p = previewReturnCredit(off([lot('a', 6, 28080)], 4), 5);
    expect(p.parts).toEqual([{ invoiceItemId: 'a', invoiceNumber: 'INV-a', qty: 1, cents: 4680, rateCents: 4680 }]);
    expect([p.unbilledQty, p.totalCents]).toEqual([4, 4680]);
  });

  it('units off unbilled never wait on a draft; only units beyond them and the posted lines do', () => {
    const p = previewReturnCredit(off([lot('a', 5, 23400), draft('d', 3, 14040)], 2), 9);
    expect(p.parts.map((x) => x.qty)).toEqual([5]);
    expect([p.unbilledQty, p.draftQty]).toEqual([2, 2]);
  });
});

describe('repReturnableQty (Sol r2 #19: a sales rep may return only billed units)', () => {
  it('caps a rep at what is still free on posted lines', () => {
    expect(repReturnableQty([lot('a', 5, 23400, 1, 4680), draft('d', 3, 14040)], 8)).toBe(4);
    expect(repReturnableQty([], 8)).toBe(0);
    expect(repReturnableQty([lot('a', 5, 23400)], 3)).toBe(3);
  });
});

describe('billedRateLabel (Sol r4 #16)', () => {
  it('skips a billed line exhausted by an old unlinked credit', () => {
    const lines = [lot('a', 1, 3000), lot('b', 2, 9000)].map(line => ({
      ...line, unlinked_qty: 1, unlinked_cents: 3000,
    }));
    expect(billedRateLabel(lines, 'gal')).toBe('billed $45.00/gal');
  });

  it('a failed preview read says the preview is unavailable, never a $0 "not billed"', () => {
    expect(billedRateLabel([lot('a', 1, 123456)], 'gal')).toBe('billed $1,234.56/gal');
    expect(billedRateLabel(null, 'gal')).toBe('credit preview unavailable');
    expect(billedRateLabel([], 'gal')).toBe('not billed yet: no credit');
    expect(billedRateLabel([draft('d', 3, 14040)], 'gal')).toBe('on a draft invoice: post it first');
    expect(billedRateLabel([lot('a', 10, 46800, 10, 46800), lot('b', 5, 23400)], 'gal')).toBe('billed $46.80/gal');
  });
});
