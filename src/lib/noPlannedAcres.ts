import type { FieldViewJobCard } from './dispatchDisplay';

export interface JobProductLine {
  quantity: number | null;
  unit: string | null;
  /** The grower's own product: never billed and never taken from stock. */
  customer_supplied: boolean | null;
}

const isZero = (acres: number | null) => acres !== null && Number(acres) === 0;

/**
 * What My Day says before a job with product but no planned acres is completed (Mason, 2026-12-26: warn, never stop).
 * The server scales each product by sprayed / planned acres over the whole job; with a plan of 0 it bills the full typed
 * amount. A blank plan is saved as 0. Anything unknown says nothing: an acreage that is null (an old job, where the server
 * falls back to the field's own size) and products that were not read (undefined). So do 0 acres sprayed: the server
 * refuses those, so nothing is billed.
 */
export function noPlannedAcresWarning(
  card: Pick<FieldViewJobCard, 'job_total_acres' | 'locations'>,
  products: JobProductLine[] | undefined,
  acresSprayed: number,
): string | null {
  // The job's total covers fields given to someone else; one planned field gives the whole job a plan.
  if (!isZero(card.job_total_acres) || !card.locations.every((l) => isZero(l.location_acres))) return null;
  const billed = (products ?? []).filter((p) => Number(p.quantity) > 0 && !p.customer_supplied);
  if (billed.length === 0 || !(acresSprayed > 0)) return null;
  const [only] = billed;
  const amount = billed.length > 1 ? 'full product amounts'
    : only.unit ? `full ${only.quantity} ${only.unit}` : 'full product amount';
  return `No planned acres on this job, so the ${amount} will be billed. Tell the office if you sprayed less.`;
}
