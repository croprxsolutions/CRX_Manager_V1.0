import { exactDecimalSum } from './chemCalculator';

const ACRE_SCALE = 6;
const MILLIONTHS_PER_ACRE = 10n ** BigInt(ACRE_SCALE);

/**
 * Total acres of the Field Profitability report, in whole millionths of an acre. The rows are added as
 * decimals: in binary 40.10 + 50.20 lands just above 90.30, which cost the footer a cent (#3406). The total is
 * then rounded because the report splits an invoice's acres across fields as repeating decimals
 * (66.66666666666667 + 33.333333333333336), whose leftover digits would cost the same cent. Stored acres
 * have two decimals, so the rounding never changes a real total.
 */
export function totalAcreMillionths(acres: number[]): bigint {
  const total = exactDecimalSum(acres);
  if (total === null) return 0n; // Only a non-finite number, which the report's JSON cannot carry.
  if (total.scale <= ACRE_SCALE) return total.coefficient * 10n ** BigInt(ACRE_SCALE - total.scale);
  const divisor = 10n ** BigInt(total.scale - ACRE_SCALE);
  return (total.coefficient + divisor / 2n) / divisor; // Acres are never negative.
}

export function acresFromMillionths(millionths: bigint): number {
  return Number(millionths) / Number(MILLIONTHS_PER_ACRE);
}

/** Whole cents per acre, cut toward zero like the report's own TRUNC per row; 0 when there are no acres. */
export function marginPerAcreCents(marginCents: number, acreMillionths: bigint): number {
  if (acreMillionths <= 0n) return 0;
  // BigInt division drops the fraction toward zero and has no -0, so a sub-cent loss shows $0.00.
  return Number((BigInt(marginCents) * MILLIONTHS_PER_ACRE) / acreMillionths);
}
