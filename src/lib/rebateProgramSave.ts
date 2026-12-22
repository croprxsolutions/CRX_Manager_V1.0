import { isWholeCentDollarInput, MONEY_PRECISION_MESSAGE, parseDollarsToCents } from './parseCents';

/** The stored rebate amount is numeric(10,2): at most 99,999,999.99. */
const MAX_REBATE_AMOUNT_CENTS = 9_999_999_999;

export type RebateAmountResult = { ok: true; dollars: number } | { ok: false; message: string };

/**
 * The typed Rebate Amount ($) as exact dollars, or the reason it was refused.
 * Blank means no amount (0), as before. A fraction of a cent (such as 0.015) is refused, never
 * rounded: the database column holds whole cents, so it would otherwise save as 0.02 silently.
 */
export function parseRebateAmount(input: string): RebateAmountResult {
  const value = input.trim();
  if (!value) return { ok: true, dollars: 0 };
  const cents = parseDollarsToCents(value);
  if (!isWholeCentDollarInput(value) || cents === null || cents > MAX_REBATE_AMOUNT_CENTS) {
    return {
      ok: false,
      message: `Rebate amount must be a dollar amount from $0.00 to $99,999,999.99. ${MONEY_PRECISION_MESSAGE}`,
    };
  }
  return { ok: true, dollars: cents / 100 };
}

export type OptionalDecimalResult = { ok: true; value: number | null } | { ok: false; message: string };

/**
 * A typed Rebate %, Min Volume or Max Volume: blank is "not set", otherwise a plain non-negative
 * number with at most two decimals that fits the column (`maxWhole` whole-number digits). More
 * decimals are refused, never rounded, so the stored value is always exactly what was typed.
 */
export function parseOptionalTwoDecimals(input: string, label: string, maxWhole: number): OptionalDecimalResult {
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  const pattern = new RegExp(`^(?:\\d{1,${maxWhole}}(?:\\.\\d{1,2})?|\\.\\d{1,2})$`);
  if (!pattern.test(value)) {
    return { ok: false, message: `${label} must be a number of at least 0 with no more than two decimal places.` };
  }
  return { ok: true, value: Number(value) };
}

export interface RebateProgramFields {
  program_name: string;
  manufacturer: string;
  season: number;
  product_id: string | null;
  rebate_type: string;
  rebate_amount: number;
  rebate_pct: number | null;
  min_volume: number | null;
  max_volume: number | null;
  start_date: string;
  end_date: string;
  notes: string | null;
}

const NUMERIC_FIELDS = ['rebate_amount', 'rebate_pct', 'min_volume', 'max_volume'] as const;
const EXACT_FIELDS = [
  'program_name', 'manufacturer', 'season', 'product_id', 'rebate_type', 'start_date', 'end_date', 'notes',
] as const;

/** Typed values are validated to two decimals, so the stored number must equal the sent one. */
function sameStoredNumber(stored: unknown, sent: unknown): boolean {
  if (stored === null || stored === undefined || sent === null || sent === undefined) {
    return (stored ?? null) === (sent ?? null);
  }
  const storedNumber = Number(stored);
  const sentNumber = Number(sent);
  return Number.isFinite(storedNumber) && Number.isFinite(sentNumber)
    && Math.abs(storedNumber - sentNumber) < 0.0005;
}

/**
 * True when a row read back from the database holds exactly what this Add form sent. Used after
 * the insert hits "id already exists": an earlier attempt of the same form saved the program and
 * only its reply was lost, so the retry reports it saved instead of creating a second one.
 */
export function savedProgramMatches(saved: unknown, sent: RebateProgramFields): boolean {
  if (!saved || typeof saved !== 'object') return false;
  const row = saved as Record<string, unknown>;
  const exactOk = EXACT_FIELDS.every((key) => (row[key] ?? null) === sent[key]);
  const numbersOk = NUMERIC_FIELDS.every((key) => sameStoredNumber(row[key], sent[key]));
  return exactOk && numbersOk;
}
