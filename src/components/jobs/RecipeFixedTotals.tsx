import { baseUnitOfRate } from '../../lib/chemCalculator';

interface RecipeTotalLine {
  product_id: string;
  product_name: string;
  quantity: string;
  unit: string;
  rate_per_acre: string;
  rate_unit: string;
  driver?: 'rate' | 'qty';
}

/**
 * Save as Recipe: a line driven by its total can go into the recipe as that fixed total or as the rate
 * it works out to on this job's acres. The two apply different amounts on another job, so it is shown.
 */
export function RecipeFixedTotals({ rows, fixed, onChange }: {
  rows: RecipeTotalLine[];
  fixed: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
}) {
  const lines = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.product_id && row.driver === 'qty');
  if (lines.length === 0) return null;
  const toggle = (index: number) => {
    const next = new Set(fixed);
    if (!next.delete(index)) next.add(index);
    onChange(next);
  };
  return (
    <fieldset className="space-y-1.5">
      <legend className="block text-xs font-medium text-secondary mb-1">Keep the same total on every job, whatever its acres</legend>
      {lines.map(({ row, index }) => (
        <label key={index} className="flex items-start gap-2 text-sm text-secondary">
          <input type="checkbox" className="mt-0.5" checked={fixed.has(index)} onChange={() => toggle(index)} />
          <span>
            {row.product_name}: {fixed.has(index)
              ? `always ${row.quantity} ${row.unit}`
              : `${row.rate_per_acre} ${baseUnitOfRate(row.rate_unit)} per acre`}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
