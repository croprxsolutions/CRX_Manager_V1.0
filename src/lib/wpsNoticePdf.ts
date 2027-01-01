/**
 * WPS Pre-Application Notice PDF (deep-dive H1 B3).
 *
 * 40 CFR 170 requires a commercial applicator's employer to provide the farm
 * operator, before or at application, with: location/description of the treated
 * area, date and time of application, product name, EPA registration number,
 * active ingredients, REI, and whether posting/oral notification is required.
 * This generates that notice from a CRX job. REI and PHI print from
 * products.rei_hours / phi_days when entered (else "see product label"). Data
 * CRX does NOT store — active ingredient(s) and the specific oral/posting
 * requirement — is directed to each product label by an explicit callout, so the
 * document does not present itself as a complete standalone notice (Codex 2026-06-13).
 *
 * Follows the dynamic-import + pdfTheme pattern of the other PDF generators (e.g. deliveryPdf.ts).
 */
import { CRX_GREEN, CHARCOAL, GRAY, ALT_ROW_BG, type JsPDFWithAutoTable } from './pdfTheme';
import { companyFooterThanks, type CompanyInfo } from './companyInfo';
import { loadCompanyInfoForPdf } from './companyInfoForPdf';

/** Footer rule + company line (drawn on every page at the end). */
function drawFooter(doc: JsPDFWithAutoTable, margin: number, company: CompanyInfo) {
  const pageW = doc.internal.pageSize.getWidth();
  const footerY = doc.internal.pageSize.getHeight() - 30;
  doc.setDrawColor(200, 200, 200);
  doc.line(margin, footerY, pageW - margin, footerY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(160, 160, 160);
  doc.text(doc.splitTextToSize(companyFooterThanks(company), pageW - margin * 2).slice(0, 2), pageW / 2, footerY + 12, { align: 'center' });
}

export interface WpsNoticeField {
  field_name: string;
  county: string | null;
  state: string | null;
  acres: number;
}

export interface WpsNoticeProduct {
  product_name: string;
  epa_registration: string | null;
  signal_word: string | null;
  rei_hours: number | null;
  phi_days: number | null;
  rate_per_acre: number | null;
  rate_unit: string | null;
}

/** One farm's copy of the notice. It holds only the fields that farm owns or pays for. */
export interface WpsNoticeFarm {
  farm_name: string;
  fields: WpsNoticeField[];
}

export interface WpsNoticeData {
  job_number: string;
  /** One file each, so a farm's copy never shows another farm's fields, also when somebody forwards it. */
  farms: WpsNoticeFarm[];
  application_date: string; // YYYY-MM-DD
  scheduled_time: string | null;
  applicator_name: string | null;
  products: WpsNoticeProduct[];
}

export async function generateWpsNoticePdf(data: WpsNoticeData, filename?: string): Promise<void> {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const company = await loadCompanyInfoForPdf();

  const margin = 40;
  // All of them are drawn before the first one is saved, so a fault never leaves half a set.
  const copies = data.farms.map((farm, i) => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
    drawCopy({ doc, autoTable, company, margin }, data, farm);
    // ── Footer on every page ─────────────────────────────────────────────────
    const pageCount = doc.getNumberOfPages();
    for (let page = 1; page <= pageCount; page++) {
      doc.setPage(page);
      drawFooter(doc, margin, company);
    }
    // The number keeps two farms with one name apart.
    const whose = data.farms.length > 1 ? `-${i + 1}-${farm.farm_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'farm'}` : '';
    return { doc, name: filename || `wps-notice-${data.job_number}${whose}.pdf` };
  });
  for (const { doc, name } of copies) {
    // One frame apart, as the invoice batch does, so the browser takes each download.
    if (name !== copies[0].name) await new Promise((resolve) => { requestAnimationFrame(resolve); });
    doc.save(name);
  }
}

interface WpsSheet { doc: JsPDFWithAutoTable; autoTable: typeof import('jspdf-autotable').default; company: CompanyInfo; margin: number }

/** Draws one farm's copy, from the top of the current page. */
function drawCopy({ doc, autoTable, company, margin }: WpsSheet, data: WpsNoticeData, farm: WpsNoticeFarm) {
  const pageW = doc.internal.pageSize.getWidth();
  let y = margin;

  // ── Header band ────────────────────────────────────────────────────────────
  doc.setFillColor(...CRX_GREEN);
  doc.rect(0, 0, pageW, 50, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(255, 255, 255);
  doc.text('WPS PRE-APPLICATION NOTICE', margin, 32);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('Worker Protection Standard — 40 CFR Part 170', pageW - margin, 32, { align: 'right' });
  y = 70;

  // ── Operator / application info ────────────────────────────────────────────
  doc.setTextColor(...CHARCOAL);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const toLines = doc.splitTextToSize(`To the agricultural employer / operator: ${farm.farm_name}`, pageW - margin * 2);
  doc.text(toLines, margin, y);
  y += 14 * toLines.length + 2;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...GRAY);
  const dateStr = new Date(data.application_date + 'T00:00:00').toLocaleDateString();
  const fromLines = doc.splitTextToSize(`From: ${company.name} (commercial applicator)`, pageW - margin * 2);
  doc.text(fromLines, margin, y);
  y += 14 * fromLines.length;
  doc.text(
    `Application date: ${dateStr}${data.scheduled_time ? `   ·   Scheduled time: ${data.scheduled_time}` : ''}${data.applicator_name ? `   ·   Applicator: ${data.applicator_name}` : ''}   ·   Job: ${data.job_number}`,
    margin,
    y,
  );
  y += 22;

  // Keep a heading and the first row of what follows it on the same page.
  const ensureRoom = (needed: number) => {
    if (y + needed > doc.internal.pageSize.getHeight() - 60) {
      doc.addPage();
      y = margin;
    }
  };

  // ── Treated areas ──────────────────────────────────────────────────────────
  ensureRoom(60);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...CHARCOAL);
  doc.text('Treated Area(s)', margin, y);
  y += 8;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    head: [['Field', 'County', 'State', 'Acres']],
    body: farm.fields.map((f) => [
      f.field_name,
      f.county || '—',
      f.state || '—',
      f.acres ? f.acres.toLocaleString() : '—',
    ]),
    styles: { fontSize: 9, cellPadding: 4 },
    headStyles: { fillColor: CRX_GREEN, textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: ALT_ROW_BG },
  });
  y = doc.lastAutoTable.finalY + 20;

  // ── Products ───────────────────────────────────────────────────────────────
  ensureRoom(60);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...CHARCOAL);
  doc.text('Product(s) Applied', margin, y);
  y += 8;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    head: [['Product', 'EPA Reg. No.', 'Signal Word', 'Rate', 'REI', 'PHI']],
    body: data.products.map((p) => [
      p.product_name,
      p.epa_registration || 'see label',
      p.signal_word || '—',
      p.rate_per_acre ? `${p.rate_per_acre} ${p.rate_unit || ''}/ac`.trim() : '—',
      p.rei_hours != null ? `${p.rei_hours} hours` : 'see product label',
      p.phi_days != null ? `${p.phi_days} days` : 'see product label',
    ]),
    styles: { fontSize: 9, cellPadding: 4 },
    headStyles: { fillColor: CRX_GREEN, textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: ALT_ROW_BG },
  });
  y = doc.lastAutoTable.finalY + 16;

  // ── Active ingredients & posting requirement (mandatory content on the label) ──
  // CRX does not store per-product active ingredients or the specific oral/posting
  // requirement, so the notice cannot reproduce them — direct the reader to the
  // label explicitly rather than implying completeness (Codex 2026-06-13 finding 1).
  ensureRoom(56);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...CHARCOAL);
  doc.text('Active ingredients & posting requirement — on each product label', margin, y);
  y += 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...GRAY);
  const labelNote =
    'The active ingredient(s) for each product, and whether oral notification, posting of the treated ' +
    'area, or both is required, are specified on the product label. Display this notice together with — ' +
    'or with reference to — the labeling for every product applied (40 CFR 170.409). This notice does not ' +
    'reproduce the full label and is not a substitute for it.';
  const labelLines = doc.splitTextToSize(labelNote, pageW - margin * 2);
  if (y + labelLines.length * 11 > doc.internal.pageSize.getHeight() - 60) {
    doc.addPage();
    y = margin;
  }
  doc.text(labelLines, margin, y);
  y += labelLines.length * 11 + 18;

  // ── Required notices ───────────────────────────────────────────────────────
  const notices = [
    'Keep workers and other persons OUT of the treated area during application and until the restricted-entry interval (REI) for each product has expired.',
    'Oral notification and/or posting of the treated area is required as specified on each product label (40 CFR 170.409). Where the label requires both, do both.',
    'Display this information at your central posting location and retain it for at least 30 days after the end of the last REI (40 CFR 170.311).',
    'Refer to each product label for the full list of active ingredients, first-aid measures, and personal protective equipment requirements.',
  ];
  ensureRoom(60);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...CHARCOAL);
  doc.text('Required Notices', margin, y);
  y += 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...GRAY);
  for (const n of notices) {
    const lines = doc.splitTextToSize(`•  ${n}`, pageW - margin * 2);
    // Page-break guard: keep each bullet whole
    if (y + lines.length * 11 > doc.internal.pageSize.getHeight() - 60) {
      doc.addPage();
      y = margin;
    }
    doc.text(lines, margin, y);
    y += lines.length * 11 + 4;
  }
}
