/**
 * orderPickListPdf.ts — Warehouse pick list PDF for order fulfillment
 *
 * Shows customer info, delivery addresses, items with ordered/delivered/remaining,
 * and inventory warnings for products with shortages.
 *
 * Follows the same dynamic-import + color-scheme pattern as deliveryPdf.ts.
 */
import { CRX_GREEN, CHARCOAL, GRAY, RED, AMBER, ensureRoom, drawLinesAcrossPages, drawOnEveryPage, type JsPDFWithAutoTable } from './pdfTheme';
import type { autoTable as autoTableFn } from 'jspdf-autotable';
import type { CellHookData } from 'jspdf-autotable';
import { companyFooterInternal, fitCompanyNameFont, type CompanyInfo } from './companyInfo';
import { loadCompanyInfoForPdf } from './companyInfoForPdf';
import type { OrderPrintOptions } from './orderSummaryPdf';



export interface PickListItem {
  /** Groups a tier-split product's lines into one shortage warning; falls back to the name. */
  product_id?: string;
  product_name: string;
  /** products.manufacturer; printed only when the Manufacturer column is on. Missing = blank cell. */
  manufacturer?: string | null;
  unit_size: string | null;
  total_units_needed: number;
  quantity_delivered: number;
  quantity_remaining: number;
  inventory_available: number | null;
  has_shortage: boolean;
  /** The product's shortfall on this order (pickListStock); the warning falls back to this line's own. */
  quantity_short?: number;
}

export interface PickListData {
  order_number: string;
  order_name: string | null;
  order_date: string;
  farm_name: string;
  contact_name: string | null;
  phone: string | null;
  delivery_addresses: string[];
  items: PickListItem[];
  notes: string | null;
  program_notes: string | null;
}

const fmtQty = (n: number) => n.toLocaleString();

const statusLabel = (item: PickListItem) => item.inventory_available === null
  ? 'N/A'
  : item.has_shortage ? 'LOW' : 'OK';

/**
 * Items table columns, keyed by id so the Status and Remaining colours follow their columns with
 * Manufacturer on or off. Off keeps today's widths; on narrows the number columns so Product keeps
 * about 135 pt on A4.
 */
function pickListColumns(on: boolean): { id: string; header: string; style: object; cell: (item: PickListItem) => string }[] {
  return [
    { id: 'product', header: 'Product', style: { cellWidth: 'auto' }, cell: (item) => item.product_name },
    ...(on
      ? [{ id: 'manufacturer', header: 'Manufacturer', style: { cellWidth: 90, overflow: 'linebreak' }, cell: (item: PickListItem) => item.manufacturer || '' }]
      : []),
    { id: 'unit', header: 'Unit', style: { cellWidth: on ? 40 : 55 }, cell: (item) => item.unit_size || '-' },
    { id: 'ordered', header: 'Ordered', style: { halign: 'right', cellWidth: on ? 50 : 55 }, cell: (item) => fmtQty(item.total_units_needed) },
    { id: 'delivered', header: 'Delivered', style: { halign: 'right', cellWidth: on ? 52 : 60 }, cell: (item) => fmtQty(item.quantity_delivered) },
    { id: 'remaining', header: 'Remaining', style: { halign: 'right', cellWidth: on ? 56 : 65 }, cell: (item) => fmtQty(item.quantity_remaining) },
    { id: 'available', header: 'Available', style: { halign: 'right', cellWidth: on ? 52 : 60 }, cell: (item) => item.inventory_available !== null ? fmtQty(item.inventory_available) : 'N/A' },
    { id: 'status', header: 'Status', style: { halign: 'center', cellWidth: on ? 40 : 45 }, cell: statusLabel },
  ];
}

/** Status red/green and Remaining amber, by column id. */
function highlightCell(hookData: CellHookData, items: PickListItem[]) {
  try {
    if (hookData.section !== 'body') return;
    const item = items[hookData.row.index];
    // Status column highlighting
    if (hookData.column.dataKey === 'status') {
      if (item?.has_shortage) {
        hookData.cell.styles.textColor = RED;
        hookData.cell.styles.fontStyle = 'bold';
      } else if (item?.inventory_available !== null && !item?.has_shortage) {
        hookData.cell.styles.textColor = CRX_GREEN;
        hookData.cell.styles.fontStyle = 'bold';
      }
    }
    // Highlight remaining column amber if there are items still to pick
    if (hookData.column.dataKey === 'remaining' && item?.has_shortage) {
      hookData.cell.styles.textColor = AMBER;
      hookData.cell.styles.fontStyle = 'bold';
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('orderPickListPdf: didParseCell failed', e);
  }
}

/**
 * Inventory warnings: one per product. A tier split puts one product on several lines, so its need is
 * the sum of their remaining quantities (F15 review). Returns the y below the section.
 */
function drawShortageWarnings(doc: JsPDFWithAutoTable, items: PickListItem[], shortageItems: PickListItem[], margin: number, y: number): number {
  const productKey = (item: PickListItem) => item.product_id ?? item.product_name;
  // Keep the heading with the warnings: move the whole block to a new page when it won't fit (Sol r1).
  y = ensureRoom(doc, y, 24 + 13 * new Set(shortageItems.map(productKey)).size, margin);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...RED);
  doc.text('INVENTORY WARNINGS', margin, y);
  y += 14;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const warned = new Set<string>();
  for (const item of shortageItems) {
    const key = productKey(item);
    if (warned.has(key)) continue;
    warned.add(key);
    const need = items.filter((other) => productKey(other) === key).reduce((sum, other) => sum + other.quantity_remaining, 0);
    const avail = item.inventory_available ?? 0;
    const short = item.quantity_short ?? Math.max(0, need - avail);
    doc.setTextColor(...RED);
    const line = `${item.product_name} — Need ${fmtQty(need)}, Available ${fmtQty(avail)} (Short ${fmtQty(short)})`;
    y = ensureRoom(doc, y, 13, margin); // a list longer than a page carries on over the break
    doc.text(line, margin + 10, y);
    y += 13;
  }
  return y + 10;
}

/** Notes and program notes, measured first so the block moves whole to a new page when it won't fit (Sol r1). */
function drawNotes(doc: JsPDFWithAutoTable, data: PickListData, margin: number, y: number): number {
  const width = doc.internal.pageSize.getWidth() - margin * 2;
  doc.setFontSize(9);
  const noteLines = data.notes ? doc.splitTextToSize(data.notes, width) : [];
  const programLines = data.program_notes ? doc.splitTextToSize(`Program: ${data.program_notes}`, width) : [];
  const height = 14 + (noteLines.length ? noteLines.length * 12 + 6 : 0) + (programLines.length ? programLines.length * 12 + 6 : 0);
  y = ensureRoom(doc, y, height, margin);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...CHARCOAL);
  doc.text('NOTES', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...GRAY);
  y += 14;
  // Line by line: notes taller than a page carry on over the break (Sol r1 re-review).
  if (noteLines.length) y = drawLinesAcrossPages(doc, noteLines, margin, y, 12, margin) + 6;
  if (programLines.length) {
    doc.setFont('helvetica', 'italic');
    y = drawLinesAcrossPages(doc, programLines, margin, y, 12, margin) + 6;
  }
  return y;
}

function renderPickListPage(
  doc: JsPDFWithAutoTable,
  company: CompanyInfo,
  data: PickListData,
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
  doc.text('PICK LIST', margin, 50);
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
  ];
  const infoRight = [
    ['Order Date', orderDateStr],
    ['Phone', data.phone || '-'],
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

  // Delivery addresses
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...CHARCOAL);
  doc.text('DELIVERY ADDRESS', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...GRAY);
  if (data.delivery_addresses.length > 0) {
    for (const addr of data.delivery_addresses) {
      y += 14;
      const addrLines = doc.splitTextToSize(addr, pageW - margin * 2);
      doc.text(addrLines, margin, y);
      y += (addrLines.length - 1) * 12;
    }
  } else {
    y += 14;
    doc.text('No delivery address on file', margin, y);
  }

  y += 20;

  const shortageItems: PickListItem[] = data.items.filter((item) => item.has_shortage);
  const cols = pickListColumns(showManufacturer);

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    columns: cols.map((c) => ({ header: c.header, dataKey: c.id })),
    head: [cols.map((c) => c.header)],
    body: data.items.map((item) => cols.map((c) => c.cell(item))),
    theme: 'plain',
    styles: { fontSize: 9, cellPadding: 5, textColor: CHARCOAL },
    headStyles: { fillColor: [240, 240, 240], textColor: CHARCOAL, fontStyle: 'bold' },
    columnStyles: Object.fromEntries(cols.map((c) => [c.id, c.style])),
    // A wrapped manufacturer makes rows taller; keep each row whole on one page.
    ...(showManufacturer ? { rowPageBreak: 'avoid' as const } : {}),
    didParseCell: (hookData: CellHookData) => highlightCell(hookData, data.items),
  });

  y = doc.lastAutoTable.finalY + 15;

  if (shortageItems.length > 0) y = drawShortageWarnings(doc, data.items, shortageItems, margin, y);

  if (data.notes || data.program_notes) y = drawNotes(doc, data, margin, y);

  // Footer on every page of this order (a batch adds each order on its own pages).
  const footerY = doc.internal.pageSize.getHeight() - 30;
  drawOnEveryPage(doc, firstPage, () => {
    doc.setDrawColor(200, 200, 200);
    doc.line(margin, footerY - 10, pageW - margin, footerY - 10);
    doc.setFontSize(7);
    doc.setTextColor(160, 160, 160);
    doc.text(
      doc.splitTextToSize(companyFooterInternal(company), pageW - margin * 2).slice(0, 2),
      pageW / 2,
      footerY,
      { align: 'center' },
    );
  });
}

export async function generatePickListPdf(data: PickListData, options: OrderPrintOptions) {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const company = await loadCompanyInfoForPdf();

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
  renderPickListPage(doc, company, data, autoTable, options);
  return doc;
}

export async function downloadPickListPdf(data: PickListData, options: OrderPrintOptions) {
  const doc = await generatePickListPdf(data, options);
  doc.save(`${data.order_number}_pick_list.pdf`);
}

export async function downloadBatchPickListPdf(dataList: PickListData[], options: OrderPrintOptions) {
  if (dataList.length === 0) {
    throw new Error('No orders to generate');
  }

  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const company = await loadCompanyInfoForPdf();

  if (dataList.length === 1) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
    renderPickListPage(doc, company, dataList[0], autoTable, options);
    doc.save(`${dataList[0].order_number}_pick_list.pdf`);
    return;
  }

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' }) as unknown as JsPDFWithAutoTable;
  for (let i = 0; i < dataList.length; i++) {
    if (i > 0) doc.addPage();
    renderPickListPage(doc, company, dataList[i], autoTable, options);
  }
  doc.save(`pick_lists_batch_${dataList.length}.pdf`);
}
