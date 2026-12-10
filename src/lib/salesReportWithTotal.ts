import type { SalesSummaryRow } from '../types';

/** get_sales_report_with_total's reply: every group plus the distinct orders behind them (#2969). */
export interface SalesReportWithTotal {
  groups: SalesSummaryRow[];
  order_total: number;
}

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isAmountOrNull = (v: unknown) => v === null || isAmount(v);

/**
 * Checks the reply before the screen shows it; returns null for anything malformed or
 * self-contradictory, so the report shows an error instead of wrong totals.
 */
export function parseSalesReportWithTotal(data: unknown): SalesReportWithTotal | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const { groups, order_total: total } = data as Record<string, unknown>;
  if (!Array.isArray(groups) || !isCount(total)) return null;
  let sum = 0;
  let max = 0;
  for (const g of groups) {
    if (typeof g !== 'object' || g === null) return null;
    const r = g as Record<string, unknown>;
    if (typeof r.group_key !== 'string' || !(r.group_id === null || typeof r.group_id === 'string')
      || !isAmount(r.total_quantity) || !isAmount(r.total_revenue)
      || !isAmountOrNull(r.total_cost) || !isAmountOrNull(r.total_profit) || !isAmountOrNull(r.margin_pct)
      || !isCount(r.order_count) || r.order_count < 1 || !isCount(r.line_count) || r.line_count < 1) return null;
    sum += r.order_count;
    max = Math.max(max, r.order_count);
  }
  // Each order is in at least one group and counted once overall.
  if (total < max || total > sum) return null;
  return { groups: groups as SalesSummaryRow[], order_total: total };
}
