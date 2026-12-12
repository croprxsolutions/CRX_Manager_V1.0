import type { SalesSummaryRow } from '../types';

/** get_sales_report_with_total's reply: every group plus the distinct orders behind them (#2969). */
export interface SalesReportWithTotal {
  groups: SalesSummaryRow[];
  order_total: number;
}

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// The server rounds every line to cents, so sums of revenue, cost and profit are whole cents.
// The allowance grows with the amount, because large dollar values carry more float error.
const isCents = (v: unknown): v is number =>
  isAmount(v) && Math.abs(v * 100 - Math.round(v * 100)) <= 1e-6 + Math.abs(v * 100) * Number.EPSILON * 8;
// Admins get cost, profit and margin together; sales reps get none of them.
const adminFieldsOk = (r: Record<string, unknown>) =>
  (r.total_cost === null && r.total_profit === null && r.margin_pct === null)
  || (isCents(r.total_cost) && isCents(r.total_profit) && isAmount(r.margin_pct));

const isPositiveCount = (v: unknown): v is number => isCount(v) && v >= 1;

/** One group row has every field the screen reads, with the right type. */
function isGroupRow(g: unknown): g is SalesSummaryRow {
  if (typeof g !== 'object' || g === null) return false;
  const r = g as Record<string, unknown>;
  const idOk = r.group_id === null || typeof r.group_id === 'string';
  const amountsOk = isAmount(r.total_quantity) && isCents(r.total_revenue);
  const adminOk = adminFieldsOk(r);
  // Every order in a group has at least one line in it.
  const countsOk = isPositiveCount(r.order_count) && isPositiveCount(r.line_count) && r.order_count <= r.line_count;
  return typeof r.group_key === 'string' && idOk && amountsOk && adminOk && countsOk;
}

// An order has one date and one sales rep, so it lands in exactly one month or rep group.
const ONE_GROUP_PER_ORDER = new Set(['month', 'sales_rep']);

/** True when every group appears once (the server groups by key and id). */
const groupsAreUnique = (groups: SalesSummaryRow[]) =>
  new Set(groups.map((g) => `${g.group_key}\u0000${g.group_id ?? ''}`)).size === groups.length;

/**
 * Checks the reply before the screen shows it; returns null for anything malformed or
 * self-contradictory, so the report shows an error instead of wrong totals.
 */
export function parseSalesReportWithTotal(data: unknown, groupBy: string): SalesReportWithTotal | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const { groups, order_total: total } = data as Record<string, unknown>;
  if (!Array.isArray(groups) || !isCount(total) || !groups.every(isGroupRow) || !groupsAreUnique(groups)) return null;
  // Cost fields come for every group or for none: a mix would add missing profit as zero.
  if (new Set(groups.map((g) => g.total_cost === null)).size > 1) return null;
  const max = groups.reduce((m, g) => Math.max(m, g.order_count), 0);
  const sum = groups.reduce((a, g) => a + g.order_count, 0);
  // Each order is in at least one group and counted once overall.
  if (total < max || total > sum) return null;
  if (ONE_GROUP_PER_ORDER.has(groupBy) && total !== sum) return null;
  return { groups, order_total: total };
}
