import { describe, expect, it } from 'vitest';
import type { QuoteVersion } from '../types';
import { isRaisedLineRefusal, refusalLead, refusalSteps, sentLineState, sentItemsOf, unsentQuoteChange, type PriceLockLine, type QuotePriceChange } from './quotePriceLock';

type SentItem = QuoteVersion['snapshot_data']['sections'][number]['items'][number];

function sentItem(overrides: Partial<SentItem>): SentItem {
  return {
    product_id: 'p1', product_name: 'P', sku: null, sort_order: 0, notes: null, price_per_unit: 10,
    current_cost: 6, suggested_rate: null, actual_rate: null, rate_unit: null, oz_per_acre: null,
    price_per_acre: null, acres: null, total_units_needed: 2, unit_size: 'gal', profit: 8, total_price: 20,
    net_margin: 40, calc_mode: 'units_direct', price_unit: null,
    ...overrides,
  };
}

function version(items: SentItem[], number = 1, customerId = 'c1'): QuoteVersion {
  return {
    id: `v${number}`, quote_id: 'q1', version_number: number, sent_by: 'u1', sent_at: '2026-10-25T00:00:00Z',
    sent_method: 'presented', pdf_url: null, notes: null,
    snapshot_data: {
      quote: {
        quote_number: 'Q', customer_id: customerId, tier: 1, status: 'sent', total_price: 20, valid_days: 15,
        expires_at: null, header_notes: null, footer_notes: null, is_planned: false, commission_split: null,
      },
      sections: [{ section_name: 'S', sort_order: 0, section_notes: null, section_header_notes: null, needed_by_date: null, items }],
    },
  };
}

describe('quote price lock (mirrors _assert_quote_prices_as_sent)', () => {
  const withIds = [sentItem({ quote_item_id: 'i1' })];

  it('matches a line by its id, product and price when the version records ids', () => {
    expect(sentLineState(withIds, { id: 'i1', product_id: 'p1', price_per_unit: 10 })).toBeNull();
    expect(sentLineState(withIds, { id: 'i1', product_id: 'p1', price_per_unit: 12 })).toEqual({ kind: 'price', sentCents: 1000 });
    // A new line of a product that was sent, at the same price, is still a line the customer was not sent.
    expect(sentLineState(withIds, { product_id: 'p1', price_per_unit: 10 })).toEqual({ kind: 'new' });
    expect(sentLineState(withIds, { id: 'i1', product_id: 'p2', price_per_unit: 10 })).toEqual({ kind: 'new' });
  });

  it('matches by product for a version written before line ids', () => {
    const legacy = [sentItem({})];
    expect(sentLineState(legacy, { product_id: 'p1', price_per_unit: 10 })).toBeNull();
    expect(sentLineState(legacy, { product_id: 'p1', price_per_unit: 11 })).toEqual({ kind: 'price', sentCents: 1000 });
    expect(sentLineState(legacy, { product_id: 'p2', price_per_unit: 10 })).toEqual({ kind: 'new' });
  });

  it('needs a re-send for a changed customer, a changed line, or an unreadable newer version', () => {
    const v1 = version(withIds);
    const lines = [{ id: 'i1', product_id: 'p1', price_per_unit: 10 }];
    expect(unsentQuoteChange({ lastSent: v1, newestVersionNumber: 1, customerId: 'c1', lines, priceChanges: [] })).toBeNull();
    expect(unsentQuoteChange({ lastSent: v1, newestVersionNumber: 1, customerId: 'c2', lines, priceChanges: [] })).toBe('customer');
    expect(unsentQuoteChange({ lastSent: v1, newestVersionNumber: 1, customerId: 'c1',
      lines: [...lines, { product_id: 'p1', price_per_unit: 10 }], priceChanges: [] })).toBe('prices');
    expect(unsentQuoteChange({ lastSent: v1, newestVersionNumber: 2, customerId: 'c1', lines, priceChanges: [] })).toBe('unreadable');
    expect(unsentQuoteChange({ lastSent: null, newestVersionNumber: 0, customerId: 'c1', lines, priceChanges: [] })).toBeNull();
  });

  // Item 10b (Mason 2026-10-27, 20261029120000): a saved line's price may change without a re-send
  // when save_quote recorded the change since the version was sent; a raise also needs the
  // grower's tick at that price or higher (20261101100000).
  it('a changed price needs no re-send only when the database recorded it', () => {
    const v1 = version(withIds);
    const at = (price: number, saved = price) => [{ id: 'i1', product_id: 'p1', price_per_unit: price, saved_price_per_unit: saved }];
    const change = (o: Partial<QuotePriceChange>): QuotePriceChange => ({
      id: 1, quote_item_id: 'i1', product_id: 'p1', new_price_cents: 900, sent_version: 1, grower_confirmed_by: null, ...o,
    });
    const check = (lines: PriceLockLine[], priceChanges: QuotePriceChange[]) =>
      unsentQuoteChange({ lastSent: v1, newestVersionNumber: 1, customerId: 'c1', lines, priceChanges });
    // Saved lower price with its record: fine. Without one, or recorded under another version: re-send.
    expect(check(at(9), [change({})])).toBeNull();
    expect(check(at(9), [])).toBe('prices');
    expect(check(at(9), [change({ sent_version: 0 })])).toBe('prices');
    expect(check(at(9), [change({ sent_version: null })])).toBe('prices');
    // Only the latest record counts.
    expect(check(at(9), [change({}), change({ id: 2, new_price_cents: 950 })])).toBe('prices');
    expect(check(at(9), [change({ id: 2 }), change({ new_price_cents: 950 })])).toBeNull();
    // A raise needs the grower's tick at that price or higher.
    expect(check(at(12), [change({ new_price_cents: 1200 })])).toBe('prices');
    expect(check(at(12), [change({ new_price_cents: 1200, grower_confirmed_by: 'u1' })])).toBeNull();
    expect(check(at(12), [change({ new_price_cents: 1100, grower_confirmed_by: 'u1' }), change({ id: 2, new_price_cents: 1200 })])).toBe('prices');
    // An unsaved price is recorded by the save that comes first.
    expect(check(at(9, 10), [])).toBeNull();
    // Still shown on the line, so the rep sees what the customer was sent.
    expect(sentLineState(withIds, { id: 'i1', product_id: 'p1', price_per_unit: 12 })).toEqual({ kind: 'price', sentCents: 1000 });
    // A version written before line ids cannot tell the lines apart: still a re-send.
    expect(unsentQuoteChange({ lastSent: version([sentItem({})]), newestVersionNumber: 1, customerId: 'c1',
      lines: at(12), priceChanges: [change({ new_price_cents: 1200, grower_confirmed_by: 'u1' })] })).toBe('prices');
  });

  it('allows a removed line when the version records ids, but not when lines pair by product', () => {
    const twoWithIds = version([sentItem({ quote_item_id: 'i1' }), sentItem({ quote_item_id: 'i2', product_id: 'p2' })]);
    const oneLine = [{ id: 'i1', product_id: 'p1', price_per_unit: 10 }];
    expect(unsentQuoteChange({ lastSent: twoWithIds, newestVersionNumber: 1, customerId: 'c1', lines: oneLine, priceChanges: [] })).toBeNull();
    const twoLegacy = version([sentItem({}), sentItem({ product_id: 'p2' })]);
    expect(unsentQuoteChange({ lastSent: twoLegacy, newestVersionNumber: 1, customerId: 'c1', lines: oneLine, priceChanges: [] })).toBe('prices');
    expect(sentItemsOf(twoLegacy)).toHaveLength(2);
  });
});

describe('isRaisedLineRefusal (Mason, 2026-12-29)', () => {
  const start = "Product (Corn program) was sent for 10 at $12 and now says 100. This quote's prices ended Dec 28, 2026, so only what was sent keeps that price. ";
  it.each([
    "Set that line back to 10 and save. Then order the rest at today's price ($15).",
    "Set that line back to 50 (already ordered or on a job) and save. Put the rest on a new line at today's price ($15), then send the quote.",
    "Its pass has a job, so the line can't change: put the rest on a new quote at today's price ($15), or cancel that job first. Canceling it also ends the $12 price, unless the pass was Firm by that date.",
  ])('knows the database sentence that ends "%s"', (end) => {
    expect(isRaisedLineRefusal(start + end)).toBe(true);
  });
  it('is not a moved price', () => {
    expect(isRaisedLineRefusal('This quote\'s prices ended Dec 01, 2026 and Product is now $11 (quoted $10). Choose "Use today\'s prices", save and send the quote again, then try again.')).toBe(false);
  });
});

// The texts are the server's own (20270503010000): _expired_quote_raised_line, _orders_refuse_expired_quote_moved_price, _jobs_refuse_expired_quote_price.
describe('a price refusal, for the person reading it', () => {
  const raised = 'Product (Corn pass 1) was sent for 10 at $12 and now says 100. This quote\'s prices ended Dec 28, 2026, so only what was sent keeps that price. Set that line back to 10 and save. Put the rest on a new line at today\'s price ($15), then send the quote.';
  const moved = 'This quote\'s prices ended Dec 28, 2026 and Product is now $15 (quoted $12). Choose "Use today\'s prices", save and send the quote again, then schedule the job.';
  const sendOnly = 'This quote\'s prices ended Dec 28, 2026 and Product\'s price was changed after it was last sent. Send the quote again, then try again.';
  const withJob = 'Product (Corn pass 1) was sent for 10 at $12 and now says 100. This quote\'s prices ended Dec 28, 2026, so only what was sent keeps that price. Its pass has a job, so the line can\'t change: put the rest on a new quote at today\'s price ($15), or cancel that job first. Canceling it also ends the $12 price, unless the pass was Firm by that date.';
  const partOrdered = 'Product (Corn pass 1) was sent for 10 at $12. This quote\'s prices ended Dec 28, 2026, so only what was sent keeps that price. A job takes the whole line and 4 are already ordered or on a job: set that line to 6 and save, then schedule the job. For more, put the rest on a new pass at today\'s price ($15) and send the quote.';
  const reader = { locked: true, mayRevise: true, isPhone: false, canEmail: true, canOpenJobs: true };

  it('is cut to what is wrong and the next step, and keeps every number', () => {
    expect(refusalSteps(raised, reader)).toBe('Product (Corn pass 1) was sent for 10 at $12 and now says 100. Prices ended Dec 28, 2026. Set that line back to 10 and save. Put the rest on a new line at today\'s $15, then send the quote.');
    expect(refusalSteps(partOrdered, reader)).toBe('Product (Corn pass 1) was sent for 10 at $12. Prices ended Dec 28, 2026. 4 are already ordered or on a job: set that line to 6 and save, then schedule the job. For more, put the rest on a new pass at today\'s $15 and send the quote.');
    expect(refusalSteps(moved, reader)).toBe(moved);
  });

  it('starts with Revise quote on a locked quote, and says where it is on a phone', () => {
    expect(refusalLead(raised, reader)).toBe('Press Revise quote first. ');
    expect(refusalLead(moved, { ...reader, isPhone: true })).toBe('Press Revise quote first (under the "..." menu). ');
    expect(refusalLead(raised, { ...reader, locked: false })).toBe('');
  });

  it('names who can when this person may not change or send the quote, locked or not', () => {
    for (const locked of [true, false]) {
      expect(refusalLead(raised, { ...reader, locked, mayRevise: false, creatorName: 'Sam Reed' }))
        .toBe('Ask Sam Reed or an admin: only they can change and send this quote. ');
      expect(refusalLead(sendOnly, { ...reader, locked, mayRevise: false }))
        .toBe('Ask the rep who made this quote or an admin: only they can change and send this quote. ');
    }
  });

  it('a quote that only needs sending needs no Revise, unless it cannot be emailed', () => {
    expect(refusalLead(sendOnly, reader)).toBe('');
    expect(refusalLead(sendOnly, { ...reader, canEmail: false })).toBe('Press Revise quote first. ');
    // The older lock texts (_assert_quote_prices_as_sent): one only asks for a send too, one also offers Rewind.
    expect(refusalLead('V3 of this quote was saved before sent versions were protected, so its prices cannot be confirmed. Send the quote to the customer again, then try again.', reader)).toBe('');
    expect(refusalLead('Product was sent at $12. Send the quote to the customer again (it becomes V4), or rewind it to V3, then try again.', reader)).toBe('Press Revise quote first. '); // Rewind shows only on a revised quote.
  });

  it('a picked expiry date that has passed must change first, which a locked quote refuses', () => {
    const datePassed = 'This quote\'s prices ended Dec 28, 2026 and Product\'s price was changed after it was last sent. The expiry date picked for this quote (Dec 28, 2026) has passed: under "Expires", pick a later date or the season end before sending it. Send the quote again, then try again.';
    expect(refusalLead(datePassed, reader)).toBe('Press Revise quote first. ');
  });

  it('a pass with a job never says Revise (the line stays locked), and sends a rep without the Jobs page to the office', () => {
    expect(refusalLead(withJob, reader)).toBe('');
    expect(refusalLead(withJob, { ...reader, mayRevise: false })).toBe('');
    expect(refusalSteps(withJob, reader)).toContain('put the rest on a new quote at today\'s $15. Or cancel that job first, if it is not completed.');
    expect(refusalSteps(withJob, { ...reader, canOpenJobs: false })).toContain('Or ask the office to cancel that job first, if it is not completed.');
  });

  it('leaves the plain sentence for other logins alone', () => {
    const office = 'This quote has expired and its prices must be re-sent. Ask the office.';
    expect(refusalLead(office, { ...reader, mayRevise: false }) + refusalSteps(office, reader)).toBe(office);
  });
});
