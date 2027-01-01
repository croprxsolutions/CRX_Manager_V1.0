import { calculateJobChemicalTotals, type JobChemicalPayloadSource } from '../../lib/jobChemicalPayload';
import { jobTotalUnknown } from '../../lib/jobPriceEntry';
import { sprayedQuantity } from '../../lib/sprayRecordFigures';
import type { SprayedAmounts } from './useSprayedAmounts';

const dollars = (cents: number) => `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
const acres = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 4 });

/** A line's sprayed amount as text, scaled and rounded as billing and stock do it, or null when it is the plan. */
function sprayedText(amounts: SprayedAmounts, quantity: string): string | null {
  if (amounts.kind !== 'sprayed' || quantity.trim() === '' || !Number.isFinite(Number(quantity))) return null;
  return String(sprayedQuantity(amounts.figures, Number(quantity)));
}

/** Under a line's Total Applied box, which keeps the plan: what a finished job really sprayed. */
export function SprayedLineAmount({ amounts, quantity, unit }: { amounts: SprayedAmounts; quantity: string; unit: string }) {
  const sprayed = sprayedText(amounts, quantity);
  return sprayed == null ? null : <p className="mt-1 text-xs font-medium text-nav-dark">Sprayed: {sprayed} {unit}</p>;
}

/** The job's cost and price totals. The planned totals are passed in, because the save stores those same numbers. A missing or unreadable amount makes its total unknown, never lower. */
export default function JobAmountTotals({ amounts, rows, planned, isAdmin, isCrew, costCalculatedOnSave }: {
  amounts: SprayedAmounts;
  rows: JobChemicalPayloadSource[];
  planned: { totalCostCents: number; totalPriceCents: number };
  isAdmin: boolean;
  isCrew: boolean;
  costCalculatedOnSave: boolean;
}) {
  const noCost = jobTotalUnknown(rows, 'cost_per_unit_cents');
  const noPrice = jobTotalUnknown(rows, 'price_per_unit_cents');
  const costText = (label: string, cents: number) => {
    if (noCost) return `${label}Total Cost: unknown until every cost is entered`;
    return costCalculatedOnSave ? 'Total cost is calculated on save.' : `${label}Total Cost: ${dollars(cents)}`;
  };
  const line = (label: string, totals: typeof planned, tone: string) => (
    <div className={`flex justify-between text-sm ${tone}`}>
      {isAdmin ? <span>{costText(label, totals.totalCostCents)}</span> : <span />}
      {!isCrew && <span>{label}Total Price: {noPrice ? 'unknown until every price is entered' : dollars(totals.totalPriceCents)}</span>}
    </div>
  );
  if (amounts.kind === 'sprayed') {
    const sprayed = calculateJobChemicalTotals(rows.map((row) => ({ ...row, quantity: sprayedText(amounts, row.quantity) ?? row.quantity })));
    return (
      <div className="space-y-1 pt-2">
        <p className="text-sm text-secondary">Sprayed {acres(amounts.figures.sprayedAcres)} of {acres(amounts.figures.plannedAcres ?? 0)} planned acres.{!isCrew && " The sprayed totals use this job's saved prices, so its invoice can differ."}</p>
        {!isCrew && line('Sprayed ', sprayed, 'font-medium text-nav-dark')}
        {!isCrew && line('Planned ', planned, 'text-secondary')}
      </div>
    );
  }
  return (
    <div className="space-y-1 pt-2">
      {amounts.kind === 'reading' && <p className="text-sm text-secondary">These are the planned amounts. Reading what was sprayed...</p>}
      {amounts.kind === 'unknown' && <p className="text-sm text-amber-900">What was sprayed could not be read, so these are the planned amounts.</p>}
      {amounts.kind === 'planned_only' && <p className="text-sm text-secondary">These are the planned amounts, not what was sprayed.</p>}
      {line(amounts.kind === 'plan' ? '' : 'Planned ', planned, 'text-secondary')}
    </div>
  );
}
