import { formatCents } from './money';

/**
 * A2 (Mason, 25 Nov): a return credits the exact posted invoice lines it reverses, oldest first. This previews what
 * create_return will price, from get_return_line_sources, by the same rules as the database: a part of a line is that
 * line's running total less what is already used of it, never more than what is left of it nor more than its own
 * units' share (_return_lot_part_cents_20270315), and the whole order line never more than what its lines billed,
 * counting old credits that name no line at what they refunded (_return_line_lot_allocation_20270315).
 * X9 (Taha, 30 Nov Q1): units on no invoice come back first, at no credit (_return_unbilled_first_20270317); only the
 * rest is credited from the posted lines. Display only: the database prices the return.
 */
export interface ReturnLineSource {
  order_item_id: string;
  invoice_item_id: string;
  invoice_number: string | null;
  posted_at: string | null;
  lot_qty: number;
  lot_cents: number;
  used_qty: number;
  used_cents: number;
  /** a line of a draft invoice: its units wait until it is posted (create_return refuses them meanwhile) */
  on_draft: boolean;
  /** this order line's old credits that name no invoice line (the same on every row of the line) */
  unlinked_qty: number;
  unlinked_cents: number;
  /** X9: this order line's units on no invoice that a return takes first, at no credit (the same on every row) */
  unbilled_first_qty: number;
}

export interface ReturnCreditPart {
  invoiceItemId: string;
  invoiceNumber: string | null;
  qty: number;
  cents: number;
  /** what the line billed per unit, after its discount and with its share of tax */
  rateCents: number;
}

export interface ReturnCreditPreview {
  parts: ReturnCreditPart[];
  /** units on a draft invoice: the return waits until it is posted */
  draftQty: number;
  /** units on no invoice at all: they get no credit */
  unbilledQty: number;
  totalCents: number;
}

// Quantities carry up to 4 places (a split payer's share); work in ten-thousandths so the cents are exact integers.
const SCALE = 10000n;
const toUnits = (qty: number): bigint => BigInt(Math.round(qty * 10000));
const fromUnits = (units: bigint): number => Number(units) / 10000;
/** round(a / b) for a >= 0, b > 0, half away from zero (PostgreSQL's round on numeric). */
const roundDiv = (a: bigint, b: bigint): bigint => (2n * a + b) / (2n * b);
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const min = (...xs: bigint[]): bigint => xs.reduce((m, x) => (x < m ? x : m));
const max0 = (x: bigint): bigint => (x > 0n ? x : 0n);

function partCents(lotUnits: bigint, lotCents: bigint, usedUnits: bigint, usedCents: bigint, takeUnits: bigint): bigint {
  const running = roundDiv(lotCents * (usedUnits + takeUnits), lotUnits) - usedCents;
  return max0(min(running, lotCents - usedCents, ceilDiv(lotCents * takeUnits, lotUnits)));
}

/** `sources` are one order line's lines, oldest first, as get_return_line_sources returns them. */
export function previewReturnCredit(sources: ReturnLineSource[], qty: number): ReturnCreditPreview {
  // X9: the units on no invoice come back first and get no credit
  const unbilledFirst = min(toUnits(qty), max0(toUnits(sources[0]?.unbilled_first_qty ?? 0)));
  let need = toUnits(qty) - unbilledFirst;
  const posted = sources.filter((s) => !s.on_draft);
  // old credits that name no line used billed units: oldest lines first, and their real cents come off the line
  let unlinked = toUnits(posted[0]?.unlinked_qty ?? 0);
  let lineLeft = posted.reduce((sum, s) => sum + BigInt(s.lot_cents) - BigInt(s.used_cents), 0n)
    - BigInt(posted[0]?.unlinked_cents ?? 0);
  const parts: ReturnCreditPart[] = [];
  let total = 0n;
  for (const s of posted) {
    const lotUnits = toUnits(s.lot_qty);
    if (lotUnits <= 0n) continue;
    const usedUnits = toUnits(s.used_qty);
    let free = max0(lotUnits - usedUnits);
    const skip = min(free, unlinked);
    unlinked -= skip;
    free -= skip;
    if (need <= 0n || free <= 0n) continue;
    const take = min(free, need);
    const lotCents = BigInt(s.lot_cents);
    const used = BigInt(s.used_cents) + roundDiv(lotCents * skip, lotUnits);
    const cents = max0(min(lineLeft, partCents(lotUnits, lotCents, usedUnits + skip, used, take)));
    lineLeft -= cents;
    parts.push({
      invoiceItemId: s.invoice_item_id,
      invoiceNumber: s.invoice_number,
      qty: fromUnits(take),
      cents: Number(cents),
      rateCents: Number(roundDiv(lotCents * SCALE, lotUnits)),
    });
    total += cents;
    need -= take;
  }
  const onDrafts = sources.filter((s) => s.on_draft).reduce((sum, s) => sum + toUnits(s.lot_qty), 0n);
  const left = max0(need);
  const draft = min(left, onDrafts);
  return { parts, draftQty: fromUnits(draft), unbilledQty: fromUnits(unbilledFirst + left - draft), totalCents: Number(total) };
}

/**
 * Sol r2 #19: a sales rep may return only billed units (create_return refuses a rep's units on no invoice), so the
 * form offers a rep no more than is still free on the posted lines, and never more than the server's allowance.
 */
export function repReturnableQty(sources: ReturnLineSource[], allowanceQty: number): number {
  const posted = sources.filter((s) => !s.on_draft);
  const free = posted.reduce((sum, s) => sum + max0(toUnits(s.lot_qty) - toUnits(s.used_qty)), 0n)
    - toUnits(posted[0]?.unlinked_qty ?? 0);
  const cap = min(max0(free), toUnits(allowanceQty));
  // a return holds 2 places: offer it rounded down
  return Math.floor(Number(cap) / 100) / 100;
}

/**
 * The billed rate a product option shows: what its oldest line with units left billed per unit. Sol r4 #16: null means
 * the preview read failed, so the screen says so and never shows a $0 "not billed" line (the server prices the return).
 */
export function billedRateLabel(sources: ReturnLineSource[] | null, unit: string): string {
  if (!sources) return 'credit preview unavailable';
  const unbilled = sources[0]?.unbilled_first_qty ?? 0;
  // Ask for the first billed unit after unbilled quantities and any older, unlinked credits.
  const [first] = previewReturnCredit(sources, unbilled + 1).parts;
  const note = unbilled > 0 ? ` · ${unbilled} ${unit} unbilled first (no credit)` : '';
  if (!first && sources.some((source) => source.on_draft)) return `on a draft invoice: post it first${note}`;
  if (!first) return 'not billed yet: no credit';
  return `billed ${formatCents(first.rateCents)}/${unit}${note}`;
}
