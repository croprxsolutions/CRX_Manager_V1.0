/**
 * orderSummaryPdf.ts — Customer-facing order summary PDF
 *
 * Shows order details, customer info, items with pricing — excludes
 * internal financials (cost, margin, profit).
 *
 * Follows the same dynamic-import + color-scheme pattern as deliveryPdf.ts.
 */
import { CRX_GREEN, CHARCOAL, GRAY, ensureRoom, drawLinesAcrossPages, drawOnEveryPage, type JsPDFWithAutoTable } from './pdfTheme';
import type { autoTable as autoTableFn } from 'jspdf-autotable';
import { companyFooterThanks, fitCompanyNameFont, type CompanyInfo } from './companyInfo';
import { loadCompanyInfoForPdf } from './companyInfoForPdf';
import { formatUSD as fmtMoney } from './money';
import { stripBelowCostApprovalNote } from './belowCostApproval';



export interface OrderSummaryItem {
  product_name: string;
  /** products.manufacturer; printed only when the Manufacturer column is on. Missing = blank cell. */
  manufacturer?: string | null;
  quantity: number;
  unit_size: string | null;
  price_per_unit: number;
  extended_price: number;
}

export interface OrderSummaryData {
  order_number: string;
  order_name: string | null;
  order_date: string;
  status: string;
  customer_po_number: string | null;
  farm_name: string;
  contact_name: string | null;
  phone: string | null;
  billing_address: string | null;
  items: OrderSummaryItem[];
  total_price: number;
  notes: string | null;
}

/** Per-print options. showManufacturer adds the Manufacturer column right after Product (T1.5). */
export interface OrderPrintOptions {
  showManufacturer: boolean;
}

const fmtQty = (n: number) => n.toLocaleString();

function renderOrderSummaryPage(
  doc: JsPDFWithAutoTable,
  company: CompanyInfo,
  data: OrderSummaryData,
  autoTable: typeof autoTableFn,
  { showManufacturer }: OrderPrintOptions,
) {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 40;
  let y = 40;
  const firstPage = doc.getNumberOfPages(); // this order's first page (batches add one per order)

  // Header
  doc.setFillColor(...CRX_GREEN);
  doc.rect(0, 0, pageW, 65, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(255, 255, 255);
  fitCompanyNameFont(doc, company.name.toUpperCase(), pageW - margin * 2 - 200, 20);
  doc.text(company.name.toUpperCase(), margin, 32);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('ORDER SUMMARY', margin, 50);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text(data.order_number, pageW - margin, 35, { align: 'right' });
  if (data.order_name) {
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.text(data.order_name, pageW - margin, 50, { align: 'right' });
  }

  y = 85;

  // Info grid
  const colW = (pageW - margin * 2) / 2;
  const orderDateStr = data.order_date
    ? new Date(data.order_date + 'T00:00:00').toLocaleDateString()
    : 'N/A';

  const infoLeft = [
    ['Customer', data.farm_name],
    ['Contact', data.contact_name || '-'],
    ['Phone', data.phone || '-'],
  ];
  const infoRight = [
    ['Order Date', orderDateStr],
    ['Status', data.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())],
    ['Customer PO#', data.customer_po_number || '-'],
  ];

  doc.setFontSize(9);
  for (let i = 0; i < infoLeft.length; i++) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...CHARCOAL);
    doc.text(infoLeft[i][0].toUpperCase(), margin, y);
    doc.text(infoRight[i][0].toUpperCase(), margin + colW, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...GRAY);
    doc.text(infoLeft[i][1], margin, y + 14);
    doc.text(infoRight[i][1], margin + colW, y + 14);
    y += 30;
  }

  // Billing address (separate row, full width)
  if (data.billing_address) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...CHARCOAL);
    doc.text('BILLING ADDRESS', margin, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...GRAY);
    const addrLines = doc.splitTextToSize(data.billing_address, pageW - margin * 2);
    doc.text(addrLines, margin, y + 14);
    y += addrLines.length * 12 + 20;
  } else {
    y += 10;
  }

  // Items table — NO cost, margin, or profit columns. Columns are keyed by id so styles follow the column,
  // not its position. Off keeps today's widths; on narrows Unit and Unit Price to fit Manufacturer (110 pt).
  const cols: { id: string; header: string; style: object; cell: (item: OrderSummaryItem) => string }[] = [
    { id: 'product', header: 'Product', style: { cellWidth: 'auto' }, cell: (item) => item.product_name },
    ...(showManufacturer
      ? [{ id: 'manufacturer', header: 'Manufacturer', style: { cellWidth: 110, overflow: 'linebreak' }, cell: (item: OrderSummaryItem) => item.manufacturer || '' }]
      : []),
    { id: 'qty', header: 'Qty', style: { halign: 'right', cellWidth: 50 }, cell: (item) => fmtQty(item.quantity) },
    { id: 'unit', header: 'Unit', style: { cellWidth: showManufacturer ? 50 : 60 }, cell: (item) => item.unit_size || '-' },
    { id: 'unit_price', header: 'Unit Price', style: { halign: 'right', cellWidth: showManufacturer ? 75 : 80 }, cell: (item) => fmtMoney(item.price_per_unit) },
    { id: 'extended', header: 'Extended', style: { halign: 'right', cellWidth: 80 }, cell: (item) => fmtMoney(item.extended_price) },
  ];

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    columns: cols.map((c) => ({ header: c.header, dataKey: c.id })),
    head: [cols.map((c) => c.header)],
    body: data.items.map((item) => cols.map((c) => c.cell(item))),
    theme: 'plain',
    styles: { fontSize: 10, cellPadding: 6, textColor: CHARCOAL },
    headStyles: { fillColor: [240, 240, 240], textColor: CHARCOAL, fontStyle: 'bold' },
    columnStyles: Object.fromEntries(cols.map((c) => [c.id, c.style])),
    // A wrapped manufacturer makes rows taller; keep each row whole on one page.
    ...(showManufacturer ? { rowPageBreak: 'avoid' as const } : {}),
  });

  // The total and notes after a table that ends near the page bottom move to a new page (Sol r1).
  y = ensureRoom(doc, doc.lastAutoTable.finalY + 10, 20, margin);

  // Total row
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...CHARCOAL);
  doc.text('TOTAL', pageW - margin - 170, y);
  doc.text(fmtMoney(data.total_price), pageW - margin, y, { align: 'right' });
  y += 20;

  // Notes
  const visibleNotes = stripBelowCostApprovalNote(data.notes);
  if (visibleNotes) {
    doc.setFontSize(9);
    const lines = doc.splitTextToSize(visibleNotes, pageW - margin * 2);
    y = ensureRoom(doc, y, 14 + lines.length * 12, margin);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...CHARCOAL);
    doc.text('NOTES', margin, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...GRAY);
    // Line by line: notes taller than a page carry on over the break (Sol r1 re-review).
    y = drawLinesAcrossPages(doc, lines, margin, y + 14, 12, margin) + 10;
  }

  // Footer on every page of this order (a batch adds each order on its own pages).
  const footerY = doc.internal.pageSize.getHeight() - 30;
  drawOnEveryPage(doc, firstPage, () => {
    doc.setDrawColor(200, 200, 200);
    doc.line(margin, footerY - 10, pageW - margin, footerY - 10);
    doc.setFontSize(7);
    doc.setTextColor(160, 160, 160);
    doc.text(
      doc.splitTextToSize(companyFooterThanks(company), pageW - margin * 2).slice(0, 2),
      pageW / 2,
      footerY,
      { align: 'center' },
    );
  });
}

export async function generateOrderSummaryPdf(data: OrderSummaryData, options: OrderPrintOptions) {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const company = await loadCompanyInfoForPdf();

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
  renderOrderSummaryPage(doc, company, data, autoTable, options);
  return doc;
}

export async function downloadOrderSummaryPdf(data: OrderSummaryData, options: OrderPrintOptions) {
  const doc = await generateOrderSummaryPdf(data, options);
  doc.save(`${data.order_number}_summary.pdf`);
}

export async function downloadBatchOrderSummaryPdf(dataList: OrderSummaryData[], options: OrderPrintOptions) {
  if (dataList.length === 0) {
    throw new Error('No orders to generate');
  }

  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const company = await loadCompanyInfoForPdf();

  if (dataList.length === 1) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
    renderOrderSummaryPage(doc, company, dataList[0], autoTable, options);
    doc.save(`${dataList[0].order_number}_summary.pdf`);
    return;
  }

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
  for (let i = 0; i < dataList.length; i++) {
    if (i > 0) doc.addPage();
    renderOrderSummaryPage(doc, company, dataList[i], autoTable, options);
  }
  doc.save(`order_summaries_batch_${dataList.length}.pdf`);
}
