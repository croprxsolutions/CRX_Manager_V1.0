import type { BelowCostApprovalDetail, BelowCostApprovalError, BelowCostLine } from '../types';
export type { BelowCostApprovalDetail, BelowCostApprovalError, BelowCostLine } from '../types';

const BELOW_COST_PREFIXES = {
  BELOW_COST_CONTEXT_REQUIRED: 'context',
  BELOW_COST_ADMIN_REQUIRED: 'admin',
  BELOW_COST_REASON_REQUIRED: 'reason',
} as const;

export class BelowCostApprovalHandledError extends Error {
  constructor() {
    super('Below-cost approval was handled in the UI');
    this.name = 'BelowCostApprovalHandledError';
  }
}

export function isBelowCostApprovalHandledError(error: unknown): boolean {
  return error instanceof BelowCostApprovalHandledError;
}

type ErrorLike = {
  message?: unknown;
  details?: unknown;
  hint?: unknown;
  error_description?: unknown;
};

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nullableInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function parseDetail(raw: string): BelowCostApprovalDetail | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const detail = value as Record<string, unknown>;
    const rawLines: unknown[] = Array.isArray(detail.lines) ? detail.lines : [];
    const lines = rawLines.flatMap((line: unknown): BelowCostLine[] => {
      if (!line || typeof line !== 'object') return [];
      const row = line as Record<string, unknown>;
      const price = nullableInteger(row.unit_price_cents);
      const cost = nullableInteger(row.locked_unit_cost_cents);
      const shortfall = nullableInteger(row.line_shortfall_cents);
      const quantity = typeof row.quantity === 'number' && Number.isFinite(row.quantity) ? row.quantity : null;
      return price !== null && cost !== null && shortfall !== null && quantity !== null
        ? [{
            line_id: nullableString(row.line_id),
            product_id: nullableString(row.product_id),
            product_name: nullableString(row.product_name),
            unit_price_cents: price,
            locked_unit_cost_cents: cost,
            quantity,
            line_shortfall_cents: shortfall,
            per: row.per === 'line' ? 'line' : 'unit',
          }]
        : [];
    });
    return {
      operation: nullableString(detail.operation),
      entity_type: nullableString(detail.entity_type),
      entity_id: nullableString(detail.entity_id),
      line_id: nullableString(detail.line_id),
      product_id: nullableString(detail.product_id),
      product_name: nullableString(detail.product_name),
      unit_price_cents: nullableInteger(detail.unit_price_cents),
      locked_unit_cost_cents: nullableInteger(detail.locked_unit_cost_cents),
      zero_line_product_names: Array.isArray(detail.zero_lines)
        ? detail.zero_lines
            .map((line: unknown) => (line && typeof line === 'object'
              ? nullableString((line as Record<string, unknown>).product_name)
              : null))
            .filter((name): name is string => name !== null)
        : [],
      zero_lines: Array.isArray(detail.zero_lines)
        ? detail.zero_lines.flatMap((line: unknown) => {
            if (!line || typeof line !== 'object') return [];
            const row = line as Record<string, unknown>;
            const lineId = nullableString(row.line_id);
            const productId = nullableString(row.product_id);
            return lineId && productId
              ? [{
                  line_id: lineId,
                  product_id: productId,
                  product_name: nullableString(row.product_name),
                  kind: nullableString(row.kind),
                  cost_cents: nullableInteger(row.cost_cents),
                  basis: nullableString(row.basis),
                }]
              : [];
          })
        : [],
      lines,
      // A line the screen cannot show exactly (bad shape, or cents beyond JavaScript's safe range) still counts.
      more_count: (nullableInteger(detail.more_count) ?? 0) + rawLines.length - lines.length,
      total_shortfall_cents: nullableInteger(detail.total_shortfall_cents),
      shown: typeof detail.shown === 'string' && /^[0-9a-f]{32}$/.test(detail.shown) ? detail.shown : null,
    };
  } catch {
    return null;
  }
}

/** Parse the fail-closed PostgreSQL below-cost error without throwing. */
export function parseBelowCostApprovalError(error: unknown): BelowCostApprovalError | null {
  const candidate = error as ErrorLike | null;
  const texts = error instanceof Error
    ? [error.message]
    : [candidate?.message, candidate?.details, candidate?.hint, candidate?.error_description]
        .filter((value): value is string => typeof value === 'string');

  for (const text of texts) {
    const normalized = text.trim();
    for (const [prefix, kind] of Object.entries(BELOW_COST_PREFIXES)) {
      const marker = `${prefix}:`;
      if (normalized.startsWith(marker)) {
        return { kind, detail: parseDetail(normalized.slice(marker.length).trim()) };
      }
    }
  }
  return null;
}

const APPROVAL_NOTE_PREFIX = 'Below-cost approved:';

function addReasonToJson(value: unknown, reason: string): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => (
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? { ...entry, below_cost_reason: reason }
        : entry
    ));
  }
  if (value && typeof value === 'object') return { ...value, below_cost_reason: reason };
  return value;
}

type BelowCostOperation =
  | 'create_direct_order'
  | 'create_rush_order'
  | 'bulk_import_order'
  | 'update_order_items'
  | 'price_order'
  | 'save_invoice'
  | 'save_quote'
  | 'convert_quote_to_order'
  | 'draw_down_quote'
  | 'restore_quote_version'
  | 'duplicate_quote'
  | 'create_invoice_from_blend_ticket';

/**
 * `detail` is the refusal the approved reason answers (null on the first attempt), so a caller
 * can send back exactly what the admin was shown.
 */
export type BelowCostApprovalRunner = <T>(
  attempt: (reason: string | null, detail: BelowCostApprovalDetail | null) => PromiseLike<T>,
  options?: BelowCostApprovalOptions,
) => Promise<T>;

/**
 * Decisions 8 + 15 (Mason, 2026-11-22/23): a screen can mark the line a rep's save was refused on, and can fill the
 * admin's approval box with the reason already typed for that price change (the admin confirms or edits it).
 */
export interface BelowCostApprovalOptions {
  onAdminRequired?: (detail: BelowCostApprovalDetail | null) => void;
  initialReason?: (detail: BelowCostApprovalDetail | null) => string | null;
  /** False once the save's screen has left (another invoice opened): its answer then shows and retries nothing. */
  isCurrent?: () => boolean;
  /** Closes this request's open prompt when its screen leaves. */
  signal?: AbortSignal;
  /**
   * F7 (Mason, 2026-12-25): the reason already typed in this sitting, when it covers every line of this refusal; the
   * save is then sent again with it and no prompt opens. Asked once per save: a list that changed again is prompted.
   */
  reuseReason?: (detail: BelowCostApprovalDetail | null) => string | null;
}

/**
 * The reason to send for an approval typed against `detail`: ends with " [shown:<fingerprint>]" when
 * the refusal carried one, so the database saves only if the list is still the one shown (#2617).
 */
export function reasonBoundToShownList(reason: string, detail: BelowCostApprovalDetail | null): string {
  return detail?.shown ? `${reason} [shown:${detail.shown}]` : reason;
}

/** The reason as the admin typed it, without the marker reasonBoundToShownList added for `detail`. */
export function reasonAsTyped(bound: string, detail: BelowCostApprovalDetail | null): string {
  const marker = reasonBoundToShownList('', detail);
  return marker && bound.endsWith(marker) ? bound.slice(0, -marker.length) : bound;
}

/**
 * F7 (Mason, 2026-12-25): what one admin approved in one sitting on one booking: the lines of the last quote save,
 * under the reason typed for them. It lives only in the open screen, so a page reload asks again. The database still
 * checks for an admin and logs its own approval row on every save.
 */
export interface BelowCostSitting {
  quoteId: string;
  customerId: string;
  userId: string;
  reason: string;
  /** By saved quote line id. */
  lines: ReadonlyMap<string, { productId: string; priceCents: number; costCents: number; quantity: number }>;
}
type SittingScope = Pick<BelowCostSitting, 'quoteId' | 'customerId' | 'userId'>;
type ListedLine = BelowCostLine & { line_id: string; product_id: string };

/** The refusal's lines when it names every one exactly and has a fingerprint to answer; otherwise null. */
function exactLines(detail: BelowCostApprovalDetail | null): ListedLine[] | null {
  return detail?.shown && detail.more_count === 0 && detail.lines.length > 0
    && detail.lines.every((line): line is ListedLine => !!line.line_id && !!line.product_id && line.per === 'unit')
    ? detail.lines as ListedLine[]
    : null;
}

const sameSitting = (sitting: BelowCostSitting | null, scope: SittingScope): sitting is BelowCostSitting => !!sitting
  && sitting.quoteId === scope.quoteId && sitting.customerId === scope.customerId && sitting.userId === scope.userId;

/** The sitting's reason for the next quote save: every listed line is one it approved, at the same price and cost, for no more units. */
export function sittingReasonForSave(
  sitting: BelowCostSitting | null,
  scope: SittingScope,
  detail: BelowCostApprovalDetail | null,
): string | null {
  const lines = exactLines(detail);
  if (!lines || !sameSitting(sitting, scope)) return null;
  return lines.every((line) => {
    const approved = sitting.lines.get(line.line_id);
    return !!approved && approved.productId === line.product_id && approved.priceCents === line.unit_price_cents
      && approved.costCents === line.locked_unit_cost_cents && line.quantity <= approved.quantity;
  }) ? sitting.reason : null;
}

/**
 * The sitting's reason for an order made from the quote. An order line does not name its quote line, so every saved
 * quote line it could be (same product and price) must be approved at its cost, and together the order's lines may
 * take no more units than were approved.
 */
export function sittingReasonForOrder(
  sitting: BelowCostSitting | null,
  scope: SittingScope,
  detail: BelowCostApprovalDetail | null,
  savedLines: Iterable<{ id: string; productId: string; price: number }>,
): string | null {
  const lines = exactLines(detail);
  if (!lines || !sameSitting(sitting, scope)) return null;
  const quoteLines = [...savedLines];
  return lines.every((line) => {
    const sources = quoteLines.filter((saved) => saved.productId === line.product_id
      && Math.round(saved.price * 100) === line.unit_price_cents);
    const approved = sources.map((saved) => sitting.lines.get(saved.id));
    if (approved.length === 0 || !approved.every((a) => a && a.priceCents === line.unit_price_cents
      && a.costCents === line.locked_unit_cost_cents)) return false;
    const ordered = lines.filter((other) => other.product_id === line.product_id
      && other.unit_price_cents === line.unit_price_cents).reduce((sum, other) => sum + other.quantity, 0);
    return ordered <= approved.reduce((sum, a) => sum + (a?.quantity ?? 0), 0);
  }) ? sitting.reason : null;
}

/**
 * The sitting after a quote save: exactly the lines that save was approved for, so a line whose price or cost moved
 * away in between is asked about again. `reused` is the sitting whose reason this save was sent with (null when the
 * admin typed one): its approved quantities stand. A line saved for the first time got its id only now, so it is
 * matched by product, price and quantity, and left out (asked again) when that is not certain.
 */
export function sittingAfterSave(
  scope: SittingScope,
  approval: { reason: string; detail: BelowCostApprovalDetail; reused: BelowCostSitting | null } | null,
  savedLines: Array<{ id: string; productId: string; price: number; units: number | null; isNew: boolean }>,
): BelowCostSitting | null {
  const listed = approval && exactLines(approval.detail);
  if (!approval || !listed) return null;
  const lines = new Map<string, { productId: string; priceCents: number; costCents: number; quantity: number }>();
  const add = (id: string, line: ListedLine) => lines.set(id, {
    productId: line.product_id, priceCents: line.unit_price_cents, costCents: line.locked_unit_cost_cents,
    quantity: approval.reused?.lines.get(id)?.quantity ?? line.quantity,
  });
  const known = new Set(savedLines.filter((saved) => !saved.isNew).map((saved) => saved.id));
  const unnamed = listed.filter((line) => !known.has(line.line_id));
  listed.filter((line) => known.has(line.line_id)).forEach((line) => add(line.line_id, line));
  for (const line of unnamed) {
    const alike = unnamed.filter((other) => other.product_id === line.product_id
      && other.unit_price_cents === line.unit_price_cents && other.quantity === line.quantity);
    const made = savedLines.filter((saved) => saved.isNew && saved.productId === line.product_id
      && Math.round(saved.price * 100) === line.unit_price_cents && saved.units === line.quantity);
    if (made.length === alike.length && alike.every((other) => other.locked_unit_cost_cents === line.locked_unit_cost_cents)) {
      made.forEach((saved) => add(saved.id, line));
    }
  }
  return { ...scope, reason: approval.reason, lines };
}

/** Add a fresh approval reason using the authoritative wrapper's exact transport. */
export function withBelowCostReason<T extends Record<string, unknown>>(
  operation: BelowCostOperation,
  args: T,
  reason: string | null,
): T {
  if (operation === 'create_direct_order' || operation === 'bulk_import_order') {
    // Order notes are saved where sales reps read them, so the reason (and its shown-list marker) travels in its own
    // argument, and an older approval line is dropped from the notes so it cannot approve anything (#2742).
    const notes = typeof args.p_notes === 'string' && args.p_notes.includes(APPROVAL_NOTE_PREFIX)
      ? { ...args, p_notes: stripBelowCostApprovalNote(args.p_notes) }
      : args;
    return (reason ? { ...notes, p_below_cost_reason: reason } : notes) as T;
  }
  if (!reason) return args;
  switch (operation) {
    case 'create_rush_order':
    case 'update_order_items':
    case 'price_order':
    case 'save_invoice':
      return { ...args, p_items: addReasonToJson(args.p_items, reason) } as T;
    case 'save_quote':
      return { ...args, p_sections: addReasonToJson(args.p_sections, reason) } as T;
    case 'convert_quote_to_order':
    case 'draw_down_quote':
    case 'restore_quote_version':
    case 'duplicate_quote':
    case 'create_invoice_from_blend_ticket':
      return { ...args, p_below_cost_reason: reason } as T;
  }
}

/**
 * Remembers the below-cost reason approved under each retry key. The approved attempt adds the
 * reason to the request, so a retry under the same key must send it again or it no longer matches
 * the request the key committed, and an intent-bound replay is refused. Returns the reason to send:
 * a fresh one is recorded for its key; without one, the key's earlier reason (or null) is reused.
 */
export function createBelowCostReasonMemo(): ((key: string, reason: string | null) => string | null) & { forget: (key: string) => void } {
  const approved = new Map<string, string>();
  const reasonFor = (key: string, reason: string | null) => {
    if (reason) {
      approved.set(key, reason);
      return reason;
    }
    return approved.get(key) ?? null;
  };
  // A refused or abandoned approval committed nothing, so it must not ride along on the next try (#2617).
  return Object.assign(reasonFor, { forget: (key: string) => { approved.delete(key); } });
}

/** Remove the internal marker before order notes are rendered for a customer. */
export function stripBelowCostApprovalNote(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const visible = notes
    // PostgreSQL also ends a line at a lone carriage return, which a pasted or imported note can hold.
    .split(/\r\n|\r|\n/)
    .filter((line) => !line.trimStart().startsWith(APPROVAL_NOTE_PREFIX))
    .join('\n')
    .trim();
  return visible || null;
}
