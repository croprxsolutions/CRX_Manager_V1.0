import { formatCents } from './money';
import type { BillSplitPayer } from './invoicePdf';

/** One invoice a split group's Post will bill. */
export interface GroupPostInvoice { id: string; number: string; payer: string; totalCents: number }

/** A group member as Invoice Detail's check before posting reads it. */
export interface GroupPostRow {
  id: string;
  invoice_number: string | null;
  total_amount_cents: number | null;
  customer?: { farm_name: string | null } | null;
}

/**
 * Every invoice that posts with this one. The members come from the read whose versions Post sends, so a later change
 * is refused. A payer the page already lists but this person cannot read is named too, as that list shows it.
 */
export function groupPostList(members: GroupPostRow[], payers: BillSplitPayer[]): GroupPostInvoice[] {
  const list = members.map((m) => ({
    id: m.id,
    number: m.invoice_number || 'Invoice',
    payer: m.customer?.farm_name || payers.find((p) => p.invoice_id === m.id)?.customer_name || 'Payer not shown',
    totalCents: Number(m.total_amount_cents ?? 0),
  }));
  for (const p of payers) {
    if (!p.invoice_id || list.some((m) => m.id === p.invoice_id)) continue;
    list.push({ id: p.invoice_id, number: p.invoice_number || 'Invoice', payer: p.customer_name, totalCents: p.amount_cents });
  }
  return list.sort((a, b) => a.number.localeCompare(b.number, 'en-US', { numeric: true }));
}

/** The post confirm's words: one invoice as always, or a split group with every payer and total named. */
export function postConfirmText(group: GroupPostInvoice[], warnings: string[]): { title: string; message: string; confirmLabel: string } {
  const warned = warnings.length > 0;
  if (group.length < 2) {
    return {
      title: 'Post this invoice?',
      message: warned
        ? `${warnings.join(' ')} Post this invoice anyway? This will lock amounts and start AR aging.`
        : 'Post this invoice? This will lock amounts and start AR aging.',
      confirmLabel: warned ? 'Post anyway' : 'Post Invoice',
    };
  }
  const each = group.map((g) => `${g.payer} ${formatCents(g.totalCents)} (${g.number})`).join('; ');
  const total = formatCents(group.reduce((sum, g) => sum + g.totalCents, 0));
  return {
    title: `Post all ${group.length} invoices in this split?`,
    message: [
      `This sale is split, so its invoices post together: ${each}. Total ${total}.`,
      ...warnings,
      `Post all ${group.length}${warned ? ' anyway' : ''}? This will lock every amount and start AR aging for each payer.`,
    ].join(' '),
    confirmLabel: `Post all ${group.length}${warned ? ' anyway' : ' invoices'}`,
  };
}
