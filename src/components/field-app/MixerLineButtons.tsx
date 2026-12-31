import { Plus } from 'lucide-react';
import Button from '../ui/Button';
import { placeLabel, productLabel, substituteLabel, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

interface MixerLineButtonsProps {
  id: string;
  heading: string;
  /** Ready-made rows. A tap puts one on the tank as it is, so nothing is worked out from a product's name. */
  rows: DraftInput[];
  products: Choice[];
  warehouses: Choice[];
  jobLabel: (jobId: string | null) => string;
  disabled: boolean;
  onAdd: (row: DraftInput) => void;
  /** Says which products the tank has already, so nobody has to tap to find out. */
  onTank?: (row: DraftInput) => boolean;
}

/** One button for each row that can go on the tank. Rows that would read the same also show what sets them apart. */
export default function MixerLineButtons({ id, heading, rows, products, warehouses, jobLabel, disabled, onAdd, onTank }: MixerLineButtonsProps) {
  if (rows.length === 0) return null;
  const short = (row: DraftInput) => [productLabel(row.product_id, row.product_name, products), row.job_id ? jobLabel(row.job_id) : 'Not on the plan',
    substituteLabel(row), row.source_label && `Source: ${row.source_label}`].filter(Boolean).join(' · ');
  const full = (row: DraftInput) => [short(row), (row.amount || !row.product_id) && `${row.amount} ${row.unit}`.trim(), placeLabel(row, warehouses),
    row.rate_per_acre != null && `${row.rate_per_acre} ${row.rate_unit ?? ''}`].filter(Boolean).join(' · ');
  const label = (row: DraftInput) => {
    // One that was typed in here and taken off shows its amount: that is what a tap brings back.
    if (row.added !== 'unplanned' && !(row.added && row.amount.trim()) && rows.filter((other) => short(other) === short(row)).length === 1) return short(row);
    const same = rows.filter((other) => full(other) === full(row));
    return same.length === 1 ? full(row) : `${full(row)} · ${same.indexOf(row) + 1} of ${same.length}`;
  };
  return (
    <div role="group" aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-medium text-secondary">{heading}</h3>
      <div className="flex flex-wrap gap-3">
        {rows.map((row) => (
          <Button key={row.key} variant="secondary" size="lg" disabled={disabled} icon={<Plus className="h-5 w-5 shrink-0" />} onClick={() => onAdd(row)}>
            <span className="text-left">{label(row)}{onTank?.(row) && ' · Already on this tank'}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
