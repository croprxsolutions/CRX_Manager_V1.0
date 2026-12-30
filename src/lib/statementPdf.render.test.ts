import { describe, expect, it, vi } from 'vitest';
import type { DetailedStatementActivity, DetailedStatementData, DetailedStatementItem, DetailedStatementTransaction, DetailedStatementShare } from '../types';
import { DEFAULT_COMPANY_INFO } from './companyInfo';
import { generateStatementPdf, perAcreExact } from './statementPdf';

type Box = { line: string; left: number; right: number; y: number };
type Seen = { text: string; x: number; y: number; w: number; size: number; page: number; lines?: string[]; boxes: Box[] };
const textLog = vi.hoisted(() => ({ seen: [] as unknown[] }));
// Same renderer, but every text() call is recorded with its page, left edge and measured width.
vi.mock('jspdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jspdf')>();
  class Recording extends actual.jsPDF {
    constructor(...args: ConstructorParameters<typeof actual.jsPDF>) {
      super(...args);
      const original = this.text.bind(this) as (...a: unknown[]) => unknown;
      this.text = ((text: string | string[], x: number, y: number, ...rest: unknown[]) => {
        const align = (rest[0] as { align?: string } | undefined)?.align;
        // Every line of the call, each with its own left edge, right edge and baseline (multi-line text and arrays).
        const parts = (Array.isArray(text) ? text.map(String) : [String(text)]).flatMap((t) => t.split('\n'));
        const all = parts.length ? parts : [''];
        const lh = this.getFontSize() * this.getLineHeightFactor();
        const boxes = all.map((line, i) => {
          const w = this.getTextWidth(line);
          const left = align === 'right' ? Number(x) - w : align === 'center' ? Number(x) - w / 2 : Number(x);
          return { line, left, right: left + w, y: Number(y) + i * lh };
        });
        const first = Array.isArray(text) ? String(text[0]) : String(text);
        textLog.seen.push({
          text: first, x: boxes[0].left, y: Number(y), w: boxes[0].right - boxes[0].left, size: this.getFontSize(),
          page: this.getCurrentPageInfo().pageNumber, lines: Array.isArray(text) ? text.map(String) : undefined, boxes,
        });
        return original(text, x, y, ...rest);
      }) as typeof this.text;
    }
  }
  return { ...actual, jsPDF: Recording, default: Recording };
});

// Same autoTable, but every drawn body cell is recorded with its page and box, to prove no row is cut by a page edge.
const cellLog = vi.hoisted(() => ({ cells: [] as Array<{ table: number; row: number; page: number; top: number; bottom: number }>, tables: 0 }));
vi.mock('jspdf-autotable', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jspdf-autotable')>();
  const wrapped = (doc: Parameters<typeof actual.default>[0], options: Parameters<typeof actual.default>[1]) => {
    const table = ++cellLog.tables;
    return actual.default(doc, {
      ...options,
      didDrawCell: (d) => {
        if (d.section === 'body') {
          cellLog.cells.push({ table, row: d.row.index, page: d.doc.getCurrentPageInfo().pageNumber, top: d.cell.y, bottom: d.cell.y + d.cell.height });
        }
        return options.didDrawCell?.(d);
      },
    });
  };
  return { ...actual, default: wrapped, autoTable: wrapped };
});

const companyInfo = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('./companyInfoForPdf', () => ({ loadCompanyInfoForPdf: companyInfo.load }));
companyInfo.load.mockResolvedValue(DEFAULT_COMPANY_INFO);

// ── Fake data (the canvas example, renamed) ────────────────────────────────

// The gate refuses aging that does not add up to the open-invoice total (Sol round 4 MED 2).
const aged = (cents: number) => ({ current_cents: cents, days_30_cents: 0, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0 });
const pay = (date: string, check: string, cents: number): DetailedStatementActivity => ({
  kind: 'payment', date, reference: check, description: `Payment received: Check #${check}`, amount_cents: cents, is_summary: false,
});

const GROWERS = ['ZZ Test Farms (fake)', 'ZZ Grain LLC (fake)', 'ZZ Dunn (fake)'];

function invoice(n: string, date: string, days: number, total: number, extra: Partial<DetailedStatementTransaction> = {}): DetailedStatementTransaction {
  const activity = extra.activity ?? [];
  const balance = total + activity.reduce((s, a) => s + a.amount_cents, 0);
  return {
    invoice_number: n, invoice_date: date, due_date: null, invoice_type: 'field_application', status: 'posted', days_aged: days,
    description: '', crop_type: 'Wheat', field_names: ['Smith West'], total_acres: 180, grower_names: [GROWERS[0]],
    total_amount_cents: total, paid_amount_cents: 0, prepay_applied_cents: 0, balance_cents: balance, items: [], shares: [],
    finance_charge_cents: 0, net_due_cents: balance, activity, price_per_acre: null,
    ...extra,
  };
}

const canvasInvoices: DetailedStatementTransaction[] = [
  invoice('CS-2026-0104', '2026-06-03', 195, 369_136, {
    crop_type: 'Soybeans', total_acres: 412.5, field_names: ['Home 160', 'Creek 40', 'Smith East', 'River Bottom'], grower_names: GROWERS,
    activity: [pay('2026-07-15', '2214', -300_000)],
  }),
  invoice('CS-2026-0117', '2026-06-11', 187, 987_693, {
    crop_type: 'Corn', total_acres: 1180, grower_names: GROWERS,
    activity: [pay('2026-08-02', '2290', -500_000), {
      kind: 'credit', date: '2026-09-10', reference: 'CM-2026-0021', description: 'Credit memo CM-2026-0021 applied', amount_cents: -31_218, is_summary: false,
    }],
  }),
  invoice('CS-2026-0133', '2026-07-08', 160, 194_975),
  invoice('CS-2026-0162', '2026-08-19', 118, 73_409),
  invoice('CS-2026-0175', '2026-09-03', 103, 38_816, { activity: [pay('2026-10-01', '2341', -20_000)] }),
  invoice('CS-2026-0188', '2026-09-29', 77, 140_625),
  invoice('CS-2026-0195', '2026-10-09', 67, 87_240, { invoice_type: 'chemical_sale', description: 'Chemical Sale: delivered to Home 160', crop_type: null, grower_names: null }),
  invoice('CS-2026-0201', '2026-10-22', 54, 261_555),
  invoice('CS-2026-0212', '2026-11-12', 33, 168_840),
  invoice('CS-2026-0219', '2026-11-24', 21, 112_930),
  invoice('CS-2026-0224', '2026-12-01', 14, 41_280),
  invoice('CS-2026-0230', '2026-12-08', 7, 52_980, { invoice_type: 'chemical_sale', description: 'Chemical Sale: picked up', crop_type: null, grower_names: null }),
];

const canvasStatement: DetailedStatementData = {
  customer: {
    id: 'customer-render', farm_name: 'ZZ Test Farms (fake)', contact_name: 'Pat Tester', account_number: 'C-2207',
    email: null, phone: null, billing_address: '2210 N 600th Rd', city: 'Newton', state: 'IL', zip: '62448', payment_terms: 'Net 30',
  },
  transactions: canvasInvoices,
  aging: { current_cents: 207_190, days_30_cents: 430_395, days_60_cents: 227_865, days_90_cents: 500_000, over_120_cents: 312_811 },
  outstanding_balance_cents: 1_678_261,
  open_credit_cents: 0,
  net_account_position_cents: 1_678_261,
  prepay_available_cents: 50_000,
  amount_due_cents: 1_628_261,
  held_for_orders: [],
  held_for_orders_cents: 0,
  as_of_date: '2026-12-15',
  mode: 'summary',
};

/** One small one-invoice statement for the edge cases. */
const small: DetailedStatementData = {
  ...canvasStatement,
  transactions: [invoice('INV-RENDER-1', '2026-08-01', 2, 10_000, { invoice_type: 'chemical_sale', description: 'Chemical Sale', grower_names: null })],
  aging: { current_cents: 10_000, days_30_cents: 0, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0 },
  outstanding_balance_cents: 10_000,
  open_credit_cents: 2_500,
  net_account_position_cents: 7_500,
  prepay_available_cents: 0,
  amount_due_cents: 7_500,
};

async function render(data: DetailedStatementData, options?: Parameters<typeof generateStatementPdf>[1]) {
  textLog.seen.length = 0;
  cellLog.cells.length = 0;
  const doc = await generateStatementPdf(data, options);
  const seen = (textLog.seen as Seen[]).filter((e) => (e.lines ?? [e.text]).join(' ').trim() !== '');
  const pageText = (page: number) => seen.filter((e) => e.page === page).map((e) => (e.lines ?? [e.text]).join(' ')).join(' ');
  const allText = seen.map((e) => (e.lines ?? [e.text]).join(' ')).join(' ');
  return { doc, seen, pageText, allText, pages: doc.getNumberOfPages() };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('condensed statement (canvas StmtCondP1/P2)', () => {
  it('page 1: title, account block, balance after prepayment, no top aging bar', async () => {
    const { pageText, allText } = await render(canvasStatement);
    const p1 = pageText(1);
    for (const t of ['Statement of Account', 'Acct Nbr', 'C-2207', 'Terms', 'Net 30', 'Balance $16,282.61', 'After -$500.00 available prepayment']) {
      expect(p1).toContain(t);
    }
    expect(p1).toContain('PAT TESTER');
    expect(p1).toContain('ZZ TEST FARMS (FAKE)');
    expect(p1).toContain('NEWTON, IL 62448');
    // The five-box aging bar is gone (Taha: 4-bucket aging on the stub, top bar off).
    expect(allText).not.toContain('Current');
    expect(allText).not.toContain('120+ days');
  });

  it('prints saved payment terms in full, wrapped, with the Balance box below them', async () => {
    const terms = 'Net 30 from delivery, except December invoices (fake) are due January 31 of the next year';
    const { seen, pageText } = await render({ ...canvasStatement, customer: { ...canvasStatement.customer, payment_terms: terms } });
    const termEntries = seen.filter((e) => e.page === 1 && terms.includes(e.text) && e.text.length > 3 && e.y < 120);
    expect(termEntries.length).toBeGreaterThan(1);
    expect(termEntries.map((e) => e.text).join(' ')).toBe(terms);
    const balance = seen.find((e) => e.page === 1 && e.text === 'Balance')!;
    expect(balance.y).toBeGreaterThan(Math.max(...termEntries.map((e) => e.y)) + 5);
    expect(pageText(1)).toContain('Balance $16,282.61');
  });

  it('a 1,000-character terms text prints at most 3 lines, the last cut with "\u2026"; Balance box and address stay on page 1', async () => {
    const terms = 'Net 30 (fake) except as agreed in the seasonal program letter. '.repeat(20).slice(0, 1_000);
    const { seen, pageText, pages } = await render({ ...canvasStatement, customer: { ...canvasStatement.customer, payment_terms: terms } });
    const label = seen.find((e) => e.page === 1 && e.text === 'Terms')!;
    const balance = seen.find((e) => e.page === 1 && e.text === 'Balance')!;
    const termLines = seen.filter((e) => e.page === 1 && e.x > label.x + 40 && e.y >= label.y && e.y < balance.y && e.text.trim());
    expect(termLines.length).toBeGreaterThan(1);
    expect(termLines.length).toBeLessThanOrEqual(3);
    expect(termLines.at(-1)!.text.endsWith('\u2026')).toBe(true);
    expect(pageText(1)).toContain('Balance $16,282.61');
    expect(pageText(1)).toContain('NEWTON, IL 62448');
    expect(pages).toBe(2); // as with short terms
  });

  it('prints each invoice, then its activity rows, then its Net Due', async () => {
    const { pageText } = await render(canvasStatement);
    const p1 = pageText(1);
    expect(p1).toContain('CS-2026-0104 06/03/2026 Soybeans \u2013 412.50 \u2013 Home 160, Creek 40, Smith East, River Bottom');
    // No grower names on the invoice row: other growers' names are not this customer's data (own share only).
    expect(p1).toContain('River Bottom 195 $3,691.36');
    expect(p1).toContain('$3,691.36 Payment 07/15/2026 Payment received: Check #2214 -$3,000.00 Net Due (CS-2026-0104): $691.36');
    expect(p1).toContain('Payment 08/02/2026 Payment received: Check #2290 -$5,000.00 Credit 09/10/2026 Credit memo CM-2026-0021 applied -$312.18 Net Due (CS-2026-0117): $4,564.75');
    for (const t of ['Grower', 'ZZ Grain LLC', 'ZZ Dunn']) expect(p1, t).not.toContain(t);
    expect(p1).toContain('Chemical Sale: delivered to Home 160');
  });

  it('last page: totals box, 4-bucket aging stub and remittance', async () => {
    const { pageText, pages } = await render(canvasStatement);
    const last = pageText(pages);
    for (const t of [
      'Open invoices (12) $16,782.61', 'Unapplied credit memos $0.00', 'Available prepayment -$500.00', 'Balance $16,282.61',
      'Detach and return this part with your payment', 'PLEASE MAIL WITH PAYMENT TO', '9100 E 2000th Ave',
      'Write account C-2207 on your check.', 'AGING (OPEN INVOICES)',
      '0\u201329 days 30\u201359 days 60\u201389 days 90+ days Total open $2,071.90 $4,303.95 $2,278.65 $8,128.11 $16,782.61',
      'Amount Paid', 'Acct Name ZZ Test Farms (fake)', 'Acct Nbr C-2207', 'Statement Date 12/15/2026',
      'Total open $16,782.61 \u00b7 Less available prepayment -$500.00', 'Balance $16,282.61',
    ]) {
      expect(last).toContain(t);
    }
  });

  it('a summary activity row prints with a blank date and its description as given', async () => {
    const data = {
      ...small,
      transactions: [invoice('INV-S', '2026-08-01', 2, 10_000, {
        activity: [pay('2026-08-02', '77', -1_000), {
          kind: 'payment', date: null, reference: null, description: 'Earlier payments (not itemised)', amount_cents: -2_000, is_summary: true,
        }],
      })],
      outstanding_balance_cents: 7_000, open_credit_cents: 0, net_account_position_cents: 7_000, amount_due_cents: 7_000, aging: aged(7_000),
    };
    const { pageText } = await render(data);
    expect(pageText(1)).toContain('-$10.00 Payment Earlier payments (not itemised) -$20.00 Net Due (INV-S): $70.00');
  });

  it('prints a payment reference the description does not already carry, once', async () => {
    const data = {
      ...small,
      transactions: [invoice('INV-R', '2026-08-01', 2, 10_000, {
        activity: [pay('2026-08-02', '2214', -1_000), {
          kind: 'payment', date: '2026-08-03', reference: 'ACH-397', description: 'Payment received: ACH', amount_cents: -2_000, is_summary: false,
        }],
      })],
      outstanding_balance_cents: 7_000, open_credit_cents: 0, net_account_position_cents: 7_000, amount_due_cents: 7_000, aging: aged(7_000),
    };
    const { allText } = await render(data);
    expect(allText).toContain('Payment received: ACH \u00b7 ACH-397 -$20.00');
    expect(allText).toContain('Payment received: Check #2214 -$10.00');
    expect(allText).not.toContain('Check #2214 \u00b7 2214');
  });

  it('matches references as whole words: an "ACH" reference prints; "#7788" or "# 7788" on a check prints once', async () => {
    const row = (reference: string, description: string, cents: number, kind: DetailedStatementActivity['kind'] = 'payment'): DetailedStatementActivity => ({
      kind, date: '2026-08-03', reference, description, amount_cents: cents, is_summary: false,
    });
    const data = {
      ...small,
      transactions: [invoice('INV-T', '2026-08-01', 2, 10_000, {
        activity: [
          row('ACH', 'Payment received: ACH', -1_000),
          row('#7788', 'Payment received: Check #7788', -2_000),
          row('# 7789', 'Payment received: Check #7789', -500),
          row('CM-2026-0021', 'Credit memo CM-2026-0021 applied', -100, 'credit'),
          row('7788', 'Returned check #7788', 2_000, 'returned_check'),
          row('12 345', 'Payment received: Check #12 345', -100),
          row('12  345', 'Returned check #12 345', 100, 'returned_check'),
          row('#ACH-397', 'Payment received: ACH', -100),
        ],
      })],
      outstanding_balance_cents: 8_300, open_credit_cents: 0, net_account_position_cents: 8_300, amount_due_cents: 8_300, aging: aged(8_300),
    };
    const { allText } = await render(data);
    // Only a check's "#" is dropped: an ACH reference saved as "#ACH-397" prints as given, once.
    expect(allText).toContain('Payment received: ACH \u00b7 #ACH-397 -$1.00');
    expect(allText.match(/ACH-397/g)).toHaveLength(1);
    expect(allText).toContain('Payment received: ACH \u00b7 ACH -$10.00');
    expect(allText).toContain('Payment received: Check #7788 -$20.00');
    expect(allText).toContain('Payment received: Check #7789 -$5.00');
    expect(allText).toContain('Credit memo CM-2026-0021 applied -$1.00');
    expect(allText).toContain('Returned check #7788 $20.00');
    expect(allText).not.toContain('\u00b7 7788');
    expect(allText).toContain('Payment received: Check #12 345 -$1.00');
    expect(allText).toContain('Returned check #12 345 $1.00');
    expect(allText).not.toContain('\u00b7 12 345');
    expect(allText).not.toContain('\u00b7 # 7789');
    expect(allText).not.toContain('applied \u00b7 CM');
  });

  it('a linked finance charge prints its information line on any invoice, a misc charge too; a charge invoice gets none of its own', async () => {
    // The database sends 0 for a finance-charge invoice's own (self-linked) charge (Sol round 4 MED 4).
    const charge = invoice('FC-2026-0007', '2026-08-01', 2, 5_000, {
      invoice_type: 'misc_charge', description: 'Finance charge', crop_type: null, grower_names: null, finance_charge_cents: 0,
    });
    const legacyMisc = invoice('MC-2026-0003', '2026-08-01', 2, 10_000, {
      invoice_type: 'misc_charge', description: 'Misc charge', crop_type: null, grower_names: null, finance_charge_cents: 1_500,
    });
    const linked = invoice('INV-FC', '2026-08-01', 2, 5_000, {
      invoice_type: 'chemical_sale', description: 'Chemical Sale', grower_names: null, finance_charge_cents: 1_500,
    });
    for (const mode of ['summary', 'detailed'] as const) {
      const { allText } = await render({ ...small, mode, transactions: [charge, linked, legacyMisc], open_credit_cents: 0,
        outstanding_balance_cents: 20_000, net_account_position_cents: 20_000, amount_due_cents: 20_000, aging: aged(20_000) });
      expect(allText.match(/Finance charges \(not included in Net Due\)/g), mode).toHaveLength(2);
      expect(allText).toContain('Finance charges (not included in Net Due) $15.00 Net Due (INV-FC): $50.00');
      expect(allText).toContain('Finance charges (not included in Net Due) $15.00 Net Due (MC-2026-0003): $100.00');
      expect(allText).toContain('Net Due (FC-2026-0007): $50.00');
    }
  });
});

describe('condensed: an invoice longer than a page', () => {
  it('a 2,000-character payment reference prints as 60 characters with "\u2026", on the same page as its amount', async () => {
    const long = 'ZZ remittance (fake) '.repeat(100).slice(0, 2_000);
    const capped = `${long.trim().replace(/\s+/g, ' ').slice(0, 59)}\u2026`;
    const payments = [
      pay('2026-08-02', long, -100),
      { kind: 'payment' as const, date: '2026-08-03', reference: long, description: 'Payment received: ACH', amount_cents: -200, is_summary: false },
      { kind: 'returned_check' as const, date: '2026-08-04', reference: long, description: `Returned check #${long}`, amount_cents: 100, is_summary: false },
    ];
    const tx = invoice('INV-REF', '2026-08-01', 30, 10_000, { invoice_type: 'chemical_sale', description: 'Chemical Sale', grower_names: null, activity: payments });
    const { doc, pageText, allText } = await render({
      ...small, transactions: [tx], open_credit_cents: 0,
      outstanding_balance_cents: 9_800, net_account_position_cents: 9_800, amount_due_cents: 9_800, aging: aged(9_800),
    });
    expect(doc.getNumberOfPages()).toBe(1);
    expect(pageText(1)).toContain(`Payment received: Check #${capped} -$1.00`);
    expect(pageText(1)).toContain(`Payment received: ACH \u00b7 ${capped} -$2.00`);
    expect(pageText(1)).toContain(`Returned check #${capped} $1.00`);
    expect(allText).not.toContain(long.slice(0, 80));
  });

  it('60 payments: "continues on page 2", the invoice row again marked "(continued)", no row cut', async () => {
    const payments = Array.from({ length: 60 }, (_, i) => pay('2026-08-02', String(5000 + i), -100));
    const long = invoice('INV-LONG', '2026-08-01', 30, 10_000, { invoice_type: 'chemical_sale', description: 'Chemical Sale', grower_names: null, activity: payments });
    const { doc, pageText, seen } = await render({
      ...small, transactions: [long], open_credit_cents: 0,
      outstanding_balance_cents: 4_000, net_account_position_cents: 4_000, amount_due_cents: 4_000,
      aging: { ...small.aging, current_cents: 4_000 },
    });
    const pageH = doc.internal.pageSize.getHeight();
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    expect(pageText(1)).toContain('INV-LONG continues on page 2');
    expect(pageText(2)).toContain('INV-LONG (continued) 08/01/2026 Chemical Sale');
    expect(pageText(2)).toContain('Net Due (INV-LONG): $40.00');
    const continued = seen.find((e) => e.page === 2 && e.text === '(continued)')!;
    expect(Math.min(...cellLog.cells.filter((c) => c.page === 2).map((c) => c.top))).toBeGreaterThan(continued.y);
    const rowPages = new Map<string, Set<number>>();
    for (const c of cellLog.cells) {
      rowPages.set(`${c.table}:${c.row}`, (rowPages.get(`${c.table}:${c.row}`) ?? new Set()).add(c.page));
      expect(c.bottom).toBeLessThanOrEqual(pageH - 30);
    }
    for (const [key, set] of rowPages) expect(set.size, key).toBe(1);
  });

  it('38 payments with wrapped references: starts on page 1 (no empty grid) and continues on page 2', async () => {
    const ref = (i: number) => `WIRE-${i} ZZ Test Farms (fake) remittance for spring application, field block ${i}, batch ${i}`;
    const payments = Array.from({ length: 38 }, (_, i) => pay('2026-08-02', ref(i), -100));
    const long = invoice('INV-WRAP', '2026-08-01', 30, 10_000, { invoice_type: 'chemical_sale', description: 'Chemical Sale', grower_names: null, activity: payments });
    const { doc, pageText } = await render({
      ...small, transactions: [long], open_credit_cents: 0,
      outstanding_balance_cents: 6_200, net_account_position_cents: 6_200, amount_due_cents: 6_200,
      aging: { ...small.aging, current_cents: 6_200 },
    });
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    // Page 1 carries the invoice row and its first payments, not a grid header alone.
    expect(pageText(1)).toContain('INV-WRAP 08/01/2026 Chemical Sale');
    expect(pageText(1)).toContain('Payment received: Check #WIRE-0');
    const pageH = doc.internal.pageSize.getHeight();
    for (const c of cellLog.cells) expect(c.bottom).toBeLessThanOrEqual(pageH - 30);
    expect(pageText(1)).toContain('INV-WRAP continues on page 2');
    expect(pageText(2)).toContain('INV-WRAP (continued)');
    expect(pageText(2)).toContain('Net Due (INV-WRAP): $62.00');
  });
});

describe('full statement (canvas StmtFullP1/P2)', () => {
  const item = (name: string, cents: number, extra: Partial<DetailedStatementItem> = {}): DetailedStatementItem => ({
    product_name: name, epa_registration: '100-1001', rate_per_acre: 32, rate_unit: 'OZ', total_applied: 13_200, total_applied_unit: 'OZ',
    total_applied_gl_lb: 103.125, gl_lb_unit: 'GL', unit_price_cents: 1_766, total_cost_cents: cents, is_application_fee: false,
    quantity: 103.125, unit_size: 'GL', product_form: 'liquid', ...extra,
  });
  // As the database sends it: only this customer's own share, and none on an invoice that carries another's too.
  const share = (name: string, pct: number, acres: number, cents: number, customerId: string | null = `id-${name}`): DetailedStatementShare => ({
    customer_id: customerId, customer_name: name, split_percentage: pct, acres, amount_cents: cents,
    is_primary: false, price_per_acre_cents: null, pricing_note: null,
  });
  const full: DetailedStatementData = {
    ...canvasStatement,
    mode: 'detailed',
    transactions: [
      {
        ...canvasInvoices[0],
        price_per_acre: 8.95,
        items: [item('Glyphosate 54 (2.5 gal)', 182_119), item('Hagie chemical application', 330_000, {
          epa_registration: null, rate_per_acre: null, total_applied: null, total_applied_gl_lb: null, is_application_fee: true,
          quantity: 412.5, unit_price_cents: 800,
        })],
        shares: [share('ZZ Test Farms (fake)', 50, 206.25, 369_136, 'customer-render')],
      },
      {
        ...canvasInvoices[6],
        items: [item('ZZ Herbicide (fake) 2.5 gal', 87_240, { epa_registration: '100-1003', quantity: 4, unit_size: 'jug', unit_price_cents: 21_810 })],
      },
      ...canvasInvoices.slice(1, 6), ...canvasInvoices.slice(7),
    ],
  };

  it('a split job prints the products, only this customer\'s own share line, and the Net Due', async () => {
    const { allText } = await render(full);
    for (const t of [
      'Product EPA Reg Rate / Acre Total Applied Total Applied GL/LB Unit Price Total Cost',
      'Glyphosate 54 (2.5 gal) 100-1001 32.00 OZ 13,200.00 OZ 103.125 GL 17.66/GL $1,821.19',
      'Hagie chemical application', '412.50 AC', '8.00/AC', '$3,300.00',
      // $3,691.36 / 206.25 acres = 17.8975 -> 17.90 (this account's own rate)
      'Your share: 206.25 acres \u00b7 Price per acre 17.90 Total $3,691.36',
      'Payment received: Check #2214 -$3,000.00 Net Due (CS-2026-0104): $691.36',
    ]) {
      expect(allText).toContain(t);
    }
    for (const t of ['Whole job', 'Grower', 'This account', 'ZZ Grain LLC', 'ZZ Dunn', '$7,382.72', '$2,214.82', '$1,476.54']) expect(allText, t).not.toContain(t);
  });

  it('field-application unit prices print exactly from integer cents (no float dollars)', async () => {
    // 7,036,874,417,766,401 cents: as float dollars this prints 70,368,744,177,664.02.
    const tx = { ...full.transactions[0], items: [item('ZZ Big (fake)', 182_119, { unit_price_cents: 7036874417766401 })] };
    const { allText } = await render({ ...full, transactions: [tx], outstanding_balance_cents: 69_136, net_account_position_cents: 69_136,
      prepay_available_cents: 0, amount_due_cents: 69_136, aging: aged(69_136) });
    const squeezed = allText.replace(/\s+/g, ''); // the narrow Unit Price cell wraps a figure this long
    expect(squeezed).toContain('70,368,744,177,664.01/GL');
    expect(squeezed).not.toContain('177,664.02');
  });

  it('a chemical sale prints its product table and a Net Due', async () => {
    const { allText } = await render(full);
    expect(allText).toContain('Chemical EPA Reg Quantity Cost Total ZZ Herbicide (fake) 2.5 gal 100-1003 4.00 jug $218.10 $872.40');
    expect(allText).toContain('Net Due (CS-2026-0195): $872.40');
  });

  it('a share that is not this customer\'s (matched by id, never by farm name) prints no share line', async () => {
    const tx = full.transactions[0];
    for (const shares of [
      [share('ZZ Test Farms (fake)', 40, 165, 123_456, 'customer-other-same-name')],
      [share('ZZ Test Farms (fake)', 25, 103.13, 123_456, null)],
    ]) {
      const { allText } = await render({ ...full, transactions: [{ ...tx, shares }] });
      expect(allText).not.toContain('Your share');
      expect(allText).not.toContain('$1,234.56');
    }
    const { allText } = await render({ ...full, customer: { ...full.customer, id: 'customer-someone-else' } });
    expect(allText).not.toContain('Your share');
  });

  it('an invoice whose product table runs over a page says so on both pages and repeats its row', async () => {
    const products = Array.from({ length: 45 }, (_, i) => item(`ZZ Product ${i + 1} (fake)`, i === 0 ? 738_272 - 44 * 100 : 100));
    const long = { ...full.transactions[0], items: products };
    const { doc, pageText, seen } = await render({
      ...full, transactions: [long], outstanding_balance_cents: 69_136, net_account_position_cents: 69_136, prepay_available_cents: 0, amount_due_cents: 69_136, aging: aged(69_136),
    });
    const pageH = doc.internal.pageSize.getHeight();
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    expect(pageText(1)).toContain('CS-2026-0104 continues on page 2');
    expect(pageText(2)).toContain('CS-2026-0104 (continued) 06/03/2026 Soybeans');
    expect(pageText(2)).toContain('Net Due (CS-2026-0104): $691.36');
    // The repeated row sits above every table cell on page 2, and no row is cut by the page edge.
    const continued = seen.find((e) => e.page === 2 && e.text === '(continued)')!;
    const page2Cells = cellLog.cells.filter((c) => c.page === 2);
    expect(Math.min(...page2Cells.map((c) => c.top))).toBeGreaterThan(continued.y);
    const rowPages = new Map<string, Set<number>>();
    for (const c of cellLog.cells) {
      rowPages.set(`${c.table}:${c.row}`, (rowPages.get(`${c.table}:${c.row}`) ?? new Set()).add(c.page));
      expect(c.bottom).toBeLessThanOrEqual(pageH - 30);
    }
    for (const [key, set] of rowPages) expect(set.size, key).toBe(1);
  });

  it('every invoice in the full view has its Net Due', async () => {
    const { allText } = await render(full);
    for (const tx of full.transactions) expect(allText).toContain(`Net Due (${tx.invoice_number}):`);
  });
});

describe('full statement: own share only (Taha, 2026-12-23; like DB smoke case J)', () => {
  // A two-grower job billed one invoice per grower: this customer's invoice carries only its own share (16 of 40
  // acres). grower_names still lists both, to show the PDF never prints another grower's name.
  const ownShare: DetailedStatementShare = {
    customer_id: 'customer-render', customer_name: 'ZZ Test Farms (fake)', split_percentage: 40, acres: 16, amount_cents: 40_002,
    is_primary: true, price_per_acre_cents: null, pricing_note: null,
  };
  const jobInvoice = invoice('FA-2026-0301', '2026-11-02', 43, 40_002, {
    crop_type: 'Wheat', total_acres: 16, field_names: ['Smith West'], grower_names: ['ZZ Grain LLC (fake)', 'ZZ Test Farms (fake)'],
    price_per_acre: 25, shares: [ownShare],
  });
  const statementFor = (tx: DetailedStatementTransaction): DetailedStatementData => ({
    ...small, mode: 'detailed', transactions: [tx], open_credit_cents: 0,
    outstanding_balance_cents: tx.balance_cents, net_account_position_cents: tx.balance_cents, amount_due_cents: tx.balance_cents,
    aging: { ...small.aging, current_cents: tx.balance_cents },
  });
  const asOf = { mode: 'detailed' as const, as_of_date: '2026-12-15' };
  const dollars = (text: string) => new Set(text.match(/-?\$[\d,]+\.\d\d/g));

  it('two-grower job: only "Your share: <acres> acres · Price per acre <price>", no other grower anywhere', async () => {
    const { allText } = await render(statementFor(jobInvoice), asOf);
    expect(allText).toContain('Your share: 16.00 acres \u00b7 Price per acre 25.00 Total $400.02');
    expect(allText).toContain('Net Due (FA-2026-0301): $400.02');
    for (const t of ['ZZ Grain LLC', 'Grower', 'Whole job', 'This account', '24.00', '60.00%']) expect(allText, t).not.toContain(t);
  });

  it('no dollar figure but this customer\'s own appears, even if another grower\'s share were sent', async () => {
    const other = { ...ownShare, customer_id: 'customer-other', customer_name: 'ZZ Grain LLC (fake)', acres: 24, amount_cents: 60_003 };
    for (const tx of [jobInvoice, { ...jobInvoice, shares: [other, ownShare] }]) {
      const { allText } = await render(statementFor(tx), asOf);
      expect([...dollars(allText)].sort()).toEqual(['$0.00', '$400.02']);
      expect(allText).not.toMatch(/25\.00\D[^]*25\.00\D[^]*25\.00/); // only this customer's own rate, once
      expect(allText).not.toContain('ZZ Grain LLC');
    }
  });

  it('an older multi-grower invoice (no shares sent) prints as billed: no share line, no "Growers:"', async () => {
    const legacy = { ...jobInvoice, total_acres: 40, price_per_acre: 10, shares: [] };
    const { allText } = await render(statementFor(legacy), asOf);
    expect(allText).toContain('Price per acre: 10.00 Total $400.02');
    for (const t of ['Your share', 'Growers:', 'Grower', 'ZZ Grain LLC']) expect(allText, t).not.toContain(t);
  });

  it('one-payer field invoice: its own price per acre (the share\'s stored rate, else the invoice\'s)', async () => {
    const solo = { ...jobInvoice, grower_names: ['ZZ Test Farms (fake)'] };
    const stored = await render(statementFor({ ...solo, shares: [{ ...ownShare, split_percentage: 100, price_per_acre_cents: 2_450 }] }), asOf);
    expect(stored.allText).toContain('Your share: 16.00 acres \u00b7 Price per acre 24.50 Total $400.02');
    const none = await render(statementFor({ ...solo, shares: [] }), asOf);
    expect(none.allText).toContain('Price per acre: 25.00 Total $400.02');
  });

  it('price per acre is exact to the cent, rounded half up', async () => {
    expect(perAcreExact(10_005, 10)).toBe('10.01');
    expect(perAcreExact(738_272, 412.5)).toBe('17.90');
    expect(perAcreExact(100_005, 40)).toBe('25.00');
    expect(perAcreExact(0, 10)).toBe('');
    expect(perAcreExact(null, 10)).toBe('');
    expect(perAcreExact(10_005, null)).toBe('');
    expect(perAcreExact(10_005, 0)).toBe('');
    const tenAcres = invoice('FA-2026-0302', '2026-11-02', 43, 10_005, {
      crop_type: 'Wheat', total_acres: 10, field_names: ['Smith West'], grower_names: ['ZZ Test Farms (fake)'],
      shares: [{ ...ownShare, acres: 10, amount_cents: 10_005 }],
    });
    const { allText } = await render(statementFor(tenAcres), asOf);
    expect(allText).toContain('Price per acre 10.01');
  });
});

describe('200 invoices and a 3-line farm name', () => {
  const farm = 'ZZ Test Farms (fake) Agricultural Partnership With Several Generations And Family Branches Operating Together';
  const many = Array.from({ length: 200 }, (_, i) => invoice(`CS-2026-${String(i + 1).padStart(4, '0')}`, '2026-06-03', 30, 10_000, {
    grower_names: [farm], activity: i % 3 === 0 ? [pay('2026-07-01', String(1000 + i), -4_000)] : [],
  }));
  const gross = many.reduce((s, t) => s + t.balance_cents, 0);
  const big: DetailedStatementData = {
    ...canvasStatement,
    customer: { ...canvasStatement.customer, farm_name: farm },
    transactions: many,
    aging: { current_cents: 0, days_30_cents: gross, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0 },
    outstanding_balance_cents: gross, open_credit_cents: 0, net_account_position_cents: gross, prepay_available_cents: 0, amount_due_cents: gross,
  };

  it.each(['summary', 'detailed'] as const)('%s: numbered pages, a page header after page 1, the stub on the last page only, no row cut', async (mode) => {
    const { doc, pageText, pages, seen } = await render({ ...big, mode });
    const pageH = doc.internal.pageSize.getHeight();
    expect(pages).toBeGreaterThan(1);
    expect(pageText(1)).toContain(`1 of ${pages}`);
    for (let p = 2; p <= pages; p++) {
      expect(pageText(p)).toContain('Crop RX Solutions \u2013 for ZZ Test Farms (fake)');
      expect(pageText(p)).toContain(`${p} of ${pages}`);
    }
    for (const t of ['Detach and return this part with your payment', 'Amount Paid', 'AGING (OPEN INVOICES)', 'Open invoices (200)']) {
      expect(seen.filter((e) => e.text.includes(t)).map((e) => e.page), t).toEqual([pages]);
    }
    // Every row's cells sit on one page, inside the top and bottom margins.
    const rowPages = new Map<string, Set<number>>();
    for (const c of cellLog.cells) {
      const key = `${c.table}:${c.row}`;
      rowPages.set(key, (rowPages.get(key) ?? new Set()).add(c.page));
      expect(c.bottom).toBeLessThanOrEqual(pageH - 30);
      expect(c.top).toBeGreaterThanOrEqual(20);
    }
    for (const [key, set] of rowPages) expect(set.size, key).toBe(1);
    // An invoice moved whole to the next page is not "continued".
    expect(seen.some((e) => e.text === '(continued)' || e.text.includes('continues on page'))).toBe(false);
    for (const tx of many) expect(pageText(pages) + seen.map((e) => e.text).join(' ')).toContain(`Net Due (${tx.invoice_number}):`);
  });

  it('every text stays inside the page margins on every page', async () => {
    const { doc, seen } = await render(big);
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    // Every line of every text call, not just the first.
    const boxes = seen.flatMap((e) => e.boxes).filter((b) => b.line.trim() !== '');
    expect(boxes.length).toBeGreaterThan(seen.length);
    for (const b of boxes) {
      expect(b.left, b.line).toBeGreaterThanOrEqual(29);
      expect(b.right, b.line).toBeLessThanOrEqual(pageW - 29);
      expect(b.y, b.line).toBeLessThanOrEqual(pageH - 20);
    }
  });

  it('cuts the farm name after three address lines with "..."', async () => {
    const words = 'Agricultural Partnership Generations Family Branches Operating Together Holdings';
    const { seen } = await render({ ...small, customer: { ...small.customer, contact_name: null, farm_name: `${words} ${words} ${words} ${words} END` } });
    const block = seen.find((e) => e.lines && e.text.startsWith('AGRICULTURAL'))!;
    expect(block.lines!.slice(0, 3).join(' ')).not.toContain('END');
    expect(block.lines![2].endsWith('...')).toBe(true);
  });
});

describe('balance edge cases (real renderer)', () => {
  it('fails closed when the live RPC has not deployed balance disclosure fields', async () => {
    const legacy = { ...small, open_credit_cents: undefined, net_account_position_cents: undefined } as unknown as DetailedStatementData;
    await expect(generateStatementPdf(legacy)).rejects.toThrow('balance disclosure is not ready');
  });

  it('fails closed when an invoice has no activity rows (database not yet updated)', async () => {
    const legacy = { ...small, transactions: [{ ...small.transactions[0], activity: undefined }] } as unknown as DetailedStatementData;
    await expect(generateStatementPdf(legacy)).rejects.toThrow('balance disclosure is not ready');
  });

  it('nets unapplied credit memos in the header, totals and stub', async () => {
    const { allText, pages } = await render(small);
    expect(pages).toBe(1);
    expect(allText).toContain('Balance $75.00');
    expect(allText).toContain('After -$25.00 unapplied credit memos');
    expect(allText).toContain('Unapplied credit memos -$25.00');
    expect(allText).toContain('Total open $100.00 \u00b7 Less credit memos -$25.00');
    expect(allText).not.toMatch(/prepay/i);
  });

  it('memo and prepayment together: $100.00 - $25.00 - $10.00 = $65.00', async () => {
    const { allText } = await render({ ...small, prepay_available_cents: 1_000, amount_due_cents: 6_500 });
    expect(allText).toContain('After -$25.00 unapplied credit memos and -$10.00 available prepayment');
    expect(allText).toContain('Available prepayment -$10.00');
    expect(allText).toContain('Less credit memos -$25.00 \u00b7 Less available prepayment -$10.00');
    expect(allText).toContain('Balance $65.00');
  });

  it.each([
    ['credits cover the invoices', { open_credit_cents: 12_500, net_account_position_cents: -2_500, amount_due_cents: -2_500 }, 'Credits cover open invoices.'],
    ['credits exactly cover the invoices', { open_credit_cents: 10_000, net_account_position_cents: 0, amount_due_cents: 0 }, 'Credits cover open invoices.'],
    ['prepayment covers the invoices', { open_credit_cents: 0, net_account_position_cents: 10_000, prepay_available_cents: 10_000, amount_due_cents: 0 }, 'Credits and prepayment cover open invoices.'],
  ])('%s: no remit-to address or Amount Paid line, call before paying', async (_label, figures, line) => {
    const { allText } = await render({ ...small, ...figures });
    expect(allText).not.toContain('PLEASE MAIL WITH PAYMENT TO');
    expect(allText).not.toContain('Amount Paid');
    expect(allText).not.toContain('9100 E 2000th Ave');
    expect(allText).toContain('CONTACT CROP RX BEFORE PAYMENT');
    expect(allText).not.toContain('Detach and return this part with your payment');
    expect(allText).toContain(line);
    expect(allText).toContain('Call before sending payment.');
    expect(allText).toContain('Phone: 618-843-0413');
    expect(allText).toContain('Website: www.croprxsolutions.com');
  });

  it('prints a prepayment above 2^46 dollars from exact cents', async () => {
    const huge = {
      ...small,
      transactions: [{ ...small.transactions[0], total_amount_cents: 7036874417766401, balance_cents: 7036874417766401, net_due_cents: 7036874417766401 }],
      outstanding_balance_cents: 7036874417766401, net_account_position_cents: 7036874417766401, prepay_available_cents: 7036874417766401,
      open_credit_cents: 0, amount_due_cents: 0, aging: aged(7036874417766401),
    } as unknown as DetailedStatementData;
    const { allText } = await render(huge);
    expect(allText).toContain('-$70,368,744,177,664.01');
  });

  it('long figures stay inside the page on page 1 and in the stub', async () => {
    const big = 123_456_789_012;
    const { doc, seen } = await render({
      ...small,
      transactions: [{ ...small.transactions[0], total_amount_cents: big, balance_cents: big, net_due_cents: big }],
      aging: { ...small.aging, current_cents: big },
      outstanding_balance_cents: big, open_credit_cents: 0, net_account_position_cents: big, prepay_available_cents: 1, amount_due_cents: big - 1,
    });
    const pageW = doc.internal.pageSize.getWidth();
    for (const e of seen) expect(e.x + e.w, e.text).toBeLessThanOrEqual(pageW - 29);
    // The header Balance label never overprints its figure.
    const label = seen.find((e) => e.text === 'Balance')!;
    const figure = seen.find((e) => e.y === label.y && e.text.startsWith('$'))!;
    expect(label.x + label.w).toBeLessThan(figure.x);
  });

  it('keeps every line of a long billing address', async () => {
    const lines = ['Line one of a long street address', 'Second address line for suite', 'Third address line', 'Fourth address line', 'Fifth address line'];
    const { allText } = await render({ ...small, customer: { ...small.customer, billing_address: lines.join(' ') } });
    for (const word of ['FIFTH', 'FOURTH', 'SUITE']) expect(allText).toContain(word);
  });

  it('prints the Settings name, address and phone in the letterhead; the remit-to block keeps its own address', async () => {
    companyInfo.load.mockResolvedValueOnce({ name: 'Test Ag Co', phone: '555-0199', email: '', address: '4400 Example Rd, Settingstown, IL 62999' });
    const { pageText } = await render(small);
    const p1 = pageText(1);
    expect(p1).toContain('Test Ag Co');
    expect(p1).toContain('4400 Example Rd');
    expect(p1).toContain('555-0199');
    expect(p1).toContain('9100 E 2000th Ave');
    expect(p1).not.toContain('West York');
  });

  it('a statement with no invoices still renders one page with its totals', async () => {
    const { pages, allText } = await render({ ...small, transactions: [], outstanding_balance_cents: 0, open_credit_cents: 0, net_account_position_cents: 0, amount_due_cents: 0, aging: aged(0) });
    expect(pages).toBe(1);
    expect(allText).toContain('Open invoices (0) $0.00');
  });
});

/** T2.4 (rule D14): money held for an order prints one line per order under the Balance and is never subtracted. */
describe('prepayment held for orders (T2.4)', () => {
  const heldRows = (n: number) => Array.from({ length: n }, (_, i) => ({ order_number: `ORD-ZZ-${String(i + 1).padStart(4, '0')}`, held_cents: 480_000 + i }));
  const withHeld = (n: number): DetailedStatementData => {
    const rows = heldRows(n);
    return { ...small, held_for_orders: rows, held_for_orders_cents: rows.reduce((s, r) => s + r.held_cents, 0) };
  };

  it('prints "Held for order <number>" in the totals box and the stub; the Balance is unchanged', async () => {
    const { allText, pages, pageText } = await render(withHeld(1));
    expect(pages).toBe(1);
    expect(pageText(1)).toContain('Held for order ORD-ZZ-0001 $4,800.00');
    expect(pageText(1)).toContain('Held for order ORD-ZZ-0001: $4,800.00');
    // $100.00 open - $25.00 memos = $75.00: the $4,800.00 held is not subtracted anywhere.
    expect(allText).toContain('Balance $75.00');
    expect(allText).toContain('Total open $100.00 \u00b7 Less credit memos -$25.00');
    expect(allText).not.toContain('-$4,800.00');
    expect(allText).not.toMatch(/Less held/i);
  });

  it('prints held lines next to the free prepayment, which is still netted', async () => {
    const { allText } = await render({ ...withHeld(1), open_credit_cents: 0, net_account_position_cents: 10_000, prepay_available_cents: 2_000, amount_due_cents: 8_000 });
    expect(allText).toContain('Available prepayment -$20.00');
    expect(allText).toContain('Balance $80.00');
    expect(allText).toContain('Held for order ORD-ZZ-0001: $4,800.00');
  });

  it('prints no held line when nothing is held', async () => {
    const { allText } = await render(small);
    expect(allText).not.toContain('Held for order');
  });

  it('12 held orders: every line printed in the totals box and the stub, on the last page, inside the margins, no row cut', async () => {
    const { doc, seen, pages, pageText } = await render(withHeld(12));
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const last = pageText(pages);
    for (const r of heldRows(12)) {
      const money = `$${(r.held_cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
      expect(last).toContain(`Held for order ${r.order_number} ${money}`);
      expect(last).toContain(`Held for order ${r.order_number}: ${money}`);
    }
    for (const t of ['Detach and return this part with your payment', 'Amount Paid', 'AGING (OPEN INVOICES)', 'Statement Date']) {
      expect(seen.filter((e) => e.text.includes(t)).map((e) => e.page), t).toEqual([pages]);
    }
    for (const b of seen.flatMap((e) => e.boxes).filter((x) => x.line.trim() !== '')) {
      expect(b.left, b.line).toBeGreaterThanOrEqual(29);
      expect(b.right, b.line).toBeLessThanOrEqual(pageW - 29);
      expect(b.y, b.line).toBeLessThanOrEqual(pageH - 20);
    }
    // The stub's held lines sit below its Balance box and above the page bottom, not over the aging or account line.
    const stubLines = seen.filter((e) => /^Held for order .*: \$/.test(e.text));
    const stubBalance = seen.filter((e) => e.page === pages && e.text === 'Statement Date').at(-1)!;
    for (const l of stubLines) expect(l.y).toBeGreaterThan(stubBalance.y);
    const rowPages = new Map<string, Set<number>>();
    for (const c of cellLog.cells) rowPages.set(`${c.table}:${c.row}`, (rowPages.get(`${c.table}:${c.row}`) ?? new Set()).add(c.page));
    for (const [k, set] of rowPages) expect(set.size, k).toBe(1);
  });

  it('80 held orders: 12 lines, then one line with the count and total of the rest; the whole stub stays on the page', async () => {
    const { doc, seen, pages, pageText } = await render(withHeld(80));
    const last = pageText(pages);
    const rest = `$${(heldRows(80).slice(12).reduce((n, r) => n + r.held_cents, 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} held`;
    expect(last).toContain(`and 68 more orders: ${rest}`); // the stub
    expect(last).toContain(`and 68 more orders ${rest}`); // the totals box, in its two columns
    expect(last).toContain('Held for order ORD-ZZ-0012: ');
    expect(last).not.toContain('ORD-ZZ-0013');
    for (const t of ['Detach and return this part with your payment', 'Amount Paid', 'AGING (OPEN INVOICES)', 'Statement Date']) {
      expect(seen.filter((e) => e.text.includes(t)).map((e) => e.page), t).toEqual([pages]);
    }
    for (const b of seen.flatMap((e) => e.boxes).filter((x) => x.line.trim() !== '')) {
      expect(b.y, b.line).toBeGreaterThanOrEqual(20);
      expect(b.y, b.line).toBeLessThanOrEqual(doc.internal.pageSize.getHeight() - 20);
    }
  });

  it('13 held orders: the line for the rest says "1 more order"', async () => {
    const { allText } = await render(withHeld(13));
    expect(allText).toContain('and 1 more order: $4,800.12 held');
  });

  it('fails closed when the database has not sent the held rows', async () => {
    const legacy = { ...small, held_for_orders: undefined, held_for_orders_cents: undefined } as unknown as DetailedStatementData;
    await expect(generateStatementPdf(legacy)).rejects.toThrow('balance disclosure is not ready');
  });
});

// Sample PDFs for a human look: STATEMENT_SAMPLES_DIR=<folder> npx vitest run src/lib/statementPdf.render.test.ts
describe.runIf(process.env.STATEMENT_SAMPLES_DIR)('sample PDFs', () => {
  it('writes condensed, full and 200-invoice samples', async () => {
    const { writeFileSync } = await import('node:fs');
    const fullSample = { ...canvasStatement, mode: 'detailed' as const, transactions: canvasStatement.transactions.map((t) => ({
      ...t,
      price_per_acre: t.total_acres ? Math.round(t.total_amount_cents / t.total_acres) / 100 : null,
      items: [{
        product_name: t.invoice_type === 'chemical_sale' ? 'ZZ Herbicide (fake) 2.5 gal' : 'ZZ Glyphosate (fake) 2.5 gal', epa_registration: '100-1001',
        rate_per_acre: 32, rate_unit: 'OZ', total_applied: 13_200, total_applied_unit: 'OZ', total_applied_gl_lb: 103.125, gl_lb_unit: 'GL',
        unit_price_cents: 1_766, total_cost_cents: t.total_amount_cents, is_application_fee: false, quantity: 4, unit_size: 'GL', product_form: 'liquid',
      }],
      // This customer's own share on the field invoices, as the database sends it.
      shares: t.total_acres ? [{
        customer_id: canvasStatement.customer.id, customer_name: canvasStatement.customer.farm_name, split_percentage: 100, acres: t.total_acres,
        amount_cents: t.total_amount_cents, is_primary: true, price_per_acre_cents: null, pricing_note: null,
      }] : [],
    })) };
    const farm = 'ZZ Test Farms (fake) Agricultural Partnership With Several Generations And Family Branches Operating Together';
    const many = Array.from({ length: 200 }, (_, i) => invoice(`CS-2026-${String(i + 1).padStart(4, '0')}`, '2026-06-03', 30, 10_000, {
      grower_names: [farm], activity: i % 3 === 0 ? [pay('2026-07-01', String(1000 + i), -4_000)] : [],
    }));
    const gross = many.reduce((s, t) => s + t.balance_cents, 0);
    const big = { ...canvasStatement, customer: { ...canvasStatement.customer, farm_name: farm }, transactions: many,
      aging: { current_cents: 0, days_30_cents: gross, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0 },
      outstanding_balance_cents: gross, net_account_position_cents: gross, prepay_available_cents: 0, amount_due_cents: gross };
    for (const [name, data] of [['condensed', canvasStatement], ['full', fullSample], ['200-invoices', big]] as const) {
      const doc = await generateStatementPdf(data);
      writeFileSync(`${process.env.STATEMENT_SAMPLES_DIR}/statement-${name}.pdf`, Buffer.from(doc.output('arraybuffer')));
    }
  });
});
