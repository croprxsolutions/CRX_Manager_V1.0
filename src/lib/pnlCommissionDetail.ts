// The entries behind the P&L's Commissions line (get_pnl_commission_detail, 20270509130000): reading the answer.
// Nothing here works out a commission. An answer that is not exactly what was asked for is refused whole.
import { formatExactUSD } from './money';
import { parseDollarsToCentsSigned } from './parseCents';
import type { PnLRow } from '../types';

export interface PnlCommissionEntry {
  /** earned: billed that day. return: taken back (negative) or given back (positive) after a return. */
  kind: 'earned' | 'return';
  /** Unique together with kind. */
  id: string;
  /** The day it counts in the P&L. */
  date: string;
  rep: string | null;
  order_id: string | null;
  order_number: string | null;
  job_id: string | null;
  job_number: string | null;
  /** The sale's invoices counted that day; empty for a return, which the database records by order. */
  invoices: { id: string; number: string | null }[];
  amount_cents: number;
}

export interface PnlCommissionDetail {
  earnedCents: number;
  adjustmentCents: number;
  netCents: number;
  /** The whole P&L from the same reading, so the report and its detail are never from two moments. */
  pnl: PnLRow[];
  entries: PnlCommissionEntry[];
}

export const COMMISSIONS_LINE = 'Commissions';
/** Every line of the P&L, in the order it shows them. */
const PNL_LINES = ['Revenue', 'Cost of Goods Sold', 'Gross Profit', COMMISSIONS_LINE, 'Net Profit'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
/** Midnight UTC of a YYYY-MM-DD day, in the year as written: 0027 is not 1927, and 10000 comes after 2027. */
export function dayAt(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, date);
  return at;
}
/** A day that exists, written YYYY-MM-DD. */
const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4,6}-\d{2}-\d{2}$/.test(v)) return false;
  const at = dayAt(v);
  return at.getUTCMonth() + 1 === Number(v.slice(-5, -3)) && at.getUTCDate() === Number(v.slice(-2));
};
const isCents = (v: unknown): v is number => Number.isSafeInteger(v);

function refuse(why: string): never {
  throw new Error(`P&L commission detail refused: ${why}`);
}

function readEntry(value: unknown, startDate: string, endDate: string): PnlCommissionEntry {
  if (!isRecord(value)) refuse('an entry is not a record');
  const { kind, id, date, invoices, amount_cents: cents } = value;
  if ((kind !== 'earned' && kind !== 'return') || typeof id !== 'string' || id === '') refuse('an entry has no kind or id');
  if (!isDay(date) || dayAt(date) < dayAt(startDate) || dayAt(date) > dayAt(endDate)) refuse('an entry is outside the dates');
  if (!isCents(cents)) refuse('an entry amount is not whole cents');
  if (![value.rep, value.order_id, value.order_number, value.job_id, value.job_number].every(isTextOrNull)) refuse('an entry label is not text');
  if (!Array.isArray(invoices) || !invoices.every((i) => isRecord(i) && typeof i.id === 'string' && i.id !== '' && isTextOrNull(i.number))) refuse('an entry has no invoice list');
  // As the database writes them: no empty entry, a sale earns on its invoices, and a return is recorded by order, not invoice.
  if (cents === 0 || (kind === 'earned' ? cents < 0 || invoices.length === 0 : invoices.length > 0)) refuse('an entry is not one of its kind');
  return value as unknown as PnlCommissionEntry;
}

/** Added up exactly, however large the parts are. */
export const sumCents = (entries: PnlCommissionEntry[]): bigint => entries.reduce((sum, e) => sum + BigInt(e.amount_cents), 0n);

/** The P&L of the same reading: every line, in whole cents, each profit its own subtraction, and this net commission. */
function readPnl(value: unknown, net: number): PnLRow[] {
  if (!Array.isArray(value) || !value.every((r) => isRecord(r) && typeof r.line_item === 'string'
    && Number.isFinite(r.amount) && Number.isFinite(r.pct_of_revenue))) refuse('the P&L rows are missing');
  if (value.some((r: PnLRow) => formatExactUSD(r.amount) === 'Invalid amount')) refuse('a P&L amount is not whole cents');
  // This replaces the P&L on the page, so a missing, repeated or unknown line may not get through.
  if (value.length !== PNL_LINES.length || value.some((r: PnLRow, i) => r.line_item !== PNL_LINES[i])) refuse('the P&L lines are not complete');
  const [revenue, cost, gross, commissions, profit] = value.map((r: PnLRow) => parseDollarsToCentsSigned(String(r.amount)) ?? NaN);
  if (commissions !== net) refuse('the total is not the P&L line');
  if (revenue - cost !== gross || gross - commissions !== profit) refuse('the P&L does not add up');
  // Each share of revenue is the database's, to one decimal: 100 for revenue itself, and 0 when there is none to share.
  const parts = [revenue, cost, gross, commissions, profit];
  if (value.some((r: PnLRow, i) => Math.abs(r.pct_of_revenue - (i === 0 ? 100 : revenue > 0 ? (parts[i] / revenue) * 100 : 0)) > 0.051)) refuse('a share of revenue is wrong');
  return value as PnLRow[];
}

/** The server's answer for these dates, or an error when it is malformed, for other dates, or does not add up. */
export function readPnlCommissionDetail(data: unknown, startDate: string, endDate: string): PnlCommissionDetail {
  if (!isRecord(data)) refuse('no answer');
  if (data.start_date !== startDate || data.end_date !== endDate) refuse('the answer is for other dates');
  const { earned_cents: earned, adjustment_cents: adjustments, net_cents: net } = data;
  if (!isCents(earned) || !isCents(adjustments) || !isCents(net)) refuse('a total is not whole cents');
  if (!Array.isArray(data.entries)) refuse('no entries');
  const entries = data.entries.map((e) => readEntry(e, startDate, endDate));
  if (new Set(entries.map((e) => `${e.kind}:${e.id}`)).size !== entries.length) refuse('an entry is listed twice');
  const sum = (kind: PnlCommissionEntry['kind']) => sumCents(entries.filter((e) => e.kind === kind));
  if (sum('earned') !== BigInt(earned) || sum('return') !== BigInt(adjustments) || sumCents(entries) !== BigInt(net)) refuse('the entries do not add up');
  return { earnedCents: earned, adjustmentCents: adjustments, netCents: net, pnl: readPnl(data.pnl, net), entries };
}

/** What an adjustment did. The database keeps no reason for it, so none is claimed. */
export function entryLabel(entry: PnlCommissionEntry): 'Earned' | 'Taken back' | 'Given back' {
  if (entry.kind === 'earned') return 'Earned';
  return entry.amount_cents < 0 ? 'Taken back' : 'Given back';
}

/** Entries naming the text in the rep, order, job, invoice or label. */
export function searchEntries(entries: PnlCommissionEntry[], search: string): PnlCommissionEntry[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter((e) => [e.rep, e.order_number, e.job_number, entryLabel(e), ...e.invoices.map((i) => i.number)]
    .some((text) => text?.toLowerCase().includes(needle)));
}
