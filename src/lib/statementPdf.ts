/**
 * statementPdf.ts — the customer Statement of Account PDF (Chem Man style, T2.1; approved canvas 15 Dec).
 *
 * Two layouts on US Letter:
 *   1. Condensed (mode 'summary') — one block per open invoice: the invoice, its payments/credits, its Net Due.
 *   2. Full (mode 'detailed') — the same blocks plus each invoice's products, price per acre and grower shares.
 *
 * Both end with a totals box and a tear-off remittance stub (4-bucket aging) on the last page. Every page after
 * the first repeats "<company> – for <farm>", "n of N" and the column header. Figures come from
 * getStatementAccountPosition, which refuses a payload whose invoice activity does not add up.
 */

import type {
  DetailedStatementActivity,
  DetailedStatementData,
  DetailedStatementTransaction,
  StatementOptions,
} from '../types';
import type { JsPDFWithAutoTable } from './pdfTheme';
import type { autoTable as autoTableFn, CellDef, CellHookData, RowInput, UserOptions } from 'jspdf-autotable';
import { COMPANY_PHONE, COMPANY_REMIT_ADDRESS, COMPANY_WEBSITE, type CompanyInfo } from './companyInfo';
import { loadCompanyInfoForPdf } from './companyInfoForPdf';
import { loadLogoDrawer, type LogoDrawer } from './pdfBrand';
import { formatExactCents } from './money';
import { getStatementAccountPosition, statementAging4 } from './statementBalance';

// Money is printed from exact integer cents (no floating-point division). A negative prints "-$3,000.00": the
// built-in PDF font has no U+2212 minus (jsPDF garbles the whole line), and the invoice PDF uses "-$" too.
const exactMoney = (cents: number): string => formatExactCents(BigInt(cents));
/** A reduction printed as a negative; zero stays "$0.00". */
const less = (cents: number): string => exactMoney(cents === 0 ? 0 : -cents);

// ── Layout (canvas px x 0.75 = points) ───────────────────────────────────

type RGB = [number, number, number];
const INK: RGB = [31, 31, 31];
const MUTED: RGB = [58, 58, 58];
const HEAD_BG: RGB = [236, 236, 236];
const INVOICE_BG: RGB = [239, 239, 239];
const ACTIVITY_BG: RGB = [247, 247, 247];
const BALANCE_BG: RGB = [227, 242, 232];
const RULE_DARK: RGB = [58, 58, 58];
const RULE_MID: RGB = [154, 154, 154];
const RULE_LIGHT: RGB = [220, 220, 220];
const RULE_PAGE: RGB = [200, 200, 200];

const M = 30; // side margin
const BOTTOM = 33;
const GRID_TOP_CONT = 42; // the column header on pages after the first
const HEAD_H = 24;
const CONT_TOP = GRID_TOP_CONT + HEAD_H;
const RIGHT_COL_W = 170;
const COL_W = [69, 52.5, 0, 34.5, 69]; // Transaction, Date, Description (auto), Days aged, Amount
const PAD = { top: 3.75, bottom: 3.75, left: 4.5, right: 4.5 };

const KIND_LABEL: Record<DetailedStatementActivity['kind'], string> = {
  payment: 'Payment',
  prepay: 'Prepay',
  credit: 'Credit',
  write_off: 'Write-off',
  discount: 'Discount',
  returned_check: 'Returned',
};

const fmtNum = (n: number, decimals = 2) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(n);
/** Quantities and rates: two decimals, up to four when the value needs them (0.0625 GAL stays exact). */
const fmtQty = (n: number) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);

const fmtDate = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });

type Position = ReturnType<typeof getStatementAccountPosition>;
type Ctx = {
  doc: JsPDFWithAutoTable;
  autoTable: typeof autoTableFn;
  data: DetailedStatementData;
  pos: Position;
  asOfDate: string;
  showShares: boolean;
  pageW: number;
  pageH: number;
  /** Pages whose column header is already drawn. */
  headed: Set<number>;
  /** The invoice being drawn and the last page it reached, so a page break can say it continues. The page is null
   *  until its first row is drawn: a block moved whole to the next page is not "continued". */
  continuing: { tx: DetailedStatementTransaction; page: number | null } | null;
};

const pageNo = (doc: JsPDFWithAutoTable) => doc.getCurrentPageInfo().pageNumber;

/** Shrinks the font until the text fits, never below 5pt. */
function fitFont(doc: JsPDFWithAutoTable, text: string, maxW: number, size: number) {
  doc.setFontSize(size);
  while (size > 5 && doc.getTextWidth(text) > maxW) doc.setFontSize((size -= 0.25));
}

/** One line, cut with "..." when it is wider than maxW at the current font. */
function oneLine(doc: JsPDFWithAutoTable, text: string, maxW: number): string {
  const lines = doc.splitTextToSize(text, maxW) as string[];
  return lines.length > 1 ? `${lines[0].replace(/\s*\S{0,3}$/, '')}...` : lines[0] ?? '';
}

// ── Main Generator ──────────────────────────────────────────────────────

/** The mailing block, upper case: contact, farm name (at most 3 lines, a longer one is cut visibly with "..."; the
 *  stub still prints it whole), every wrapped billing-address line, then city/state/zip. */
function customerBlockLayout(doc: JsPDFWithAutoTable, c: DetailedStatementData['customer']): string[] {
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.25);
  const allFarmLines = doc.splitTextToSize(c.farm_name.toUpperCase(), 260) as string[];
  const farmLines = allFarmLines.slice(0, 3);
  if (allFarmLines.length > 3) farmLines[2] = `${farmLines[2].replace(/\s*\S{0,3}$/, '')}...`;
  const addrLines = c.billing_address ? (doc.splitTextToSize(c.billing_address.toUpperCase(), 260) as string[]) : [];
  const cityLine = [c.city, [c.state, c.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ').toUpperCase();
  return [...(c.contact_name ? [c.contact_name.toUpperCase()] : []), ...farmLines, ...addrLines, ...(cityLine ? [cityLine] : [])];
}

export async function generateStatementPdf(
  data: DetailedStatementData,
  options?: StatementOptions,
) {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const company = await loadCompanyInfoForPdf();

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
  const mode = options?.mode ?? data.mode ?? 'summary';
  const ctx: Ctx = {
    doc,
    autoTable,
    data,
    pos: getStatementAccountPosition(data),
    asOfDate: options?.as_of_date ?? data.as_of_date,
    showShares: options?.show_shares ?? true,
    pageW: doc.internal.pageSize.getWidth(),
    pageH: doc.internal.pageSize.getHeight(),
    headed: new Set(),
    continuing: null,
  };
  const drawLogo = await loadLogoDrawer(doc);

  let y = drawFirstPageHeader(ctx, company, drawLogo);
  drawGridHead(ctx, y);
  y += HEAD_H;
  for (const tx of data.transactions) {
    y = mode === 'detailed' ? drawFullInvoice(ctx, tx, y) : drawCondensedInvoice(ctx, tx, y);
  }
  // The totals box and the stub share the last page (about 60pt of totals above the stub).
  if (y + 9 + 60 + stubHeight(ctx) > ctx.pageH - BOTTOM) {
    doc.addPage();
    y = GRID_TOP_CONT;
  }
  y = drawTotalsBox(ctx, y + 9);
  drawRemittanceStub(ctx, y);
  drawPageHeaders(ctx, company.name);
  return doc;
}

// ── Page 1 header and later page headers ────────────────────────────────

/** Company block, title and logo, account box with the Balance, then the mailing block. Returns where the grid starts. */
function drawFirstPageHeader(ctx: Ctx, company: CompanyInfo, drawLogo: LogoDrawer): number {
  const { doc, data, pos, pageW } = ctx;
  const c = data.customer;
  doc.setTextColor(...INK);

  // Left: the Settings company name, address and phone.
  doc.setFont('helvetica', 'bold');
  fitFont(doc, company.name, 165, 8.6);
  doc.text(company.name, M, 45);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.9);
  const companyLines = [...(doc.splitTextToSize(company.address, 165) as string[]).slice(0, 3), company.phone];
  doc.text(companyLines, M, 56);

  // Centre: title and logo.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.25);
  doc.text('Statement of Account', pageW / 2, 38, { align: 'center' });
  drawLogo(pageW / 2 - 71.25, 44, 142.5);

  // Right: Date / Acct Nbr / Terms, then the Balance box.
  const rx = pageW - M - RIGHT_COL_W;
  const rows: Array<[string, string]> = [['Date', fmtDate(ctx.asOfDate)], ['Acct Nbr', c.account_number ?? ''], ['Terms', c.payment_terms ?? '']];
  doc.setFontSize(7.5);
  rows.forEach(([label, value], i) => {
    doc.setFont('helvetica', 'bold');
    doc.text(label, rx, 44 + i * 10);
    doc.setFont('helvetica', 'normal');
    doc.text(oneLine(doc, value, RIGHT_COL_W - 50), rx + 50, 44 + i * 10);
  });
  drawBalanceBox(doc, rx, 69, RIGHT_COL_W, pos.netAccountPositionCents);
  const after = [
    pos.openCreditCents > 0 ? `${less(pos.openCreditCents)} unapplied credit memos` : '',
    pos.availablePrepayCents > 0 ? `${less(pos.availablePrepayCents)} available prepayment` : '',
  ].filter(Boolean);
  let rightBottom = 92;
  if (after.length) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    const noteLines = doc.splitTextToSize(`After ${after.join(' and ')}`, RIGHT_COL_W) as string[];
    noteLines.forEach((line, i) => doc.text(line, pageW - M, 97 + i * 9, { align: 'right' }));
    rightBottom = 97 + noteLines.length * 9;
  }

  // The mailing block, placed for a window envelope.
  doc.setTextColor(...INK);
  const mailing = customerBlockLayout(doc, c);
  const mailingTop = Math.max(122, rightBottom + 12);
  doc.text(mailing, M + 39, mailingTop);
  return mailingTop + (mailing.length - 1) * 11.5 + 14;
}

/** The green Balance box: label left, figure right, the figure shrunk to fit so the two never overprint. */
function drawBalanceBox(doc: JsPDFWithAutoTable, x: number, top: number, w: number, cents: number) {
  doc.setFillColor(...BALANCE_BG);
  doc.rect(x, top, w, 19, 'F');
  doc.setDrawColor(...INK);
  doc.setLineWidth(1.1);
  doc.line(x, top, x + w, top);
  doc.line(x, top + 19, x + w, top + 19);
  doc.setLineWidth(0.2);
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.75);
  doc.text('Balance', x + 4.5, top + 13.5);
  const labelW = doc.getTextWidth('Balance');
  const figure = exactMoney(cents);
  fitFont(doc, figure, w - labelW - 17, 11.25);
  doc.text(figure, x + w - 4.5, top + 13.5, { align: 'right' });
}

/** "n of N" on page 1; "<company> – for <farm>" and "n of N" over a rule on every later page. */
function drawPageHeaders(ctx: Ctx, companyName: string) {
  const { doc, pageW, data } = ctx;
  const total = doc.getNumberOfPages();
  for (let page = 1; page <= total; page++) {
    doc.setPage(page);
    const label = `${page} of ${total}`;
    doc.setTextColor(...INK);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(label, pageW - M, page === 1 ? 31 : 32, { align: 'right' });
    if (page === 1) continue;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.9);
    doc.text(oneLine(doc, `${companyName} \u2013 for ${data.customer.farm_name}`, pageW - M * 2 - 50), M, 32);
    doc.setDrawColor(...RULE_PAGE);
    doc.line(M, 36, pageW - M, 36);
  }
}

// ── The invoice grid ────────────────────────────────────────────────────

function drawGridHead(ctx: Ctx, top: number) {
  const { doc, pageW } = ctx;
  ctx.headed.add(pageNo(doc));
  doc.setFillColor(...HEAD_BG);
  doc.rect(M, top, pageW - M * 2, HEAD_H, 'F');
  doc.setDrawColor(...RULE_MID);
  doc.setLineWidth(1.1);
  doc.line(M, top + HEAD_H, pageW - M, top + HEAD_H);
  doc.setLineWidth(0.2);
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.9);
  const amountRight = pageW - M - PAD.right;
  const daysCenter = pageW - M - COL_W[4] - COL_W[3] / 2;
  doc.text('Transaction', M + PAD.left, top + 15);
  doc.text('Date', M + COL_W[0] + PAD.left, top + 15);
  doc.text('Description', M + COL_W[0] + COL_W[1] + PAD.left, top + 15);
  doc.text(['Days', 'aged'], daysCenter, top + 10, { align: 'center' });
  doc.text('Amount', amountRight, top + 15, { align: 'right' });
}

/** Every table: Letter margins, rows never cut by a page edge, and the column header on each new page. */
function drawTable(ctx: Ctx, y: number, opts: UserOptions): number {
  const { doc } = ctx;
  ctx.autoTable(doc, {
    startY: y,
    theme: 'plain',
    margin: { left: M, right: M, top: CONT_TOP, bottom: BOTTOM },
    rowPageBreak: 'avoid',
    willDrawPage: (d) => {
      const page = pageNo(doc);
      if (!ctx.headed.has(page)) drawGridHead(ctx, GRID_TOP_CONT);
      const from = ctx.continuing?.page;
      if (from != null && page > from && d.cursor) d.cursor.y = drawContinued(ctx, page, d.cursor.y);
    },
    // A column header lines up with its figures.
    didParseCell: (d) => {
      if (d.section === 'head') d.cell.styles.halign = opts.columnStyles?.[d.column.index]?.halign ?? 'left';
    },
    ...opts,
    styles: { font: 'helvetica', fontSize: 8.25, textColor: INK, cellPadding: PAD, ...opts.styles },
  });
  return doc.lastAutoTable.finalY;
}

const GRID_COLUMNS: UserOptions['columnStyles'] = {
  0: { cellWidth: COL_W[0] },
  1: { cellWidth: COL_W[1] },
  2: { cellWidth: 'auto' },
  3: { cellWidth: COL_W[3], halign: 'center' },
  4: { cellWidth: COL_W[4], halign: 'right' },
};

/** The description cell of an invoice row and its bold "Grower:"/"Growers:" label, drawn by growerHooks. */
const growerLabels = new WeakMap<object, string>();

function invoiceRow(tx: DetailedStatementTransaction): RowInput {
  const growers = tx.grower_names?.filter(Boolean) ?? [];
  const label = growers.length > 1 ? 'Growers:' : 'Grower:';
  const fill = { fillColor: INVOICE_BG };
  const description: CellDef = {
    content: [buildShortDescription(tx), ...(growers.length ? [`${label} ${growers.join(' \u00b7 ')}`] : [])].join('\n'),
    styles: { ...fill, fontSize: 7.9 },
  };
  if (growers.length) growerLabels.set(description, label);
  return [
    { content: tx.invoice_number, styles: { ...fill, fontStyle: 'bold' } },
    { content: fmtDate(tx.invoice_date), styles: fill },
    description,
    { content: String(tx.days_aged), styles: fill },
    { content: exactMoney(tx.total_amount_cents), styles: { ...fill, fontStyle: 'bold' } },
  ];
}

/** "Payment received: ACH · ACH-397": the row's reference, unless the description already shows it: ending in
 *  "#<ref>" (a check or returned check, spaces in the number included), being the reference, or, on a credit row,
 *  naming the memo number as a whole word. Never a substring match: an ACH reference "ACH" is not the method label. */
function withReference(a: DetailedStatementActivity): string {
  const norm = (t: string) => t.trim().replace(/\s+/g, ' ');
  const ref = norm(a.reference ?? '').replace(/^#\s*/, '');
  if (!ref) return a.description;
  const desc = norm(a.description);
  const said = desc.endsWith(`#${ref}`) || desc === ref || (a.kind === 'credit' && desc.split(' ').includes(ref));
  return said ? a.description : `${a.description} \u00b7 ${ref}`;
}

/** The invoice's activity rows (summary rows have no date) and its Net Due. */
function closingRows(tx: DetailedStatementTransaction): RowInput[] {
  const rowStyle = { fillColor: ACTIVITY_BG, lineWidth: { top: 0.75 }, lineColor: RULE_LIGHT };
  const activity: RowInput[] = tx.activity.map((a) => [
    { content: KIND_LABEL[a.kind] ?? a.kind, styles: rowStyle },
    { content: a.is_summary || !a.date ? '' : fmtDate(a.date), styles: rowStyle },
    { content: withReference(a), colSpan: 2, styles: rowStyle },
    { content: exactMoney(a.amount_cents), styles: rowStyle },
  ]);
  // A finance charge linked to this invoice is shown for information only; it is not part of its Net Due. A
  // finance-charge invoice (a misc charge, linked to its own finance_charges row) IS the charge: no second line.
  const muted = { ...rowStyle, textColor: MUTED };
  const finance: RowInput[] = tx.finance_charge_cents > 0 && tx.invoice_type !== 'misc_charge' ? [[
    { content: 'FIN', styles: muted },
    { content: '', styles: muted },
    { content: 'Finance charges (not included in Net Due)', colSpan: 2, styles: muted },
    { content: exactMoney(tx.finance_charge_cents), styles: muted },
  ]] : [];
  const netStyle = { fontStyle: 'bold' as const, halign: 'right' as const, lineWidth: { top: 1.1, bottom: 2.25 }, lineColor: RULE_DARK };
  return [...activity, ...finance, [
    { content: `Net Due (${tx.invoice_number}):`, colSpan: 4, styles: netStyle },
    { content: exactMoney(tx.balance_cents), styles: netStyle },
  ]];
}

/** Rows that stay together on one page (moved whole to the next page when they do not fit). */
function drawInvoiceBlock(ctx: Ctx, body: RowInput[], y: number, pageBreak: UserOptions['pageBreak'] = 'avoid'): number {
  const grower = growerHooks(ctx.doc);
  return drawTable(ctx, y, {
    body,
    pageBreak,
    columnStyles: GRID_COLUMNS,
    willDrawCell: grower.willDrawCell,
    didDrawCell: (d) => {
      grower.didDrawCell?.(d);
      // The invoice's first drawn row arms "continues on page n" for the rest of it.
      if (ctx.continuing && ctx.continuing.page == null && d.section === 'body') ctx.continuing.page = pageNo(ctx.doc);
    },
  });
}

/** The grid height of these rows, from each cell's wrapped line count at its column width (colSpan included). */
function blockHeight(ctx: Ctx, rows: RowInput[]): number {
  const widths = COL_W.map((w) => w || ctx.pageW - 2 * M - COL_W.reduce((a, b) => a + b, 0));
  const lineH = ctx.doc.getLineHeightFactor();
  let total = 0;
  for (const row of rows as CellDef[][]) {
    let col = 0;
    let rowH = 0;
    for (const cell of row) {
      const span = cell.colSpan ?? 1;
      const w = widths.slice(col, col + span).reduce((a, b) => a + b, 0) - PAD.left - PAD.right;
      const size = cell.styles?.fontSize ?? 8.25;
      const lines = String(cell.content ?? '').split('\n')
        .reduce((n, part) => n + (ctx.doc.splitTextToSize(part, w, { fontSize: size }) as string[]).length, 0);
      rowH = Math.max(rowH, lines * size * lineH + PAD.top + PAD.bottom);
      col += span;
    }
    total += rowH + 1; // ruled rows: a point of line width each
  }
  return total;
}

/** Condensed: the invoice row, its activity and its Net Due; one longer than a page continues like a Full invoice. */
function drawCondensedInvoice(ctx: Ctx, tx: DetailedStatementTransaction, y: number): number {
  const rows = [invoiceRow(tx), ...closingRows(tx)];
  // A block that cannot fit on one page starts where it is instead of leaving this page empty.
  const tooTall = blockHeight(ctx, rows) > ctx.pageH - CONT_TOP - BOTTOM;
  ctx.continuing = { tx, page: null };
  const end = drawInvoiceBlock(ctx, rows, y, tooTall ? 'auto' : 'avoid');
  ctx.continuing = null;
  return end;
}

/** Draws the grower line's label in bold and the names in the normal font. */
function growerHooks(doc: JsPDFWithAutoTable): Pick<UserOptions, 'willDrawCell' | 'didDrawCell'> {
  let lines: string[] = [];
  return {
    willDrawCell: (d: CellHookData) => {
      if (d.section !== 'body' || !growerLabels.has(d.cell.raw as object)) return;
      lines = d.cell.text;
      d.cell.text = [];
    },
    didDrawCell: (d: CellHookData) => {
      const label = growerLabels.get(d.cell.raw as object);
      if (d.section !== 'body' || !label || !lines.length) return;
      const size = d.cell.styles.fontSize;
      const { x, y } = d.cell.getTextPos();
      const first = lines.findIndex((l) => l.startsWith(`${label} `));
      doc.setFontSize(size);
      lines.forEach((line, i) => {
        const baseline = y + size * 0.85 + i * size * doc.getLineHeightFactor();
        doc.setFont('helvetica', i === first ? 'bold' : 'normal');
        doc.text(i === first ? label : line, x, baseline);
        if (i === first) {
          const labelW = doc.getTextWidth(`${label} `);
          doc.setFont('helvetica', 'normal');
          doc.text(line.slice(label.length + 1), x + labelW, baseline);
        }
      });
      lines = [];
    },
  };
}

// ── Full layout: products, price per acre and shares under each invoice ─

function drawFullInvoice(ctx: Ctx, tx: DetailedStatementTransaction, startY: number): number {
  // Keep the invoice row with the first lines of its product table.
  let y = startY + 90 > ctx.pageH - BOTTOM ? newPage(ctx) : startY;
  y = drawInvoiceBlock(ctx, [invoiceRow(tx)], y);
  // From here a page break notes "continues on page n" and repeats the invoice row (drawTable's willDrawPage).
  ctx.continuing = { tx, page: pageNo(ctx.doc) };
  if (tx.items?.length) y = drawItems(ctx, tx, y + 4);
  const split = splitOf(tx);
  // Grower shares on: this account's own share line and the growers' shares and acres. Off: only this account's
  // own price per acre and total, as for a one-payer invoice.
  y = split && ctx.showShares ? drawShares(ctx, split, drawSplitLine(ctx, tx, split, y)) : drawJobLine(ctx, tx, split, y);
  y = drawInvoiceBlock(ctx, closingRows(tx), y + 2);
  ctx.continuing = null;
  return y;
}

/** At a page break inside a Full invoice: "<invoice> continues on page n" at the foot of the page left, then the
 *  invoice row again, marked "(continued)", at the top of the new page. Returns where the table carries on. */
function drawContinued(ctx: Ctx, page: number, top: number): number {
  const { doc, pageW, pageH } = ctx;
  const tx = ctx.continuing!.tx;
  ctx.continuing!.page = page;
  doc.setPage(page - 1);
  doc.setTextColor(...MUTED);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text(`${tx.invoice_number} continues on page ${page}`, M, pageH - BOTTOM + 11);
  doc.setPage(page);

  const h = 24;
  doc.setFillColor(...INVOICE_BG);
  doc.rect(M, top, pageW - M * 2, h, 'F');
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.25);
  doc.text(tx.invoice_number, M + PAD.left, top + 10);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('(continued)', M + PAD.left, top + 19);
  doc.setFontSize(8.25);
  doc.text(fmtDate(tx.invoice_date), M + COL_W[0] + PAD.left, top + 10);
  const descX = M + COL_W[0] + COL_W[1] + PAD.left;
  const descW = pageW - M * 2 - COL_W[0] - COL_W[1] - COL_W[3] - COL_W[4] - PAD.left - PAD.right;
  doc.setFontSize(7.9);
  doc.text(oneLine(doc, buildShortDescription(tx), descW), descX, top + 10);
  doc.setFontSize(8.25);
  doc.text(String(tx.days_aged), pageW - M - COL_W[4] - COL_W[3] / 2, top + 10, { align: 'center' });
  doc.setFont('helvetica', 'bold');
  doc.text(exactMoney(tx.total_amount_cents), pageW - M - PAD.right, top + 10, { align: 'right' });
  return top + h + 2;
}

function newPage(ctx: Ctx): number {
  ctx.doc.addPage();
  drawGridHead(ctx, GRID_TOP_CONT);
  return CONT_TOP;
}

const ITEM_TABLE = {
  margin: { left: M + 12, right: M, top: CONT_TOP, bottom: BOTTOM },
  styles: { fontSize: 7.5, cellPadding: 2.5 },
  headStyles: { fillColor: HEAD_BG, fontStyle: 'bold' as const, fontSize: 7 },
};

function drawItems(ctx: Ctx, tx: DetailedStatementTransaction, y: number): number {
  if (tx.invoice_type === 'field_application') {
    return drawTable(ctx, y, {
      ...ITEM_TABLE,
      head: [['Product', 'EPA Reg', 'Rate / Acre', 'Total Applied', 'Total Applied GL/LB', 'Unit Price', 'Total Cost']],
      body: tx.items.map((item) => [
        item.product_name,
        item.epa_registration || '',
        item.rate_per_acre != null ? `${fmtQty(item.rate_per_acre)} ${item.rate_unit || ''}` : '',
        item.total_applied != null
          ? `${fmtQty(item.total_applied)} ${item.total_applied_unit || ''}`
          : item.is_application_fee ? `${fmtNum(item.quantity)} AC` : '',
        item.total_applied_gl_lb != null ? `${fmtQty(item.total_applied_gl_lb)} ${item.gl_lb_unit || ''}` : '',
        // Per the line's own (sold) unit.
        `${fmtNum(item.unit_price_cents / 100)}/${item.is_application_fee ? 'AC' : item.unit_size || item.gl_lb_unit || ''}`,
        exactMoney(item.total_cost_cents),
      ]),
      columnStyles: {
        0: { cellWidth: 'auto' },
        1: { cellWidth: 48, fontSize: 7 },
        2: { halign: 'right', cellWidth: 52 },
        3: { halign: 'right', cellWidth: 62 },
        4: { halign: 'right', cellWidth: 60 },
        5: { halign: 'right', cellWidth: 50 },
        6: { halign: 'right', fontStyle: 'bold', cellWidth: 58 },
      },
    });
  }
  if (tx.invoice_type === 'chemical_sale') {
    return drawTable(ctx, y, {
      ...ITEM_TABLE,
      head: [['Chemical', 'EPA Reg', 'Quantity', 'Cost', 'Total']],
      body: tx.items.map((item) => [
        item.product_name,
        item.epa_registration || '',
        `${fmtQty(item.quantity)} ${item.unit_size || item.rate_unit || ''}`,
        exactMoney(item.unit_price_cents),
        exactMoney(item.total_cost_cents),
      ]),
      columnStyles: {
        0: { cellWidth: 'auto' },
        1: { cellWidth: 55, fontSize: 7 },
        2: { halign: 'right', cellWidth: 70 },
        3: { halign: 'right', cellWidth: 70 },
        4: { halign: 'right', fontStyle: 'bold', cellWidth: 65 },
      },
    });
  }
  return drawTable(ctx, y, {
    ...ITEM_TABLE,
    head: [['Description', 'Amount']],
    body: tx.items.map((item) => [item.product_name, exactMoney(item.total_cost_cents)]),
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { halign: 'right', fontStyle: 'bold', cellWidth: 80 } },
  });
}

/** One grower's line of a split job. Another grower's amount is private (the database sends null). */
type ShareRow = { customerId: string | null; name: string; note: string | null; pct: number | null; acres: number | null; cents: number | null };
type Split = { acres: number | null; rows: ShareRow[] };

/** The job this invoice belongs to: the database's job block when present (the current billing flows post one
 *  invoice per grower, each with one 100% share), else an older invoice that carries several shares itself; null
 *  for a single-payer invoice. */
function splitOf(tx: DetailedStatementTransaction): Split | null {
  if (tx.job) {
    return {
      acres: tx.job.acres,
      rows: tx.job.shares.map((s) => ({
        customerId: s.customer_id, name: s.customer_name, note: null, pct: s.share_pct, acres: s.acres, cents: s.amount_cents,
      })),
    };
  }
  if ((tx.shares?.length ?? 0) < 2) return null;
  return {
    acres: tx.total_acres,
    rows: tx.shares.map((s) => ({
      customerId: s.customer_id, name: s.customer_name, note: s.pricing_note, pct: s.split_percentage, acres: s.acres, cents: s.amount_cents,
    })),
  };
}

// By id only: two growers can share a farm name. A share with no customer_id is never this account.
const isThisAccount = (ctx: Ctx, customerId: string | null) => customerId != null && customerId === ctx.data.customer.id;
const mineOf = (ctx: Ctx, split: Split | null) => split?.rows.find((r) => isThisAccount(ctx, r.customerId));

/** Dollars per acre to the cent from exact cents, rounded half up like the database's numeric rounding
 *  ($100.05 over 10 acres is 10.01); '' when there are no acres. Acres are numeric(12,2). */
export function perAcreExact(cents: number | null, acres: number | null): string {
  const hundredths = acres != null ? Math.round(acres * 100) : 0;
  if (cents == null || cents <= 0 || hundredths <= 0) return '';
  const h = BigInt(hundredths);
  return formatExactCents((2n * BigInt(cents) * 100n + h) / (2n * h)).replace('$', '');
}

/** This account's own price per acre: its share's amount over its acres on a split, else the invoice's. */
function ownPerAcre(ctx: Ctx, tx: DetailedStatementTransaction, split: Split | null): string {
  if (tx.invoice_type !== 'field_application') return '';
  const mine = mineOf(ctx, split);
  if (split && mine) return perAcreExact(mine.cents, mine.acres);
  return tx.price_per_acre && tx.price_per_acre > 0 ? fmtNum(tx.price_per_acre) : '';
}

/** One-payer invoice, or a split with Grower shares off: "Price per acre" (this account's own) and "Total". */
function drawJobLine(ctx: Ctx, tx: DetailedStatementTransaction, split: Split | null, y: number): number {
  const perAcre = ownPerAcre(ctx, tx, split);
  return drawTable(ctx, y, {
    margin: ITEM_TABLE.margin,
    body: [['', perAcre ? `Price per acre: ${perAcre}` : '', `Total ${exactMoney(tx.total_amount_cents)}`]],
    styles: { fontSize: 7.5, cellPadding: 2.5 },
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { halign: 'center', cellWidth: 120 }, 2: { halign: 'right', cellWidth: 150 } },
  });
}

/** A split with Grower shares on: "This account: 40.00% · 16.00 acres · $400.02 · Price per acre 25.00" and
 *  "Whole job: 40.00 acres". Never another grower's amount, a job total or a job rate (other growers' pricing is
 *  private). */
function drawSplitLine(ctx: Ctx, tx: DetailedStatementTransaction, split: Split, y: number): number {
  const mine = mineOf(ctx, split);
  const perAcre = ownPerAcre(ctx, tx, split);
  const own = mine ? [
    mine.pct != null ? `${fmtNum(mine.pct)}%` : '',
    mine.acres != null ? `${fmtNum(mine.acres)} acres` : '',
    mine.cents != null ? exactMoney(mine.cents) : '',
    perAcre ? `Price per acre ${perAcre}` : '',
  ].filter(Boolean) : [];
  return drawTable(ctx, y, {
    margin: ITEM_TABLE.margin,
    body: [[own.length ? `This account: ${own.join(' \u00b7 ')}` : '', split.acres ? `Whole job: ${fmtNum(split.acres)} acres` : '']],
    styles: { fontSize: 7.5, cellPadding: 2.5 },
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { halign: 'right', cellWidth: 150 } },
  });
}

/** Grower / Share / Acres: names, shares and acres only (no amounts, no rates). */
function drawShares(ctx: Ctx, split: Split, y: number): number {
  return drawTable(ctx, y, {
    margin: { left: ctx.pageW - M - 330, right: M, top: CONT_TOP, bottom: BOTTOM },
    pageBreak: 'avoid',
    head: [['Grower', 'Share', 'Acres']],
    body: split.rows.map((r) => [
      `${r.name}${isThisAccount(ctx, r.customerId) ? ' (this account)' : ''}${r.note && isThisAccount(ctx, r.customerId) ? `\n${r.note}` : ''}`,
      r.pct != null ? `${fmtNum(r.pct)}%` : '',
      r.acres != null ? fmtNum(r.acres) : '',
    ]),
    styles: { fontSize: 7.5, cellPadding: 2.5 },
    headStyles: { fillColor: HEAD_BG, fontStyle: 'bold', fontSize: 7 },
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { halign: 'right', cellWidth: 60 }, 2: { halign: 'right', cellWidth: 70 } },
  });
}

// ── Totals box and remittance stub (last page) ──────────────────────────

function drawTotalsBox(ctx: Ctx, y: number): number {
  const { pos } = ctx;
  const balanceStyle = { fontStyle: 'bold' as const, fillColor: BALANCE_BG, lineWidth: { top: 1.1, bottom: 1.1 }, lineColor: INK };
  return drawTable(ctx, y, {
    margin: { left: ctx.pageW - M - 225, right: M, top: GRID_TOP_CONT, bottom: BOTTOM },
    pageBreak: 'avoid',
    willDrawPage: undefined, // no column header above the totals alone
    body: [
      [`Open invoices (${ctx.data.transactions.length})`, exactMoney(pos.grossOpenInvoiceCents)],
      ['Unapplied credit memos', less(pos.openCreditCents)],
      ...(pos.availablePrepayCents > 0 ? [['Available prepayment', less(pos.availablePrepayCents)]] : []),
      [{ content: 'Balance', styles: { ...balanceStyle, fontSize: 9.4 } }, { content: exactMoney(pos.netAccountPositionCents), styles: { ...balanceStyle, fontSize: 10.5 } }],
    ],
    styles: { fontSize: 7.5, cellPadding: { top: 1.5, bottom: 1.5, left: 4.5, right: 4.5 } },
    columnStyles: { 0: { cellWidth: 'auto' }, 1: { halign: 'right', cellWidth: 110 } },
  });
}

/** The stub prints the whole farm name, wrapped. */
function stubNameLines(ctx: Ctx): string[] {
  ctx.doc.setFont('helvetica', 'normal');
  ctx.doc.setFontSize(7.9);
  return ctx.doc.splitTextToSize(ctx.data.customer.farm_name, 150) as string[];
}

const stubHeight = (ctx: Ctx) => 120 + (stubNameLines(ctx).length - 1) * 9;

function drawRemittanceStub(ctx: Ctx, currentY: number) {
  // No try/catch: a failure printing the stub's figures must abort the PDF, never print a partial stub.
  const { doc, data, pos, pageW, pageH } = ctx;
  const c = data.customer;
  const owes = pos.netAccountPositionCents > 0;
  const nameLines = stubNameLines(ctx);
  const nameExtra = (nameLines.length - 1) * 9;
  const stubH = stubHeight(ctx);
  // The stub sits at the page bottom; content reaching that zone moves it to a fresh page.
  if (currentY > pageH - BOTTOM - stubH - 10) doc.addPage();
  const top = pageH - BOTTOM - stubH;
  const right = pageW - M;

  // Tear-off line; the payment instruction only when something is owed (otherwise the stub says call first).
  doc.setTextColor(...INK);
  doc.setFontSize(7);
  doc.setDrawColor(...INK);
  doc.setLineDashPattern([3, 2], 0);
  if (owes) {
    const cutText = 'Detach and return this part with your payment';
    const cutX = right - 90 - doc.getTextWidth(cutText) - 6;
    doc.text(cutText, cutX, top + 2.5);
    doc.line(M, top, cutX - 6, top);
    doc.line(right - 90, top, right, top);
  } else {
    doc.line(M, top, right, top);
  }
  doc.setLineDashPattern([], 0);

  const sy = top + 18;
  // Left: remit-to (or call first when credits/prepayment cover the invoices).
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(owes ? 'PLEASE MAIL WITH PAYMENT TO' : 'CONTACT CROP RX BEFORE PAYMENT', M, sy);
  doc.setFontSize(7.9);
  const contact = owes ? COMPANY_REMIT_ADDRESS.split('\n') : [`Phone: ${COMPANY_PHONE}`, `Website: ${COMPANY_WEBSITE}`];
  contact.forEach((line, i) => {
    doc.setFont('helvetica', owes && i === 0 ? 'bold' : 'normal');
    doc.text(line, M, sy + 11 + i * 10);
  });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  if (owes && c.account_number) {
    doc.text(oneLine(doc, `Write account ${c.account_number} on your check.`, 230), M, sy + 48);
  } else if (!owes) {
    doc.setFont('helvetica', 'bold');
    doc.text(pos.availablePrepayCents > 0 ? 'Credits and prepayment cover open invoices.' : 'Credits cover open invoices.', M, sy + 38);
    doc.setFont('helvetica', 'normal');
    doc.text('Call before sending payment.', M, sy + 48);
  }

  // Right: 4-bucket aging and the Amount Paid line.
  drawStubAging(ctx, M + 256, sy);
  if (owes) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.25);
    doc.text('Amount Paid', right - 118, sy + 48, { align: 'right' });
    doc.text('$', right - 110, sy + 48);
    doc.setDrawColor(...INK);
    doc.line(right - 112, sy + 50, right, sy + 50);
  }

  // Account line.
  const lineY = sy + 60;
  doc.setDrawColor(...RULE_MID);
  doc.line(M, lineY, right, lineY);
  const ay = lineY + 11;
  const pair = (label: string, value: string | string[], x: number, valueX: number) => {
    doc.setFont('helvetica', 'bold');
    doc.text(label, x, ay);
    doc.setFont('helvetica', 'normal');
    doc.text(value, valueX, ay);
  };
  doc.setFontSize(7.9);
  doc.setTextColor(...INK);
  pair('Acct Name', nameLines, M, M + 44);
  pair('Acct Nbr', oneLine(doc, c.account_number ?? '', 85), M + 210, M + 246);
  pair('Statement Date', fmtDate(ctx.asOfDate), right - 120, right - 58);

  // What the Balance is made of, and the Balance.
  const by = ay + nameExtra + 10;
  drawBalanceBox(doc, right - 150, by, 150, pos.netAccountPositionCents);
  const parts = [
    `Total open ${exactMoney(pos.grossOpenInvoiceCents)}`,
    ...(pos.openCreditCents > 0 ? [`Less credit memos ${less(pos.openCreditCents)}`] : []),
    ...(pos.availablePrepayCents > 0 ? [`Less available prepayment ${less(pos.availablePrepayCents)}`] : []),
  ];
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...INK);
  const breakdown = parts.join(' \u00b7 ');
  fitFont(doc, breakdown, pageW - M * 2 - 150 - 16, 7.9);
  doc.text(breakdown, right - 150 - 16, by + 13, { align: 'right' });
}

/** "AGING (OPEN INVOICES)": 0–29 / 30–59 / 60–89 / 90+ days and Total open, each figure fitted to its cell. */
function drawStubAging(ctx: Ctx, x: number, sy: number) {
  const { doc, pageW } = ctx;
  const a = statementAging4(ctx.data.aging);
  const cells: Array<[string, number]> = [
    ['0\u201329 days', a.d0_29], ['30\u201359 days', a.d30_59], ['60\u201389 days', a.d60_89], ['90+ days', a.d90_plus], ['Total open', a.total],
  ];
  const w = (pageW - M - x) / cells.length;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.75);
  doc.setTextColor(...INK);
  doc.text('AGING (OPEN INVOICES)', x, sy);
  doc.setDrawColor(...RULE_MID);
  cells.forEach((_, i) => {
    // Text drawing resets the PDF fill colour, so every box is drawn before any label.
    doc.setFillColor(...HEAD_BG);
    doc.rect(x + i * w, sy + 3, w, 12, 'FD');
    doc.rect(x + i * w, sy + 15, w, 12, 'S');
  });
  cells.forEach(([label], i) => {
    const cx = x + i * w;
    doc.setFont('helvetica', 'bold');
    fitFont(doc, label, w - 6, 7.5);
    doc.text(label, cx + w - 3, sy + 12, { align: 'right' });
  });
  cells.forEach(([, cents], i) => {
    doc.setFont('helvetica', i === cells.length - 1 ? 'bold' : 'normal');
    const figure = exactMoney(cents);
    fitFont(doc, figure, w - 6, 7.9);
    doc.text(figure, x + i * w + w - 3, sy + 24, { align: 'right' });
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────

/** "<Crop> – <acres> – <fields>" for a field application; the database description for everything else. */
function buildShortDescription(tx: DetailedStatementTransaction): string {
  if (tx.invoice_type === 'field_application') {
    const parts = [
      tx.crop_type,
      tx.total_acres ? fmtNum(tx.total_acres) : null,
      tx.field_names?.join(', '),
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' \u2013 ') : tx.description || '';
  }
  if (tx.invoice_type === 'chemical_sale') {
    return tx.description || 'Chemical Sale';
  }
  if (tx.invoice_type === 'opening_balance') return tx.description || 'Opening balance';
  return tx.description || 'Misc Charge';
}

// ── Download ─────────────────────────────────────────────────────────────

export async function downloadStatementPdf(
  data: DetailedStatementData,
  options?: StatementOptions,
) {
  const doc = await generateStatementPdf(data, options);
  const filename = `statement_${data.customer.farm_name.replace(/[^a-zA-Z0-9]/g, '_')}_${data.as_of_date}.pdf`;
  doc.save(filename);
}

// ── Batch Statements ─────────────────────────────────────────────────────

export async function downloadBatchStatements(
  statements: DetailedStatementData[],
  options?: StatementOptions,
) {
  // Generate each statement as a separate PDF download
  for (const stmt of statements) {
    await downloadStatementPdf(stmt, options);
    // Small delay between downloads to prevent browser blocking
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
