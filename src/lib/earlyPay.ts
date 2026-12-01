/**
 * M5 early-pay discount (Mason 2026-11-04, the 4 Nov billing plan; Taha 2026-12-01): the discount comes off when a
 * chemical-sale invoice is paid in full by its discount date, judged by the payment date. The database takes it
 * (_early_pay_discount_sync_20270410); these helpers only tell the clerk, before saving, what will happen.
 */
import { parseLocalDate } from './dateUtils';

export type EarlyPayLineState =
  | { kind: 'none' }
  | { kind: 'offer'; offerCents: number; discountDate: string; fillCents: number; canFill: boolean }
  | { kind: 'filled'; offerCents: number; filledCents: number }
  | { kind: 'near_miss'; offerCents: number; owingCents: number; fillCents: number; toPrepayCents: number }
  | { kind: 'part'; restCents: number; discountDate: string }
  | { kind: 'ended'; discountDate: string; paymentDate: string }
  /** The database says the offer can no longer be earned (get_invoice_early_pay's blocked reason). */
  | { kind: 'blocked'; reason: string; discountDate: string };

export interface EarlyPayRowInput {
  invoiceType: string;
  balanceCents: number;
  /** invoices.discount_earned_cents: the offer printed on the invoice. */
  offerCents: number;
  discountDate: string | null;
  /** The payment date typed (YYYY-MM-DD, Chicago business day). */
  paymentDate: string;
  allocatedCents: number;
  /** get_invoice_early_pay: why the offer can no longer be earned (an earlier late payment, a write-off…). */
  blocked?: string | null;
  /** get_invoice_early_pay: a discount already taken (none is offered again). */
  takenCents?: number;
}

/**
 * The line under one open invoice on Record Payment. unallocatedCents = check amount not yet allocated (negative when
 * over-allocated).
 */
export function earlyPayLine(r: EarlyPayRowInput & { unallocatedCents: number }): EarlyPayLineState {
  if (r.invoiceType !== 'chemical_sale' || !(r.offerCents > 0) || !r.discountDate || (r.takenCents ?? 0) > 0) return { kind: 'none' };
  const fillCents = r.balanceCents - r.offerCents;
  if (fillCents <= 0) return { kind: 'none' };
  if (r.blocked) return { kind: 'blocked', reason: r.blocked, discountDate: r.discountDate };
  if (r.paymentDate > r.discountDate) return { kind: 'ended', discountDate: r.discountDate, paymentDate: r.paymentDate };
  const a = r.allocatedCents;
  if (a === fillCents) return { kind: 'filled', offerCents: r.offerCents, filledCents: fillCents };
  if (a > fillCents) {
    // What Fill frees goes to prepay only if the check covers what is allocated now.
    const toPrepayCents = r.unallocatedCents >= 0 ? a - fillCents : 0;
    return { kind: 'near_miss', offerCents: r.offerCents, owingCents: Math.max(r.balanceCents - a, 0), fillCents, toPrepayCents };
  }
  if (a > 0) return { kind: 'part', restCents: fillCents - a, discountDate: r.discountDate };
  return { kind: 'offer', offerCents: r.offerCents, discountDate: r.discountDate, fillCents, canFill: r.unallocatedCents + a >= fillCents };
}

/** The one invoice this check pays in full with its discount (a hint beside Auto-Allocate); null if none or several. */
export function earlyPayMatch(
  checkCents: number,
  rows: Array<EarlyPayRowInput & { id: string; number: string }>,
): { id: string; number: string; fillCents: number } | null {
  const hits = rows.filter((r) => {
    const line = earlyPayLine({ ...r, unallocatedCents: checkCents });
    return ['offer', 'filled', 'near_miss', 'part'].includes(line.kind) && r.balanceCents - r.offerCents === checkCents;
  });
  // One match only, and not already filled with this check.
  return hits.length === 1 && hits[0].allocatedCents !== checkCents ? { id: hits[0].id, number: hits[0].number, fillCents: checkCents } : null;
}

/** The discounts the filled rows will take when the payment is applied. */
export function earlyPayTotal(rows: EarlyPayRowInput[]): number {
  return rows.reduce((s, r) => {
    const line = earlyPayLine({ ...r, unallocatedCents: 0 });
    return s + (line.kind === 'filled' ? line.offerCents : 0);
  }, 0);
}

/** "Dec 11, 2026" on screens. */
export function formatEarlyPayDate(day: string): string {
  return parseLocalDate(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// The PDF's words live with the PDF builder (the send-email function prints them too).
export { earlyPayPdfLines, type EarlyPayPdfInput } from '../../supabase/functions/_shared/pdf/earlyPay.ts';
