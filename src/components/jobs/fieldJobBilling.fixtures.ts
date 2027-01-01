// Invented answers of the two billing reads, for the screen tests.
import type { FieldJobInvoicesView } from '../../types';
import type { BillPreview, BillPrice, JobBillLine } from './fieldJobBillingModel';

export const billLine = (over: Partial<JobBillLine> = {}): JobBillLine => ({
  kind: 'product', product_id: 'P1', name: 'Weedout', customer_supplied: false, unit: 'gal', quantity: 10, billed_as: 'planned', unit_price_cents: 4000,
  amount_cents: 40000, price_source: 'job', below_cost: false, shared_by: 'acres', ...over,
});

export const billPrice = (over: Partial<BillPrice> = {}): BillPrice => ({
  product_id: 'P1', product_name: 'Weedout', status: 'ok', price_cents: 4000, source: 'job', source_quote_number: null, pick_why: [], price_day: '2026-12-01',
  unit: 'gal', pick: null, pick_lapsed: false,
  options: [{ source: 'job', quote_id: null, quote_number: null, quote_was_sent: null, listed_cents: 4000, listed_unit: 'gal', price_cents: 4000 },
    { source: 'quote', quote_id: 'Q1', quote_number: 'Q-1', quote_was_sent: true, listed_cents: 4137, listed_unit: 'gal', price_cents: 4137 }], ...over,
});

/** Two payers, $400.00: ready to invoice. */
export const billPreview = (over: Partial<BillPreview> = {}): BillPreview => ({
  job_id: 'J1', status: 'completed', state: 's1', complete: true, ready: true, total_cents: 40000, first_spray_day: '2026-12-01',
  invoices_under_name: 'Olive Office', reasons: [], lines: [billLine()], prices: [billPrice()], service: null, splits: [], costs: [],
  payers: [
    { customer_id: 'C1', name: 'Hill Farm', is_job_customer: true, sales_rep_name: 'Rita Rep', total_cents: 30000, gets_invoice: true,
      fields: [{ field_id: 'F1', field_name: 'North', acres: 30 }], lines: [billLine({ quantity: 7.5, amount_cents: 30000 })] },
    { customer_id: 'C2', name: 'Lake Farm', is_job_customer: false, sales_rep_name: null, total_cents: 10000, gets_invoice: true,
      fields: [{ field_id: 'F2', field_name: 'South', acres: 10 }], lines: [billLine({ quantity: 2.5, amount_cents: 10000 })] },
  ], ...over,
});

export const jobInvoices = (over: Partial<FieldJobInvoicesView> = {}): FieldJobInvoicesView => ({
  job_id: 'J1', status: 'completed', start_date: '2026-11-01', blocked_by: null, set: null, earlier_sets: [], ...over,
});

type BilledSet = Extract<FieldJobInvoicesView['set'], { hidden: false }>;
const invoice = (over: Partial<BilledSet['invoices'][number]> = {}): BilledSet['invoices'][number] => ({
  invoice_id: 'I1', invoice_number: 'INV-1', customer_id: 'C1', name: 'Hill Farm', total_cents: 30000, under_name: 'Olive Office', billed_cents: 30000,
  live: true, status: 'unposted', edited: false, ...over,
});
export const billedSet = (over: Partial<BilledSet> = {}): BilledSet => ({
  hidden: false, invoice_group_id: 'G1', group_state: 'g1', billed_at: '2026-12-02T15:00:00Z', billed_by_name: 'Olive Office', billed_total_cents: 40000, can_post: true,
  post_blocked_by: null, not_billed: [], can_send_back: true, send_back_blocked_by: null,
  invoices: [invoice(), invoice({ invoice_id: 'I2', invoice_number: 'INV-2', customer_id: 'C2', name: 'Lake Farm', total_cents: 10000, billed_cents: 10000 })],
  usage: { changed: false, first_spray_day_billed: '2026-12-01', first_spray_day_now: '2026-12-01', payers: [], needs_pick: [], unknown: [] }, ...over,
});
