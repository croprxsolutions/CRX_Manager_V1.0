/**
 * statementPdf.test.ts — Tests for customer statement PDF generation
 * Uses the same jsPDF/autoTable mock pattern as pdfGeneration.test.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  DetailedStatementData,
  DetailedStatementTransaction,
  DetailedStatementItem,
  InvoiceShare,
} from '../types';

// ── Mock jsPDF doc instance ─────────────────────────────────────────────

const mockDoc = {
  internal: { pageSize: { getWidth: () => 612, getHeight: () => 792 } },
  setFillColor: vi.fn(),
  rect: vi.fn(),
  setFont: vi.fn(),
  setFontSize: vi.fn(),
  setTextColor: vi.fn(),
  text: vi.fn(),
  setDrawColor: vi.fn(),
  line: vi.fn(),
  roundedRect: vi.fn(),
  splitTextToSize: vi.fn((text: string) => [text]),
  getTextWidth: vi.fn(() => 50),
  setLineDashPattern: vi.fn(),
  addPage: vi.fn(),
  getNumberOfPages: vi.fn(() => 1),
  setPage: vi.fn(),
  getCurrentPageInfo: vi.fn(() => ({ pageNumber: 1 })),
  getLineHeightFactor: vi.fn(() => 1.15),
  setLineWidth: vi.fn(),
  addImage: vi.fn(),
  save: vi.fn(),
  lastAutoTable: { finalY: 300 },
};

vi.mock('jspdf', () => {
  function JsPDFMock() { return mockDoc; }
  return { default: JsPDFMock };
});

vi.mock('jspdf-autotable', () => ({
  default: vi.fn((doc: Record<string, unknown>, opts: Record<string, unknown>) => {
    (doc as typeof mockDoc).lastAutoTable = { finalY: ((opts.startY as number) || 0) + 100 };
  }),
}));

const companyInfo = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('./companyInfoForPdf', () => ({ loadCompanyInfoForPdf: companyInfo.load }));

import { DEFAULT_COMPANY_INFO } from './companyInfo';

companyInfo.load.mockResolvedValue(DEFAULT_COMPANY_INFO);

import autoTable from 'jspdf-autotable';
import {
  generateStatementPdf,
  downloadStatementPdf,
} from './statementPdf';

// ── Test Data Factories ─────────────────────────────────────────────────

function makeItem(overrides: Partial<DetailedStatementItem> = {}): DetailedStatementItem {
  return {
    product_name: 'Atrazine 4L',
    epa_registration: '100-497',
    rate_per_acre: 2.0,
    rate_unit: 'QT',
    total_applied: 200,
    total_applied_unit: 'QT',
    total_applied_gl_lb: 50,
    gl_lb_unit: 'GL',
    unit_price_cents: 1850,
    total_cost_cents: 18500,
    is_application_fee: false,
    quantity: 10,
    unit_size: 'gal',
    product_form: 'liquid',
    ...overrides,
  };
}

function makeTransaction(overrides: Partial<DetailedStatementTransaction> = {}): DetailedStatementTransaction {
  return {
    invoice_number: 'INV-2026-001',
    invoice_date: '2026-03-01',
    due_date: '2026-04-01',
    invoice_type: 'standard',
    status: 'posted',
    days_aged: 15,
    description: 'Spring application',
    crop_type: 'corn',
    field_names: ['North 40'],
    grower_names: null,
    total_acres: 100,
    total_amount_cents: 50000,
    paid_amount_cents: 0,
    prepay_applied_cents: 0,
    balance_cents: 50000,
    items: [makeItem()],
    shares: [],
    finance_charge_cents: 0,
    net_due_cents: 50000,
    activity: [],
    price_per_acre: 5.0,
    ...overrides,
  };
}

function makeStatementData(overrides: Partial<DetailedStatementData> = {}): DetailedStatementData {
  return {
    customer: {
      id: 'cust-1',
      farm_name: 'Smith Farm',
      contact_name: 'John Smith',
      account_number: 'ACC-001',
      email: 'john@smith.com',
      phone: '555-1234',
      billing_address: '123 Farm Rd',
      city: 'Robinson',
      state: 'IL',
      zip: '62454',
      payment_terms: 'Net 30',
    },
    transactions: [makeTransaction()],
    aging: {
      current_cents: 50000,
      days_30_cents: 0,
      days_60_cents: 0,
      days_90_cents: 0,
      over_120_cents: 0,
    },
    outstanding_balance_cents: 50000,
    open_credit_cents: 0,
    net_account_position_cents: 50000,
    prepay_available_cents: 0,
    amount_due_cents: 50000,
    held_for_orders: [],
    held_for_orders_cents: 0,
    as_of_date: '2026-03-15',
    mode: 'summary',
    // The gate refuses aging that does not add up to the open total (Sol round 4 MED 2): follow an overridden total.
    ...(overrides.outstanding_balance_cents != null && !overrides.aging ? { aging: {
      current_cents: overrides.outstanding_balance_cents, days_30_cents: 0, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0,
    } } : {}),
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────

describe('generateStatementPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 300 };
  });

  it('returns a jsPDF document for summary mode', async () => {
    const doc = await generateStatementPdf(makeStatementData({ mode: 'summary' }));
    expect(doc).toBe(mockDoc);
  });

  it('returns a jsPDF document for detailed mode', async () => {
    const doc = await generateStatementPdf(makeStatementData({ mode: 'detailed' }));
    expect(doc).toBe(mockDoc);
  });

  const printed = () => mockDoc.text.mock.calls.map(([value]) => value).flat();

  it('renders the Statement of Account title and the company name', async () => {
    await generateStatementPdf(makeStatementData());
    expect(printed()).toContain('Statement of Account');
    expect(printed()).toContain('Crop RX Solutions');
  });

  it('prints the company details saved in Settings', async () => {
    companyInfo.load.mockResolvedValueOnce({ name: 'Test Ag Co', phone: '555-0199', email: 'office@testag.test', address: '1 Main St, Town, IL' });
    await generateStatementPdf(makeStatementData());
    expect(printed()).toContain('Test Ag Co');
    expect(printed()).toContain('1 Main St, Town, IL');
    expect(printed()).toContain('555-0199');
    expect(printed()).not.toContain('Crop RX Solutions');
  });

  it('renders customer name', async () => {
    await generateStatementPdf(makeStatementData());
    expect(printed()).toContain('SMITH FARM');
    expect(printed()).toContain('Smith Farm');
  });

  it('handles empty transactions', async () => {
    const doc = await generateStatementPdf(makeStatementData({ transactions: [] }));
    expect(doc).toBe(mockDoc);
  });

  // Every table cell handed to autoTable (the mock draws nothing), as text.
  const tableCells = () => vi.mocked(autoTable).mock.calls
    .flatMap(([, opts]) => ((opts as { body?: unknown[][] }).body ?? []).flat())
    .map((c) => (c && typeof c === 'object' ? String((c as { content?: unknown }).content ?? '') : String(c)));

  it.each(['summary', 'detailed'] as const)('%s: a linked finance charge prints as an information line; Net Due stays the balance', async (mode) => {
    vi.mocked(autoTable).mockClear();
    await generateStatementPdf(makeStatementData({
      mode,
      transactions: [makeTransaction({
        balance_cents: 50000,
        finance_charge_cents: 1500,
        net_due_cents: 50000,
      })],
    }));
    const cells = tableCells();
    expect(cells).toContain('Finance charges (not included in Net Due)');
    expect(cells).toContain('$15.00');
    expect(cells).toContain('$500.00');
    expect([...cells, ...printed()].join(' ')).not.toContain('$515.00');
  });

  it('labels open invoices, credit memos and the Balance separately', async () => {
    await generateStatementPdf(makeStatementData({
      outstanding_balance_cents: 50000,
      open_credit_cents: 12500,
      net_account_position_cents: 37500,
      amount_due_cents: 37500,
    }));
    const labels = printed();
    expect(labels).toContain('Balance');
    expect(labels).toContain('$375.00');
    expect(labels).toContain('After -$125.00 unapplied credit memos');
    expect(labels).toContain('Total open $500.00 \u00b7 Less credit memos -$125.00');
    expect(labels).not.toContain('BALANCE DUE');
    expect(labels).not.toContain('Net Account Position:');
  });

  describe('available prepayment (#3629)', () => {
    // $100.01 owed, no memos, $25.02 prepay -> $74.99 due
    const prepayStatement = (mode: 'summary' | 'detailed') =>
      makeStatementData({
        mode,
        outstanding_balance_cents: 10001,
        open_credit_cents: 0,
        net_account_position_cents: 10001,
        prepay_available_cents: 2502,
        amount_due_cents: 7499,
        transactions: [makeTransaction({ total_amount_cents: 10001, balance_cents: 10001, net_due_cents: 10001 })],
      } as unknown as Partial<DetailedStatementData>);

    it.each(['summary', 'detailed'] as const)('%s: header and stub show the prepayment and the $74.99 balance', async (mode) => {
      await generateStatementPdf(prepayStatement(mode));
      const texts = printed();
      expect(texts).toContain('After -$25.02 available prepayment');
      expect(texts).toContain('$74.99');
      expect(texts).toContain('Total open $100.01 \u00b7 Less available prepayment -$25.02');
      expect(texts).toContain('PLEASE MAIL WITH PAYMENT TO');
    });

    it('prepayment larger than the invoices: no payment line, stub says credits and prepayment cover it', async () => {
      await generateStatementPdf(makeStatementData({
        outstanding_balance_cents: 10000,
        open_credit_cents: 0,
        net_account_position_cents: 10000,
        prepay_available_cents: 15000,
        amount_due_cents: -5000,
        transactions: [makeTransaction({ total_amount_cents: 10000, balance_cents: 10000, net_due_cents: 10000 })],
      } as unknown as Partial<DetailedStatementData>));
      const texts = printed();
      expect(texts).toContain('After -$150.00 available prepayment');
      expect(texts).toContain('-$50.00');
      expect(texts).not.toContain('Amount Paid');
      expect(texts).toContain('Credits and prepayment cover open invoices.');
    });

    it('no prepayment: prints no prepayment line anywhere', async () => {
      await generateStatementPdf(makeStatementData({
        prepay_available_cents: 0,
        amount_due_cents: 50000,
      } as unknown as Partial<DetailedStatementData>));
      const texts = printed();
      expect(texts.filter((t) => /prepay/i.test(String(t)))).toEqual([]);
      expect(texts).toContain('$500.00');
    });

    it('missing prepayment figure fails closed instead of printing $0.00', async () => {
      await expect(
        generateStatementPdf(makeStatementData({ prepay_available_cents: undefined, amount_due_cents: undefined } as unknown as Partial<DetailedStatementData>)),
      ).rejects.toThrow(
        /balance disclosure is not ready/,
      );
    });
  });

  it('handles transactions with shares', async () => {
    const share: InvoiceShare = {
      id: 'share-1',
      invoice_id: 'inv-1',
      customer_id: 'cust-2',
      customer_name: 'Jones Farm',
      split_percentage: 50,
      acres: 50,
      amount_cents: 25000,
      is_primary: false,
      sort_order: 0,
      price_per_acre_cents: 500,
      pricing_note: '50/50 split',
      created_at: '',
    };
    const doc = await generateStatementPdf(makeStatementData({
      mode: 'detailed',
      transactions: [makeTransaction({ shares: [share] })],
    }));
    expect(doc).toBe(mockDoc);
  });

  it('handles customer with null optional fields', async () => {
    const doc = await generateStatementPdf(makeStatementData({
      customer: {
        id: 'cust-1',
        farm_name: 'Minimal Farm',
        contact_name: null,
        account_number: null,
        email: null,
        phone: null,
        billing_address: null,
        city: null,
        state: null,
        zip: null,
        payment_terms: null,
      },
    }));
    expect(doc).toBe(mockDoc);
  });

  it('handles aging with all buckets populated', async () => {
    const doc = await generateStatementPdf(makeStatementData({
      aging: {
        current_cents: 10000,
        days_30_cents: 20000,
        days_60_cents: 15000,
        days_90_cents: 5000,
        over_120_cents: 2000,
      },
      outstanding_balance_cents: 52000,
      open_credit_cents: 0,
      prepay_available_cents: 0,
      net_account_position_cents: 52000,
      amount_due_cents: 52000,
    }));
    expect(doc).toBe(mockDoc);
  });

  it('respects statement options', async () => {
    const doc = await generateStatementPdf(
      makeStatementData({ mode: 'detailed' }),
      { mode: 'summary', as_of_date: '2026-03-15' },
    );
    expect(doc).toBe(mockDoc);
  });
});

describe('downloadStatementPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 300 };
  });

  it('calls doc.save', async () => {
    await downloadStatementPdf(makeStatementData());
    expect(mockDoc.save).toHaveBeenCalledTimes(1);
  });
});
