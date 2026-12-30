import type { CantTellRow, CountedRow, PriceMismatchRow } from '../lib/priceMismatchReport';
import type { CantTellQuotePrice, PossibleQuotePrice } from '../lib/quotePriceMismatch';

// The digest's seven sample rows (fake names only).
const mismatchRow = (over: Partial<CountedRow>): CountedRow => ({
  line_id: 'l', invoice_id: 'i', invoice_number: 'INV-2210', invoice_date: '2026-12-22', customer_id: 'c', customer_name: 'ZZ Test Farms (fake)', product_id: 'p',
  product_name: 'Clethodim 2EC', quote_id: 'q', quote_number: 'Q-1042', quote_price_cents: 850, charged_price_cents: 725,
  difference_cents: -125, quantity: 50, line_difference_cents: -6250, unit_size: 'gal', sales_rep_id: null, sales_rep_name: null, actor_user_id: 'a', actor_name: 'Casey (test)',
  reason: 'Matched co-op price for this grower', reason_not_asked: false, possible_prices: null, ...over,
});
export const PRICE_MISMATCH_SAMPLE: PriceMismatchRow[] = [
  mismatchRow({ line_id: '9' }),
  mismatchRow({ line_id: '2', invoice_date: '2026-12-22', product_name: 'Atrazine 4L', quantity: 60, quote_price_cents: 520, charged_price_cents: 545, difference_cents: 25, line_difference_cents: 1500, reason: null }),
  mismatchRow({ line_id: '3', invoice_date: '2026-12-21', customer_name: 'YY Sample Acres (fake)', product_name: 'Glyphosate 5.5', invoice_number: 'INV-5027', quantity: 250, quote_number: 'Q-1061', quote_price_cents: 410, charged_price_cents: 395, difference_cents: -15, line_difference_cents: -3750, actor_name: 'Jordan (test)', reason: 'Volume deal, 250 gal' }),
  mismatchRow({ line_id: '4', invoice_date: '2026-12-19', customer_name: 'XX Demo Ag (fake)', product_name: 'Mesotrione 4SC', invoice_number: 'INV-2196', quantity: 20, quote_number: 'Q-1077', quote_price_cents: 4590, charged_price_cents: 4800, difference_cents: 210, line_difference_cents: 4200, actor_name: 'Jordan (test)', reason: 'Quote was before the Dec price rise' }),
  mismatchRow({ line_id: '5', invoice_date: '2026-12-18', customer_name: 'YY Sample Acres (fake)', product_name: 'Dicamba DGA 4', invoice_number: 'INV-2191', quantity: 30, quote_number: 'Q-1061', quote_price_cents: 2175, charged_price_cents: 2050, difference_cents: -125, line_difference_cents: -3750, reason: '  ' }),
  mismatchRow({ line_id: '6', invoice_date: '2026-12-15', customer_name: 'XX Demo Ag (fake)', product_name: 'Tebuconazole 3.6F', invoice_number: 'INV-5009', quantity: 15, quote_number: 'Q-1050', quote_price_cents: 2860, charged_price_cents: 2910, difference_cents: 50, line_difference_cents: 750, actor_name: 'Office (test)', reason: 'Freight added' }),
  mismatchRow({ line_id: '7', invoice_date: '2026-12-09', product_name: 'S-metolachlor 7.6', invoice_number: 'INV-2170', quantity: 100, quote_price_cents: 1185, charged_price_cents: 1150, difference_cents: -35, line_difference_cents: -3500, reason: 'Typo, fixed on the invoice' }),
];

/** A counted line priced by someone who is never asked for a reason (Office, for example). */
export const NOT_ASKED_ROW: PriceMismatchRow = mismatchRow({ line_id: 'n1', invoice_number: 'INV-5040', invoice_date: '2026-12-23', product_name: 'Metribuzin 75',
  actor_name: 'Office (test)', reason: null, reason_not_asked: true });

/** One price the customer could have; `words` as the database writes them. */
export const possible = (over: Partial<PossibleQuotePrice> = {}): PossibleQuotePrice => ({
  quote_id: 'q1', quote_number: 'Q-1042', price_cents: 122500, unit_size: 'gal', same_unit: true, on_date: '2026-12-27', words: 'sent', ...over,
});
/** The board's first example: two prices on one quote, one on another. */
export const CANT_TELL_PRICES: PossibleQuotePrice[] = [
  possible(),
  possible({ price_cents: 125000, on_date: '2026-12-28', words: 'email_failed_then_sent' }),
  possible({ quote_id: 'q2', quote_number: 'Q-1050', price_cents: 123456, on_date: '2026-12-29' }),
];
export const cantTell = (possible_prices: PossibleQuotePrice[] = CANT_TELL_PRICES): CantTellQuotePrice => ({
  quote_id: null, quote_number: null, quote_item_id: null, price_cents: null, unit_size: null, comparable: false,
  not_comparable_reason: 'cant_tell', possible_prices,
});
export const uncountedRow = (over: Partial<CantTellRow> & Pick<CantTellRow, 'possible_prices'>): CantTellRow => ({
  ...mismatchRow({}), quote_id: null, quote_number: null, quote_price_cents: null, difference_cents: null, line_difference_cents: null, ...over,
});
/** Two lines whose quoted price is not known: one with a reason, one never asked. */
export const CANT_TELL_ROWS: PriceMismatchRow[] = [
  uncountedRow({ line_id: 'c1', invoice_number: 'INV-5034', invoice_date: '2026-12-29', product_name: 'Mesotrione 4SC', quantity: 2, charged_price_cents: 123456,
    reason: 'Damaged jugs, 2 cases', possible_prices: CANT_TELL_PRICES }),
  uncountedRow({ line_id: 'c2', invoice_number: 'INV-5024', invoice_date: '2026-12-20', product_name: 'S-metolachlor 7.6', quantity: 100, charged_price_cents: 1150,
    reason: null, possible_prices: [possible({ quote_id: 'q3', quote_number: 'Q-1064', price_cents: 1185, on_date: '2026-12-14', words: 'email_failed' })] }),
];
