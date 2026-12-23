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

/** By line position: what the recipe keeps for a line that was set by its total. */
export type RecipeTotalChoices = Readonly<Record<number, 'total' | 'rate'>>;

/** A line set by its total also shows the rate it works out to, so only the user can say which is meant. */
export function needsTotalChoice(row: RecipeTotalLine): boolean {
  return Boolean(row.product_id) && row.driver === 'qty' && row.rate_per_acre.trim() !== '';
}

/**
 * Save as Recipe: a line set by its total can go into the recipe as that total or as the rate it works
 * out to on this job's acres. The two apply different amounts on another job, so neither is assumed.
 */
export function RecipeFixedTotals({ rows, choices, onChange, disabled }: {
  rows: RecipeTotalLine[];
  choices: RecipeTotalChoices;
  onChange: (next: RecipeTotalChoices) => void;
  disabled: boolean;
}) {
  const lines = rows.map((row, index) => ({ row, index }))
    .filter(({ row }) => row.product_id && (needsTotalChoice(row) || row.rate_per_acre.trim() === ''));
  if (lines.length === 0) return null;
  const option = (index: number, value: 'total' | 'rate', text: string) => (
    <label className="flex items-center gap-2">
      <input type="radio" name={`recipe-total-${index}`} checked={choices[index] === value} disabled={disabled}
        onChange={() => onChange({ ...choices, [index]: value })} />
      {text}
    </label>
  );
  return (
    <div className="space-y-2 text-sm text-secondary">
      <p className="text-xs font-medium">These lines were set by their total. Choose what the next job uses.</p>
      {lines.map(({ row, index }) => {
        const total = `${row.quantity} ${row.unit} on every job, whatever its acres`;
        return needsTotalChoice(row) ? (
          <fieldset key={index} className="space-y-1">
            <legend className="font-medium">{row.product_name}</legend>
            {option(index, 'total', total)}
            {option(index, 'rate', `${row.rate_per_acre} ${baseUnitOfRate(row.rate_unit)} per acre`)}
          </fieldset>
        ) : (
          <p key={index}><span className="font-medium">{row.product_name}</span>: {total} (it has no rate)</p>
        );
      })}
    </div>
  );
}
