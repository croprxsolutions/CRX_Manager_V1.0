/** The season summary drawn with the real PDF library: what lands on the page, and where. */
import { describe, it, expect, vi } from 'vitest';
import type { YearEndSummaryData } from '../types';
import { DEFAULT_COMPANY_INFO } from './companyInfo';

vi.mock('./companyInfoForPdf', () => ({ loadCompanyInfoForPdf: () => Promise.resolve(DEFAULT_COMPANY_INFO) }));

import { generateYearEndSummaryPdf } from './yearEndSummaryPdf';

const summary = (invoiceCount: number, opening: number): YearEndSummaryData => ({
  customer: {
    id: 'c', farm_name: 'Test Farm', contact_name: null, account_number: null, email: null, phone: null,
    billing_address: null, city: null, state: null, zip: null, assigned_tier: 1, payment_terms: null,
  },
  season: 2027, season_start: '2026-10-01', season_end: '2027-09-30',
  financial: { total_invoiced_cents: 123456789, total_paid_cents: 0, prepay_applied_cents: 0, outstanding_balance_cents: 123456789, opening_balance_cents: opening, invoice_count: invoiceCount },
  product_usage: [{
    category: 'Herbicide', product_name: 'Test Product', epa_registration: null, total_quantity: 1, unit_size: 'Gal', avg_rate_per_acre: 1,
    rate_unit: 'Pt', total_acres_treated: 1, total_cost_cents: 1, total_applied: 1, total_applied_unit: 'Pt', total_applied_gl_lb: 1, gl_lb_unit: 'GL',
    is_application_fee: false,
  }],
  acreage: { total_acres: 1, by_crop: [] },
  invoices: Array.from({ length: invoiceCount }, (_, i) => ({
    invoice_number: `INV-${i + 1}`, invoice_date: '2027-01-02', invoice_type: 'field_application', field_names: null,
    total_acres: 1, crop_type: null, total_amount_cents: 1, balance_cents: 1, status: 'posted',
  })),
  shares: [], prior_season: null,
});

interface Printed { page: number; text: string; left: number; right: number; y: number }

/** Every single-line string on the pages, with the space it takes. */
async function printed(invoiceCount: number, opening = 0): Promise<{ pages: number; items: Printed[] }> {
  const items: Printed[] = [];
  const doc = await generateYearEndSummaryPdf(summary(invoiceCount, opening));
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    const stream = (doc.internal as unknown as { pages: string[][] }).pages[page].join('\n');
    for (const block of stream.split('BT').slice(1)) {
      const size = Number(/\/F\d+ ([\d.]+) Tf/.exec(block)?.[1]);
      const at = /([\d.]+) ([\d.]+) Td/.exec(block);
      const text = /\((.*)\) Tj/.exec(block)?.[1];
      if (!at || text === undefined) continue;
      const bold = /\/F2 /.test(block);
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      items.push({ page, text, left: Number(at[1]), right: Number(at[1]) + doc.getTextWidth(text), y: Number(at[2]) });
    }
  }
  return { pages, items };
}

describe('season summary on paper', () => {
  it('prints the footer once on every page', async () => {
    const { pages, items } = await printed(80);
    expect(pages).toBeGreaterThan(1);
    const footers = items.filter((i) => i.text.includes('Season Summary generated'));
    expect(footers.map((f) => f.page)).toEqual(Array.from({ length: pages }, (_, i) => i + 1));
    footers.forEach((f) => expect(f.text).toContain(`Page ${f.page} of ${pages}`));
  });

  it('keeps the balance label clear of a large balance', async () => {
    const { items } = await printed(1);
    const label = items.find((i) => i.text === 'Balance due:')!;
    const sameLine = items.filter((i) => i !== label && i.page === label.page && Math.abs(i.y - label.y) < 1);
    expect(sameLine.map((i) => i.text)).toEqual(['$1,234,567.89']);
    expect(sameLine[0].left).toBeGreaterThan(label.right);
  });

  it.each([0, 100000])('keeps the totals together above the footer however many invoices there are (opening balance %i)', async (opening) => {
    for (let count = 1; count <= 60; count += 1) {
      const { items } = await printed(count, opening);
      const totals = items.filter((i) => ['Opening Balance:', 'Total Invoiced:', 'Balance due:'].includes(i.text));
      expect(totals).toHaveLength(opening > 0 ? 3 : 2);
      expect(new Set(totals.map((i) => i.page)).size).toBe(1);
      totals.forEach((i) => expect(i.y).toBeGreaterThan(30));
    }
  });
});
