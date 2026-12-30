/** The finance charge rate is always a yearly rate (APR). Never shown as a monthly figure. */
export function financeRateLabel(annualRate: number): string {
  return `${annualRate}% APR (per year)`;
}
