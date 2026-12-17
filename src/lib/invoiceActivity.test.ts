/**
 * M10 Invoice Activity Log: the rows end at the invoice's Total due to the cent, whatever the ledger reads return.
 */
import { describe, expect, it, vi } from 'vitest';
import { chicagoToday } from '../../supabase/functions/_shared/pdf/earlyPay.ts';
import {
  invoiceActivityLog, loadInvoiceActivity, type ActivityInvoice,
} from '../../supabase/functions/_shared/pdf/invoiceActivity.ts';
import { paidInFullOn, readablePayerPages } from '../../supabase/functions/_shared/pdf/invoicePdf.ts';

const base: ActivityInvoice = {
  invoice_number: 'CS-2026-0012-1', invoice_date: '2026-11-03', invoice_type: 'chemical_sale',
  total_amount_cents: 280794, paid_amount_cents: 150000, prepay_applied_cents: 0, write_off_cents: 0,
  credit_applied_cents: 10596, balance_cents: 120198,
};

const last = <T,>(rows: T[]) => rows[rows.length - 1];

describe('invoiceActivityLog', () => {
  it('lists the sale, each payment and credit by date, ending at the total due (design M10 page 1)', () => {
    const rows = invoiceActivityLog({
      ...base,
      activity: [
        { kind: 'CREDIT', date: '2026-11-25', cents: 10596, description: 'Credit memo CM-2026-0003 applied' },
        { kind: 'PAY', date: '2026-11-20', cents: 150000, description: 'Payment, check #1043' },
      ],
    });
    expect(rows.map((r) => [r.date, r.transaction, r.amountCents, r.balanceCents])).toEqual([
      ['2026-11-03', 'CS-2026-0012-1', 280794, 280794],
      ['2026-11-20', 'PAY', -150000, 130794],
      ['2026-11-25', 'CREDIT', -10596, 120198],
    ]);
    expect(last(rows).balanceCents).toBe(base.balance_cents);
  });

  it('prints a stored total as one undated row when the ledger rows do not add up to it, so the log still ends at the balance', () => {
    // A second payment the reader could not see (row cap, RLS, landed after the page loaded).
    const rows = invoiceActivityLog({ ...base, activity: [{ kind: 'PAY', date: '2026-11-20', cents: 100000, description: 'Payment, check #1043' }] });
    expect(rows.find((r) => r.transaction === 'PAY')).toMatchObject({ date: null, description: 'Payments', amountCents: -150000 });
    expect(last(rows).balanceCents).toBe(120198);
  });

  it('with no ledger rows at all prints the stored totals and still reconciles', () => {
    const inv = { ...base, prepay_applied_cents: 2500, write_off_cents: 1, balance_cents: 120198 - 2501 };
    const rows = invoiceActivityLog(inv);
    expect(rows.map((r) => r.transaction)).toEqual(['CS-2026-0012-1', 'PAY', 'PREPAY', 'CREDIT', 'WRITE-OFF']);
    expect(last(rows).balanceCents).toBe(inv.balance_cents);
    expect(rows.reduce((s, r) => s + r.amountCents, 0)).toBe(inv.balance_cents);
  });

  it('orders same-day rows the same whatever order the ledger read returns them in (Sol r2)', () => {
    const a = { kind: 'PAY' as const, date: '2026-11-20', cents: 100000, description: 'Payment, check #1043' };
    const b = { kind: 'PAY' as const, date: '2026-11-20', cents: 50000, description: 'Payment, check #1044' };
    const inv = { ...base, credit_applied_cents: 0, balance_cents: 130794 };
    expect(invoiceActivityLog({ ...inv, activity: [a, b] })).toEqual(invoiceActivityLog({ ...inv, activity: [b, a] }));
  });

  it('a sale with nothing paid is one row at the invoice total', () => {
    const rows = invoiceActivityLog({ ...base, paid_amount_cents: 0, credit_applied_cents: 0, balance_cents: 280794 });
    expect(rows).toEqual([{ date: '2026-11-03', transaction: 'CS-2026-0012-1', description: 'Chemical sale', amountCents: 280794, balanceCents: 280794 }]);
  });

  it('prints nothing rather than a log that ends somewhere other than the stored balance', () => {
    expect(invoiceActivityLog({ ...base, balance_cents: 120199 })).toEqual([]);
  });

  // Taha (M10, 10 Dec): "use M5 kind". Only M5's early-pay row (get_invoice_early_pay, every role) is a discount.
  const paidEarly: ActivityInvoice = {
    ...base, invoice_number: 'CS-2026-0012-2', total_amount_cents: 187196, paid_amount_cents: 183452, credit_applied_cents: 0,
    write_off_cents: 3744, balance_cents: 0, early_pay_row: { cents: 3744 }, early_pay_on: '2026-11-10',
    activity: [{ kind: 'PAY', date: '2026-11-10', cents: 183452, description: 'Payment, check #2210' }],
  };

  it('prints M5\'s discount taken as a dated DISCOUNT row, out of the write-off total', () => {
    expect(invoiceActivityLog(paidEarly).slice(1).map((r) => [r.date, r.transaction, r.description, r.balanceCents])).toEqual([
      ['2026-11-10', 'PAY', 'Payment, check #2210', 3744],
      ['2026-11-10', 'DISCOUNT', 'Early-pay discount', 0],
    ]);
  });

  it('with no ledger rows at all the DISCOUNT row still prints, from the M5 read', () => {
    const rows = invoiceActivityLog({ ...paidEarly, activity: undefined });
    expect(rows.slice(1).map((r) => [r.transaction, r.description]).sort()).toEqual([
      ['DISCOUNT', 'Early-pay discount'], ['PAY', 'Payments'],
    ]);
    expect(last(rows).balanceCents).toBe(0);
  });

  it('a dispute write-off equal to the offer stays a Write-off (no M5 row)', () => {
    const inv: ActivityInvoice = {
      ...paidEarly, early_pay_row: null, early_pay_on: null,
      activity: [
        { kind: 'PAY', date: '2026-11-10', cents: 183452, description: 'Payment, check #2210' },
        { kind: 'WRITE-OFF', date: '2026-11-30', cents: 3744, description: 'Write-off' },
      ],
    };
    expect(last(invoiceActivityLog(inv))).toMatchObject({ transaction: 'WRITE-OFF', description: 'Write-off', amountCents: -3744 });
  });

  it('an ordinary write-off beside a discount taken keeps its own row', () => {
    const inv: ActivityInvoice = {
      ...paidEarly, paid_amount_cents: 183252, write_off_cents: 3944,
      activity: [
        { kind: 'PAY', date: '2026-11-10', cents: 183252, description: 'Payment, check #2210' },
        { kind: 'WRITE-OFF', date: '2026-11-12', cents: 200, description: 'Write-off' },
      ],
    };
    expect(invoiceActivityLog(inv).slice(1).map((r) => [r.transaction, r.amountCents, r.balanceCents])).toEqual([
      ['PAY', -183252, 3944], ['DISCOUNT', -3744, 200], ['WRITE-OFF', -200, 0],
    ]);
  });

  it('a credit memo climbs from its negative total to the credit remaining', () => {
    const rows = invoiceActivityLog({
      invoice_number: 'CM-2026-0003', invoice_date: '2026-11-25', invoice_type: 'credit_memo', total_amount_cents: -10596,
      paid_amount_cents: 0, prepay_applied_cents: 0, credit_applied_cents: 10596, balance_cents: 0,
      activity: [{ kind: 'CREDIT', date: '2026-11-25', cents: 10596, description: 'Applied to invoice CS-2026-0012-1' }],
    });
    expect(rows.map((r) => [r.transaction, r.amountCents, r.balanceCents])).toEqual([['CM-2026-0003', -10596, -10596], ['APPLIED', 10596, 0]]);
  });
});

/** A query-builder stub: every chain call returns itself; awaiting it yields the table's reply. eq filters rows that carry the column. */
function fakeDb(replies: Record<string, { data: unknown; error: unknown }>) {
  return {
    from(table: string) {
      let reply = replies[table] ?? { data: [], error: null };
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'is', 'order']) q[m] = () => q;
      q.eq = (col: string, value: unknown) => {
        if (Array.isArray(reply.data)) reply = { ...reply, data: reply.data.filter((r) => !(col in r) || r[col] === value) };
        return q;
      };
      q.then = (ok: (r: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(reply).then(ok, bad);
      return q;
    },
  } as never;
}

describe('returned checks (M9)', () => {
  const alloc = (id: string, cents: number, check: string, date: string, invoice_id = 'inv-1') => ({
    invoice_id, allocation_set_id: id, amount_cents: cents,
    allocation_sets: { is_active: true, entity_type: 'payment', payment_method: 'check', check_number: check, reference_number: null, payment_date: date },
  });
  /** A money_reversal_lines row. The bank returned every check here on 11/12, before the day it was entered. */
  const back = (id: string, cents: number, check: string, entry_date: string, extra = {}) => ({
    invoice_id: 'inv-1', reversal_id: `r-${id}`, line_kind: 'invoice_payment', prepay_application_id: null, amount_cents: cents,
    money_reversals: { kind: 'returned_check', allocation_set_id: id, entry_date, occurred_on: '2026-11-12', reference: check }, ...extra,
  });
  const read = (tables: Record<string, unknown[]>) => loadInvoiceActivity(
    fakeDb(Object.fromEntries(Object.entries(tables).map(([t, data]) => [t, { data, error: null }]))), 'inv-1', 'chemical_sale');
  const sale = { ...base, total_amount_cents: 50001, paid_amount_cents: 0, credit_applied_cents: 0, balance_cents: 50001 };
  const log = async (inv: Partial<ActivityInvoice>, tables: Record<string, unknown[]>) =>
    invoiceActivityLog({ ...sale, ...inv, activity: await read(tables) }).slice(1).map((r) => [r.date, r.transaction, r.description, r.amountCents, r.balanceCents]);

  it('a full return keeps the payment and adds a Returned check row on the day it was entered, ending at the balance', async () => {
    expect(await log({}, {
      invoice_line_allocations: [alloc('s1', 50001, '1043', '2026-11-10')],
      money_reversal_lines: [back('s1', 50001, '1043', '2026-11-14')],
    })).toEqual([
      ['2026-11-10', 'PAY', 'Payment, check #1043', -50001, 0],
      ['2026-11-14', 'RETURNED', 'Returned check #1043', 50001, 50001],
    ]);
  });

  it('a check split over two invoices takes back only this invoice\'s part', async () => {
    expect(await log({ paid_amount_cents: 10000, balance_cents: 40001 }, {
      invoice_line_allocations: [alloc('s0', 10000, '1001', '2026-11-05'), alloc('s1', 20000, '1043', '2026-11-10'), alloc('s1', 1, '1043', '2026-11-10'), alloc('s1', 77777, '1043', '2026-11-10', 'inv-2')],
      money_reversal_lines: [back('s1', 20001, '1043', '2026-11-14'), back('s1', 77777, '1043', '2026-11-14', { invoice_id: 'inv-2' })],
    })).toEqual([
      ['2026-11-05', 'PAY', 'Payment, check #1001', -10000, 40001],
      ['2026-11-10', 'PAY', 'Payment, check #1043', -20001, 20000],
      ['2026-11-14', 'RETURNED', 'Returned check #1043', 20001, 40001],
    ]);
  });

  it('a replacement payment follows the return, on the same day too, and dates "Paid in full"', async () => {
    for (const day of ['2026-11-14', '2026-11-20']) {
      const tables = {
        invoice_line_allocations: [alloc('s1', 50001, '1043', '2026-11-10'), alloc('s2', 50001, '1050', day)],
        money_reversal_lines: [back('s1', 50001, '1043', '2026-11-14')],
      };
      const paid = { paid_amount_cents: 50001, balance_cents: 0 };
      expect(await log(paid, tables)).toEqual([
        ['2026-11-10', 'PAY', 'Payment, check #1043', -50001, 0],
        ['2026-11-14', 'RETURNED', 'Returned check #1043', 50001, 50001],
        [day, 'PAY', 'Payment, check #1050', -50001, 0],
      ]);
      expect(paidInFullOn({ ...sale, ...paid, status: 'paid', activity: await read(tables) } as never)).toBe(day);
    }
  });

  it('paid, returned and replaced all in one day: its own payment still comes before the return', async () => {
    expect((await log({ paid_amount_cents: 50001, balance_cents: 0 }, {
      invoice_line_allocations: [alloc('s2', 50001, '1000', '2026-11-14'), alloc('s1', 50001, '1043', '2026-11-14')],
      money_reversal_lines: [back('s1', 50001, '1043', '2026-11-14')],
    })).map((r) => [r[2], r[4]])).toEqual([['Payment, check #1043', 0], ['Returned check #1043', 50001], ['Payment, check #1000', 0]]);
  });

  it('a returned check then a credit is not "Paid in full": no money was kept', async () => {
    const activity = await read({
      invoice_line_allocations: [alloc('s1', 50001, '1043', '2026-11-10')],
      money_reversal_lines: [back('s1', 50001, '1043', '2026-11-14')],
      credit_memo_applications: [{ amount_cents: 50001, applied_at: '2026-11-20', other: { invoice_number: 'CM-2026-0003' } }],
    });
    const inv = { ...sale, credit_applied_cents: 50001, balance_cents: 0, status: 'paid', activity };
    expect(invoiceActivityLog(inv).map((r) => r.transaction)).toEqual(['CS-2026-0012-1', 'PAY', 'RETURNED', 'CREDIT']);
    expect(paidInFullOn(inv as never)).toBeNull();
  });

  it('a returned check that funded prepay takes back the prepay applied here, as one row', async () => {
    const app = (id: string) => ({ reversal_id: 'r-s1', line_kind: 'prepay_application', prepay_application_id: id });
    expect(await log({ prepay_applied_cents: 700, balance_cents: 49301 }, {
      prepay_applications: [
        { id: 'a1', applied_amount_cents: 300, applied_at: '2026-11-11T15:00:00Z' }, { id: 'a2', applied_amount_cents: 200, applied_at: '2026-11-14T15:00:00Z' },
        { id: 'a3', applied_amount_cents: 700, applied_at: '2026-11-14T15:00:00Z' },
      ],
      money_reversal_lines: [back('s1', 300, '1043', '2026-11-14', app('a1')), back('s1', 200, '1043', '2026-11-14', app('a2'))],
    })).toEqual([
      ['2026-11-11', 'PREPAY', 'Prepay applied', -300, 49701],
      ['2026-11-14', 'PREPAY', 'Prepay applied', -200, 49501],
      ['2026-11-14', 'RETURNED', 'Returned check #1043', 500, 50001],
      ['2026-11-14', 'PREPAY', 'Prepay applied', -700, 49301],
    ]);
  });

  it('a sales rep (the returned-check read gives no rows) sees the stored total only, never the return', async () => {
    const allocs = [alloc('s1', 50001, '1043', '2026-11-10'), alloc('s2', 20000, '1050', '2026-11-20')];
    expect(await log({ paid_amount_cents: 20000, balance_cents: 30001 }, { invoice_line_allocations: allocs }))
      .toEqual([[null, 'PAY', 'Payments', -20000, 30001]]);
    expect(await log({}, { invoice_line_allocations: allocs.slice(0, 1) })).toEqual([]);
  });

  it('never prints a returned check as the receipt for other money (an older payment with no ledger row, or totals read before the return)', async () => {
    expect(await log({ paid_amount_cents: 50001, balance_cents: 0 }, {
      invoice_line_allocations: [alloc('s1', 50001, '1043', '2026-11-10')],
      money_reversal_lines: [back('s1', 50001, '1043', '2026-11-14')],
    })).toEqual([[null, 'PAY', 'Payments', -50001, 0]]);
  });
});

describe('loadInvoiceActivity', () => {
  it('makes one PAY row per payment, skips inactive and non-payment sets, and reads the credit memo number', async () => {
    const set = (id: string, extra = {}) => ({ is_active: true, entity_type: 'payment', payment_method: 'check', check_number: '1043', reference_number: null, payment_date: '2026-11-20', ...extra, id });
    const entries = await loadInvoiceActivity(fakeDb({
      invoice_line_allocations: { error: null, data: [
        { allocation_set_id: 's1', amount_cents: 100000, allocation_sets: set('s1') },
        { allocation_set_id: 's1', amount_cents: 50000, allocation_sets: set('s1') },
        { allocation_set_id: 's2', amount_cents: 999, allocation_sets: set('s2', { is_active: false }) },
        { allocation_set_id: 's3', amount_cents: 777, allocation_sets: set('s3', { entity_type: 'prepay' }) },
      ] },
      credit_memo_applications: { error: null, data: [{ amount_cents: 10596, applied_at: '2026-11-26T03:00:00Z', other: { invoice_number: 'CM-2026-0003' } }] },
    }), 'inv-1', 'chemical_sale');
    expect(entries).toEqual([
      { kind: 'PAY', date: '2026-11-20', cents: 150000, description: 'Payment, check #1043' },
      // 03:00 UTC on the 26th is still the 25th in Illinois.
      { kind: 'CREDIT', date: '2026-11-25', cents: 10596, description: 'Credit memo CM-2026-0003 applied' },
    ]);
  });

  // Sol r3: send-email fingerprints the PDF data, so the same ledger must give the same entries in any read order.
  it('returns the same entries whatever order the database returns rows in', async () => {
    const p1 = { applied_amount_cents: 500, applied_at: '2026-11-20T15:00:00Z' };
    const p2 = { applied_amount_cents: 300, applied_at: '2026-11-20T16:00:00Z' };
    const read = (rows: unknown[]) => loadInvoiceActivity(fakeDb({ prepay_applications: { data: rows, error: null } }), 'inv-1', 'chemical_sale');
    expect(await read([p1, p2])).toEqual(await read([p2, p1]));
  });

  it('reads write-offs by M5 kind: the early-pay row is left to get_invoice_early_pay, a dispute write-off stays', async () => {
    const entries = await loadInvoiceActivity(fakeDb({ write_offs: { error: null, data: [
      { amount_cents: 3744, created_at: '2026-11-10T15:00:00Z', kind: 'early_pay_discount' },
      { amount_cents: 3744, created_at: '2026-11-30T15:00:00Z', kind: 'write_off' },
    ] } }), 'inv-1', 'chemical_sale');
    expect(entries).toEqual([{ kind: 'WRITE-OFF', date: '2026-11-30', cents: 3744, description: 'Write-off' }]);
  });

  it('leaves out a kind whose read fails (a rep cannot read write_offs) instead of refusing the PDF', async () => {
    const entries = await loadInvoiceActivity(fakeDb({ write_offs: { data: null, error: { message: 'permission denied' } } }), 'inv-1', 'chemical_sale');
    expect(entries).toEqual([]);
  });
});

describe('loadInvoiceActivity business day (Sol MED)', () => {
  it('builds the ISO day from date parts, not from a locale string a runtime may print differently', async () => {
    const spy = vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('11/25/2026');
    try {
      const rows = await loadInvoiceActivity(fakeDb({
        prepay_applications: { data: [{ applied_amount_cents: 500, applied_at: '2026-11-26T03:00:00Z' }], error: null },
      }), 'inv-1', 'chemical_sale');
      expect(rows).toEqual([expect.objectContaining({ kind: 'PREPAY', date: '2026-11-25' })]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('chicagoToday (Sol r4 MED)', () => {
  it('builds the ISO day from date parts, not from a locale string', () => {
    const spy = vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('12/10/2026');
    try {
      expect(chicagoToday(new Date('2026-12-11T03:00:00Z'))).toBe('2026-12-10');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('readablePayerPages (M10 pick 3)', () => {
  const payers = ['a', 'b', 'c'].map((id, i) => ({ invoice_id: id, invoice_number: `CS-1-${i + 1}`, customer_name: id, split_percentage: 33.33, acres: null, amount_cents: 100 }));
  const db = (reply: { data: unknown; error: unknown }) => ({
    from() {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'in', 'not', 'is']) q[m] = () => q;
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve(reply).then(ok);
      return q;
    },
  }) as never;

  it('keeps only the payers whose invoice the reader can open (a rep sees fewer rows under RLS)', async () => {
    expect((await readablePayerPages(db({ data: [{ id: 'a' }, { id: 'c' }], error: null }), payers)).map((p) => p.invoice_id)).toEqual(['a', 'c']);
  });

  it('a failed read gives no pages, so Print falls back to this invoice alone', async () => {
    expect(await readablePayerPages(db({ data: null, error: { message: 'boom' } }), payers)).toEqual([]);
  });
});
