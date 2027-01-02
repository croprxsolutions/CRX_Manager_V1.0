import { describe, expect, it } from 'vitest';
import { bookedExtraAllowed, buildDrawRow, firmDoneMaybeLeft, levelLeft, pickerTotals, priceMoved, rowAmounts, type DrawLine, type DrawRow } from './bookingDrawPicker';

/** One line as get_booking_draw_lines returns it; a test lists a product's lines in draw order. */
const line = (unitsLeft: number | string, price: number, level: DrawLine['level'], priorUnits: number | string = 0, priorMoney: number | string = 0): DrawLine =>
  ({ unitsLeft, price, level, priorUnits, priorMoney, keepsPrice: false });
const row = (lines: DrawLine[], patch: Partial<DrawRow> = {}, booked = lines.reduce((s, l) => s + Number(l.unitsLeft) + Number(l.priorUnits), 0)): DrawRow => ({
  ...buildDrawRow({
    product_id: 'p1', product_name: 'Atrazine 4L', unit: 'gal', lines, booked, todayPrice: 5.45,
  }),
  ...patch,
});

describe('buildDrawRow', () => {
  it('a Firm product starts ticked with what is left of its Firm lines', () => {
    const r = row([line(60, 5.2, 'firm'), line(40, 5.2, 'maybe')]);
    expect([r.level, r.checked, r.qty, r.firmLeft, r.maybeLeft, r.remaining]).toEqual(['firm', true, '60', 60, 40, 100]);
  });

  it('a product with only Maybe left is a Maybe row, unticked', () => {
    const r = row([line(0, 5.2, 'firm', 60, 312), line(30, 5.2, 'maybe', 10, 52)]);
    expect([r.level, r.checked, r.qty, r.firmLeft, r.maybeLeft, r.remaining, r.booked, r.drawn]).toEqual(['maybe', false, '', 0, 30, 30, 100, 70]);
  });

  // The rows the database returns for Firm 10 @ $10, Maybe 10 @ $12 and a 10 gal job on the Maybe pass: the job's
  // gallons come off its own pass (prove-booking-draw-after-expiry, "a spray job on the Maybe pass").
  it('a job on the Maybe pass uses up the Maybe line: the Firm 10 stay ticked and bill at the Firm price (Sol r2 MED 7)', () => {
    const r = row([line(10, 10, 'firm'), line(0, 12, 'maybe')], {}, 20);
    expect([r.level, r.checked, r.qty, r.firmLeft, r.maybeLeft, r.drawn]).toEqual(['firm', true, '10', 10, 0, 10]);
    expect(rowAmounts(r).cents).toBe(10000);
  });

  it('the booked price for extra quantity is the last line in draw order with units left, never a line billed in full', () => {
    expect(row([line(0, 10, 'firm', 10, 100), line(10, 12, 'maybe')]).bookedPrice).toBe(12);
    expect(row([line(10, 10, 'firm'), line(0, 12, 'maybe')]).bookedPrice).toBe(10);
    expect(row([line(10, 10, 'firm'), line(5, 12, 'maybe'), line(0, 14, null, 3, 42)]).bookedPrice).toBe(12);
    expect(row([line(0, 10, 'firm', 10, 100)]).bookedPrice).toBeNull();
  });

  it('a Just quoting product is its own group, unticked', () => {
    const r = row([line(12, 38, null)]);
    expect([r.level, r.checked, r.qty]).toEqual([null, false, '']);
  });

  it('a product with Firm and Just quoting left shows the Just quoting part (Luna r1 LOW 8)', () => {
    const r = row([line(10, 5.2, 'firm'), line(10, 5.2, null)]);
    expect([r.level, r.firmLeft, r.quotingLeft]).toEqual(['firm', 10, 10]);
  });

  it('a fully drawn product keeps its highest level and nothing left', () => {
    const r = row([line(0, 46.5, 'firm', 20, 930)]);
    expect([r.level, r.checked, r.remaining]).toEqual(['firm', false, 0]);
  });

  it('with no catalog price today, extra quantity is at the booked price (Sol r2 MED 14)', () => {
    expect(row([line(10, 5.2, 'firm')]).extraPrice).toBe('today');
    expect(buildDrawRow({ product_id: 'p1', product_name: 'Atrazine 4L', unit: 'gal', lines: [line(10, 5.2, 'firm')], booked: 10, todayPrice: null }).extraPrice).toBe('booked');
  });
});

describe('rowAmounts', () => {
  it('extra at the booked price bills at the line the order finishes on: 10 + 490 extra after the Firm 10 were ordered is $12 a gal, not $10', () => {
    const r = row([line(0, 10, 'firm', 10, 100), line(10, 12, 'maybe')], { checked: true, qty: '500', extraPrice: 'booked' });
    expect(rowAmounts(r)).toEqual({ units: 10, cents: 12000, overUnits: 490, overCents: 588000, parts: [{ units: 10, price: 12 }] });
  });

  it('prices to the cent, as each key is typed', () => {
    const base = row([line(100, 11.85, 'firm')]);
    expect(rowAmounts({ ...base, qty: '0' }).cents).toBe(0);
    expect(rowAmounts({ ...base, qty: '0.' }).cents).toBe(0);
    expect(rowAmounts({ ...base, qty: '0.0' }).cents).toBe(0);
    expect(rowAmounts({ ...base, qty: '0.09' }).cents).toBe(107); // 1.0665 rounds half up
    expect(rowAmounts({ ...base, qty: '1.99' }).cents).toBe(2358); // 23.5815
    expect(rowAmounts({ ...base, qty: '1.999' }).cents).toBe(0); // more than 2 decimals is not a quantity
  });

  it('an unticked line adds nothing, whatever is typed', () => {
    expect(rowAmounts({ ...row([line(100, 5.2, 'firm')]), checked: false, qty: '60' }).cents).toBe(0);
  });

  it('spreads the quantity over the lines in the database\'s draw order, each up to what it has left', () => {
    // Firm first, though the Maybe line is higher on the page: 5 left at $6, then 5 of the Maybe line at $5.
    const r = row([line(5, 6, 'firm', 5, 30), line(10, 5, 'maybe')], { checked: true, qty: '10' });
    expect(rowAmounts(r).cents).toBe(5500);
  });

  it('after a void the freed line is billed again, as the database will (Sol r2 HIGH 4)', () => {
    // 20 at $10 then 20 at $25; the first 20 were ordered and voided, 5 of the second line are still billed.
    const r = row([line(20, 10, 'firm'), line(15, 25, 'firm', 5, 125)], { qty: '20' });
    expect(rowAmounts(r).cents).toBe(20000);
  });

  it('rounds the line\'s running total, not each draw (Sol r2 LOW 16)', () => {
    // Quarter gallons at $11.87: 2.97, 2.97, then 8.9025 -> 8.90 less the 5.94 already billed = 2.96.
    const base = row([line(0.5, 11.87, 'firm', 0.5, 5.94)], { qty: '0.25' });
    expect(rowAmounts(base).cents).toBe(296);
    expect(rowAmounts(row([line(1, 11.87, 'firm')], { qty: '0.25' })).cents).toBe(297);
  });

  it('never bills a line below zero when more was billed than its running total', () => {
    expect(rowAmounts(row([line(1, 10, 'firm', 1, 25)], { qty: '1' })).cents).toBe(0);
  });

  it('after the quote expired: a line still to order whose price is unlike today\'s stated price is flagged (Sol r1)', () => {
    expect(priceMoved(row([line(60, 5.2, 'firm')]))).toBe(true);
    expect(priceMoved(row([line(60, 5.2, 'firm')], { todayPrice: 5.2 }))).toBe(false);
    expect(priceMoved(row([line(60, 5.2, 'firm')], { todayPrice: null }))).toBe(false);
    expect(priceMoved(row([line(0, 5.2, 'firm', 60, 312)]))).toBe(false);
    expect(rowAmounts(row([line(60, 5.2, 'firm')])).cents).toBe(31200);
  });

  it('a line billed in full at an old price does not stop the product\'s other lines (Sol r2 MED 5)', () => {
    expect(priceMoved(row([line(0, 5.2, 'firm', 60, 312), line(40, 5.45, 'firm')]))).toBe(false);
    expect(priceMoved(row([line(0, 5.45, 'firm', 60, 327), line(40, 5.2, 'firm')]))).toBe(true);
  });

  it('after expiry only the lines the quantity takes are asked, and a line that keeps its price is not (Mason, 2026-12-25)', () => {
    const lines = [{ ...line(60, 5.2, 'firm'), keepsPrice: true }, line(40, 5.2, 'maybe')];
    expect(priceMoved(row(lines))).toBe(false);
    expect(priceMoved(row(lines, { qty: '60.01' }))).toBe(true);
    expect(priceMoved(row(lines, { qty: '100' }, 100))).toBe(true);
    expect(priceMoved(row(lines, { checked: false, qty: '' }))).toBe(false);
    // Unticked with a typed quantity: ticking brings that quantity back.
    expect(priceMoved(row(lines, { checked: false, qty: '70' }))).toBe(true);
    expect(priceMoved(row([line(40, 5.2, 'maybe')]))).toBe(true);
  });

  it('after expiry extra over the booking takes the booked price only while that is today\'s', () => {
    const r = row([{ ...line(60, 5.2, 'firm'), keepsPrice: true }]);
    expect([bookedExtraAllowed(r, false), bookedExtraAllowed(r, true)]).toEqual([true, false]);
    expect(bookedExtraAllowed({ ...r, todayPrice: 5.2 }, true)).toBe(true);
    expect(bookedExtraAllowed({ ...r, todayPrice: null }, true)).toBe(true);
  });

  it('a ticked row fills to its own level, not another level\'s balance (Sol r1 MED 7)', () => {
    expect(levelLeft(row([line(60, 5.2, 'firm'), line(40, 5.2, 'maybe')]))).toBe(60);
    expect(levelLeft(row([line(0, 5.2, 'firm', 60, 312), line(40, 5.2, 'maybe')]))).toBe(40);
    expect(levelLeft(row([line(12, 38, null)]))).toBe(12);
  });

  it('over what is left: the extra at the price the rep picked, on a separate order', () => {
    const base = row([line(50, 11.85, 'firm', 50, 592.5)], { qty: '70', todayPrice: 12.4 });
    expect(rowAmounts(base)).toMatchObject({ units: 50, cents: 59250, overUnits: 20, overCents: 24800 });
    expect(rowAmounts({ ...base, extraPrice: 'booked' }).overCents).toBe(23700);
  });
});

// The rows the database returns after: 1 gal booked at $100, 0.50 drawn, 0.125 delivered, the undelivered rest
// cancelled (prove-booking-draw-after-expiry, "MED 3"): 0.875 left, 0.125 billed for $12.50.
describe('a line left with a finer quantity than a draw can take (Sol r3 MED 3)', () => {
  const fine = () => row([line(0.875, 100, 'firm', 0.125, 12.5)], {}, 1);

  it('shows what is left as the database holds it and fills the largest quantity a draw accepts', () => {
    const r = fine();
    expect([r.remaining, r.firmLeft, r.drawn, r.checked, r.qty]).toEqual([0.875, 0.875, 0.125, true, '0.87']);
    expect(levelLeft(r)).toBe(0.87);
  });

  it('previews what the draw bills: 0.10 gal is $10.00 (ROUND(100 x 0.225, 2) - 12.50), not $10.50', () => {
    expect(rowAmounts({ ...fine(), qty: '0.10' })).toMatchObject({ units: 0.1, cents: 1000, overUnits: 0 });
    expect(rowAmounts(fine())).toMatchObject({ units: 0.87, cents: 8700, overUnits: 0 }); // the prefilled 0.87: 99.50 - 12.50
  });

  it('0.88 is over the 0.875 left: 0.875 on this order and 0.005 on the separate one, as the database splits it', () => {
    expect(rowAmounts({ ...fine(), qty: '0.88', todayPrice: 100 })).toMatchObject({ units: 0.875, cents: 8750, overUnits: 0.005, overCents: 50 });
  });

  it('reads the figures exactly whether they arrive as numbers or as decimal text', () => {
    const asText = row([line('0.875', 100, 'firm', '0.125', '12.50')], { qty: '0.10' }, 1);
    expect(rowAmounts(asText)).toMatchObject({ units: 0.1, cents: 1000 });
    // Thirds of a cent of quantity add up exactly: 0.1 + 0.2 left is 0.3, never 0.30000000000000004.
    expect(row([line(0.1, 5, 'firm'), line(0.2, 5, 'firm')]).remaining).toBe(0.3);
  });
});

describe('the quantity by the price each part is billed at (Sol r3 LOW 16)', () => {
  it('10 Firm at $10 and 10 Maybe at $12: 20 is 10 x $10.00 and 10 x $12.00, $220.00', () => {
    const r = row([line(10, 10, 'firm'), line(10, 12, 'maybe')], { qty: '20' });
    expect(rowAmounts(r)).toMatchObject({ cents: 22000, parts: [{ units: 10, price: 10 }, { units: 10, price: 12 }] });
    expect(rowAmounts({ ...r, qty: '10' }).parts).toEqual([{ units: 10, price: 10 }]);
  });

  it('lines at one price are one part', () => {
    expect(rowAmounts(row([line(60, 5.2, 'firm'), line(40, 5.2, 'maybe')], { qty: '100' })).parts).toEqual([{ units: 100, price: 5.2 }]);
  });
});

describe('pickerTotals', () => {
  it('sums ticked products, names the Maybe ones and keeps the separate order apart', () => {
    const firm = row([line(60, 5.2, 'firm')]);
    const maybe = row([line(60, 21.75, 'maybe')], { checked: true, qty: '60' });
    const over = row([line(50, 11.85, 'firm', 50, 592.5)], { qty: '70', todayPrice: 12.4 });
    const t = pickerTotals([firm, maybe, over]);
    expect(t).toEqual({ products: 3, cents: 31200 + 130500 + 59250, separateCents: 24800, maybeProducts: 1, separateProducts: 1 });
  });

  it('a row ordering past its Firm amount counts its Maybe part too (Luna r2 LOW 6)', () => {
    const mixed = row([line(60, 5.2, 'firm'), line(40, 5.2, 'maybe')], { qty: '100' });
    expect(pickerTotals([mixed])).toMatchObject({ products: 1, maybeProducts: 1 });
    expect(pickerTotals([{ ...mixed, qty: '60' }])).toMatchObject({ products: 1, maybeProducts: 0 });
  });
});

describe('firmDoneMaybeLeft (F9: what the booking still holds after this order)', () => {
  const firm = row([line(60, 5.2, 'firm')]);
  const maybe = row([line(40, 21.75, 'maybe')], { product_id: 'p2' });

  it('every Firm unit ordered and Maybe still on the booking', () => {
    expect(firmDoneMaybeLeft([firm, maybe])).toBe(true);
    expect(firmDoneMaybeLeft([row([line(60, 5.2, 'firm'), line(40, 5.2, 'maybe')])])).toBe(true);
  });

  it('not while Firm is left, when nothing Maybe is left, or on a booking with no Firm line', () => {
    expect(firmDoneMaybeLeft([{ ...firm, qty: '59.99' }, maybe])).toBe(false);
    expect(firmDoneMaybeLeft([firm, { ...maybe, checked: true, qty: '40' }])).toBe(false);
    expect(firmDoneMaybeLeft([firm, row([line(12, 38, null)], { product_id: 'p3' })])).toBe(false);
    expect(firmDoneMaybeLeft([maybe])).toBe(false);
  });
});
