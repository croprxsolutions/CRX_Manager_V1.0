import { Plus } from 'lucide-react';
import Button from '../ui/Button';
import { newKey, type DraftInput } from './mixerLoadDraft';
import { MISSED_HEADING, missedLines, type TankLines } from './mixerTankLines';

interface MixerMissedProductsProps {
  rows: DraftInput[];
  tank: TankLines;
  jobLabel: (jobId: string | null) => string;
  disabled: boolean;
  onAdd: (row: DraftInput) => void;
}

/** Products the jobs planned that the tank does not list, one tap each. The amount starts blank: the mixer types what really went in. */
export default function MixerMissedProducts({ rows, tank, jobLabel, disabled, onAdd }: MixerMissedProductsProps) {
  // A line someone substituted for is accounted for, so it is offered only once a row has its product.
  const offered = missedLines(rows, tank).filter((line) => !line.job_chemical_id
    || !rows.some((row) => row.substitute_for === line.job_chemical_id) || rows.some((row) => row.product_id === line.product_id));
  if (offered.length === 0) return null;
  const short = (line: DraftInput) => `${line.product_name} · ${jobLabel(line.job_id)}${line.source_label ? ` · Source: ${line.source_label}` : ''}`;
  const full = (line: DraftInput) => [short(line), tank.warehouses.find((w) => w.id === line.warehouse_id)?.name,
    line.rate_per_acre != null && `${line.rate_per_acre} ${line.rate_unit ?? ''}`].filter(Boolean).join(' · ');
  return (
    <div role="group" aria-labelledby="missed-heading" className="space-y-2 pt-2">
      <h3 id="missed-heading" className="text-sm font-medium text-secondary">{MISSED_HEADING}</h3>
      <div className="flex flex-wrap gap-3">
        {offered.map((line) => (
          <Button key={`${line.job_id}-${line.job_chemical_id}-${line.product_id}`} variant="secondary" size="lg" disabled={disabled}
            icon={<Plus className="h-5 w-5 shrink-0" />} onClick={() => onAdd({ ...line, key: newKey(), amount: '', added: true, chosen: undefined })}>
            <span className="text-left">{offered.filter((other) => short(other) === short(line)).length > 1 ? full(line) : short(line)}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
