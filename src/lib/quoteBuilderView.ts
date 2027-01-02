import type { QuoteStatus } from '../types';
import type { UnsentQuoteChange } from './quotePriceLock';
import { formatUSD } from './money';

/** Blank and zero deliberately skip a product. Never let invalid text become a skipped line. */
export function drawQuantity(text: string): number | null {
  const value = text.trim();
  if (!value) return 0;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const quantity = Number(value);
  return quantity <= Number.MAX_SAFE_INTEGER / 100 ? quantity : null;
}

/** The green button for the quote builder header (spec: "Actions by state"). */
export function primaryAction(s: {
  isNew: boolean;
  status: QuoteStatus;
  unsentChange: UnsentQuoteChange;
  canConvert: boolean;
  canDraw: boolean; // accepted for callers; no row of the spec table uses it
}): 'preview' | 'createOrder' | null {
  if (s.isNew) return 'preview';
  switch (s.status) {
    case 'draft':
      return 'preview';
    case 'sent':
      return 'createOrder';
    case 'revised':
      return s.unsentChange ? 'preview' : 'createOrder';
    case 'accepted':
      return s.canConvert ? 'createOrder' : null;
    default:
      return null;
  }
}

/** `edited`: any other user-editable field (notes, rate, acres, override...) holds a value. */
export function lineNeedsRemoveConfirm(item: { product_id: string | null; units_needed: number | null; edited?: boolean }): boolean {
  return !!item.product_id || (item.units_needed ?? 0) > 0 || !!item.edited;
}

/** B3 (PR 1): a section asks before it goes unless it is new and untouched (Mason, 2026-12-13), as a blank line does. */
export function sectionNeedsRemoveConfirm(s: {
  saved: boolean;
  name: string;
  anyLineNeedsConfirm: boolean;
  notes: (string | null)[];
  fieldId: string | null;
  neededBy: string | null;
  timing: string | null;
  confidence: string | null;
}): boolean {
  return s.saved || s.anyLineNeedsConfirm || !/^Section \d+$/.test(s.name.trim())
    || s.notes.some((note) => note != null) || !!s.fieldId || !!s.neededBy || !!s.timing || !!s.confidence;
}

/** B3 (PR 1): names the section and its product line count; a saved section of a booked quote says what Save would change. */
export function removeSectionMessage(s: { name: string; lineCount: number; sent: boolean; booked: boolean; held: boolean }): string {
  const name = s.name.trim() || 'Untitled section';
  const lines = s.lineCount === 0 ? '' : ` and its ${s.lineCount} ${s.lineCount === 1 ? 'line' : 'lines'}`;
  const question = `Remove section "${name}"${lines}?`;
  if (!s.sent) return question;
  if (!s.booked) return `${question} Saving removes this section from the quote. If some was already drawn, Save may refuse and say why.`;
  return `${question} This quote is booked. Saving takes ${s.lineCount === 0 ? 'this section' : 'these lines'} off the grower's booking`
    + `${s.held ? ' and lets go of the stock held for it' : ''}. `
    + 'If some was already drawn, Save may refuse and say why.';
}

/**
 * #3662: save_quote refuses (BOOKING_OVERDRAWN) when a product's booked units across the whole quote fall below
 * what orders and jobs drew. Removing this section is blocked when the other sections, as on screen, no longer
 * cover a drawn product; names the product furthest short, as Save does.
 */
export function sectionDrawnBlockReason(a: {
  section: { product_id: string | null; units: number | null }[];
  others: { product_id: string | null; units: number | null }[];
  drawn: { product_id: string; name: string; unit: string | null; drawn: number }[];
}): string | null {
  const hundredths = (n: number) => Math.round(n * 100) / 100;
  const books = new Set(a.section.filter((l) => l.product_id && (l.units ?? 0) > 0).map((l) => l.product_id));
  let worst: { name: string; unit: string | null; drawn: number; short: number } | null = null;
  for (const d of a.drawn) {
    if (!books.has(d.product_id) || d.drawn <= 0) continue;
    // Lines hold whole hundredths, so only the sum is settled; the drawn figure is compared exactly, as Save does.
    const left = hundredths(a.others.reduce((sum, l) => sum + (l.product_id === d.product_id ? (l.units ?? 0) : 0), 0));
    const short = d.drawn - left;
    if (short > 1e-9 && (!worst || short > worst.short)) worst = { ...d, short };
  }
  if (!worst) return null;
  return `${worst.drawn}${worst.unit ? ` ${worst.unit}` : ''} of ${worst.name} was already drawn from this booking, so this section stays.`;
}

/**
 * Toast copy after "Use today's prices". Totals are the page's own rounded totals; only formatted here.
 * `skippedCount`: lines whose product has no catalog price for the tier, so they kept their price.
 */
export function todaysPricesMessage(a: { changedCount: number; skippedCount?: number; keptCount?: number; beforeTotal: number; afterTotal: number; tier: number }): { title: string; body: string } {
  const { changedCount: n, skippedCount: k = 0, keptCount = 0, beforeTotal, afterTotal, tier } = a;
  const skipped = [
    k > 0 && `${k} ${k === 1 ? 'line has no catalog price and keeps its price' : 'lines have no catalog price and keep their price'}`,
    // Expired quote: Firm lines and lines on a pass with a scheduled job (Mason, 2026-12-25).
    keptCount > 0 && `${keptCount} Firm or scheduled-job ${keptCount === 1 ? 'line keeps its' : 'lines keep their'} quoted price`,
  ].filter(Boolean).join('. ');
  if (n === 0) return { title: skipped || `Prices already match today's Tier ${tier} prices`, body: 'Nothing changed.' };
  return {
    title: `${n} ${n === 1 ? 'line now uses' : 'lines now use'} today's Tier ${tier} prices`,
    body: `Total went from ${formatUSD(beforeTotal)} to ${formatUSD(afterTotal)}.${skipped && ` ${skipped}.`} Save draft to keep it.`,
  };
}
