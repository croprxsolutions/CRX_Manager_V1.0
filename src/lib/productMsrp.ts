import { formatExactCents } from './money';
import { isWholeCentDollarInput, parseDollarsToCents } from './parseCents';

export const MSRP_INPUT_ERROR = 'Enter an MSRP from $0 to $1,000,000.00 with up to two decimal places, or leave it blank.';

/** Null clears the MSRP. Undefined means the input was refused. */
export function parseMsrpCents(input: string): number | null | undefined {
  const text = input.trim();
  if (!text) return null;
  if (!isWholeCentDollarInput(text)) return undefined;
  const cents = parseDollarsToCents(text);
  return cents !== null && cents <= 100_000_000 ? cents : undefined;
}

export function formatMsrp(cents: number): string {
  return formatExactCents(BigInt(cents));
}
