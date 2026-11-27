/**
 * A2 (Mason, 25 Nov): a return credits the exact posted invoice lines it reverses, oldest first. This previews what
 * create_return will price, from get_return_line_sources, by the same per-line formula as the database
 * (_return_lot_part_cents_20270315): a part of a line is that line's running total less what is already used of it,
 * never more than what is left. Display only: the database prices the return.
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

function partCents(lotUnits: bigint, lotCents: bigint, usedUnits: bigint, usedCents: bigint, takeUnits: bigint): bigint {
  const running = roundDiv(lotCents * (usedUnits + takeUnits), lotUnits) - usedCents;
  const left = lotCents - usedCents;
  const cents = running < left ? running : left;
  return cents > 0n ? cents : 0n;
}

/** `sources` are one order line's posted lines, oldest first, as get_return_line_sources returns them. */
export function previewReturnCredit(sources: ReturnLineSource[], qty: number): ReturnCreditPreview {
  let need = toUnits(qty);
  const parts: ReturnCreditPart[] = [];
  let total = 0n;
  for (const s of sources) {
    if (need <= 0n) break;
    if (s.on_draft) continue;
    const lotUnits = toUnits(s.lot_qty);
    const usedUnits = toUnits(s.used_qty);
    const free = lotUnits - usedUnits;
    if (lotUnits <= 0n || free <= 0n) continue;
    const take = free < need ? free : need;
    const cents = partCents(lotUnits, BigInt(s.lot_cents), usedUnits, BigInt(s.used_cents), take);
    parts.push({
      invoiceItemId: s.invoice_item_id,
      invoiceNumber: s.invoice_number,
      qty: fromUnits(take),
      cents: Number(cents),
      rateCents: Number(roundDiv(BigInt(s.lot_cents) * SCALE, lotUnits)),
    });
    total += cents;
    need -= take;
  }
  const onDrafts = sources.filter((s) => s.on_draft).reduce((sum, s) => sum + toUnits(s.lot_qty), 0n);
  const left = need > 0n ? need : 0n;
  const draft = left < onDrafts ? left : onDrafts;
  return { parts, draftQty: fromUnits(draft), unbilledQty: fromUnits(left - draft), totalCents: Number(total) };
}
