import { describe, expect, it } from 'vitest';
import { changedPricesMessage, lookedUpPrices } from './fieldInvoicePrices';

const line = (product_id: string | null, unit_price_cents: number, price_source: string | null, more = {}) =>
  ({ invoice_id: 'inv-1', product_id, unit_price_cents, price_source, unit_size: 'Gal', description: `Product ${product_id}`, is_application_fee: false, ...more });
const message = (before: ReturnType<typeof line>[], after: ReturnType<typeof line>[], farms?: Map<string, { id: string; name: string }>) =>
  changedPricesMessage('INV-1', lookedUpPrices(before, 'home', farms), lookedUpPrices(after, 'home', farms));

describe('changedPricesMessage', () => {
  it('names the invoice and each looked-up price that came out different, with both prices', () => {
    const said = message([line('a', 2500, 'quoted'), line('b', 900, 'tier')], [line('a', 4000, 'tier'), line('b', 900, 'tier')]);
    expect(said).toContain('Invoice INV-1: ');
    expect(said).toContain('Product a was $25.00 per Gal and is now $40.00 per Gal.');
    expect(said).not.toContain('Product b');
    // A typed price is for every farm on the invoice, so the note never sends people there.
    expect(said).not.toMatch(/type/);
  });

  it('names the farm on an invoice split between farms, also another farm than the open one', () => {
    const farms = new Map([['inv-1', { id: 'home', name: 'Home Farm' }], ['inv-2', { id: 'north', name: 'North Farm' }]]);
    const both = (north: number) => [line('a', 3000, 'tier'), line('a', north, 'quoted', { invoice_id: 'inv-2' })];
    const said = message(both(2250), both(4000), farms);
    expect(said).toContain('Product a for North Farm was $22.50 per Gal and is now $40.00 per Gal.');
    expect(said).not.toContain('Home Farm');
  });

  it('still compares a farm\'s price when the same save adds another farm, or takes one off', () => {
    const farms = new Map([['inv-1', { id: 'home', name: 'Home Farm' }], ['inv-2', { id: 'north', name: 'North Farm' }]]);
    const one = lookedUpPrices([line('a', 2500, 'quoted')], 'home');
    const two = lookedUpPrices([line('a', 4000, 'tier'), line('a', 900, 'tier', { invoice_id: 'inv-2' })], 'home', farms);
    expect(changedPricesMessage('INV-1', one, two)).toContain('. Product a for Home Farm was $25.00 per Gal and is now $40.00 per Gal. ');
    expect(changedPricesMessage('INV-1', two, one)).toContain('. Product a was $40.00 per Gal and is now $25.00 per Gal. ');
  });

  it.each([
    ['the same prices', [line('a', 2500, 'quoted')], [line('a', 2500, 'tier')]],
    ['a price typed before', [line('a', 2500, 'manual')], [line('a', 4000, 'tier')]],
    ['a price typed now', [line('a', 2500, 'quoted')], [line('a', 4000, 'manual')]],
    ['a product added or taken off', [line('a', 2500, 'quoted')], [line('b', 4000, 'tier')]],
    ['the application fee', [line('a', 2500, 'tier', { is_application_fee: true })], [line('a', 4000, 'tier', { is_application_fee: true })]],
    ['a line without a product', [line(null, 2500, 'tier')], [line(null, 4000, 'tier')]],
  ])('says nothing for %s', (_, before, after) => {
    expect(message(before, after)).toBeNull();
  });

  it('compares a product split over two lines as one, in any order', () => {
    const two = [line('a', 2500, 'quoted'), line('a', 4000, 'tier')];
    expect(message(two, [...two].reverse())).toBeNull();
    expect(message(two, [line('a', 4000, 'tier')])).toContain('was $25.00 per Gal and $40.00 per Gal and is now $40.00 per Gal');
  });
});
