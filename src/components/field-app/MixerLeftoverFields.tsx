import { Check } from 'lucide-react';
import MixerField from './MixerField';
import { LEFTOVER_LABELS } from './mixerLoadDraft';
import type { LeftoverDisposition } from './mixerTabletApi';

interface MixerLeftoverFieldsProps {
  legend: string;
  disposition: LeftoverDisposition | '';
  gallons: string;
  onDisposition: (value: LeftoverDisposition | '') => void;
  onGallons: (value: string) => void;
  disabled?: boolean;
  optional?: boolean;
}

const CHOICES = Object.keys(LEFTOVER_LABELS) as LeftoverDisposition[];

/** Ran dry, carried, to tote or none, as large tap buttons; gallons only when some is left. */
export default function MixerLeftoverFields({ legend, disposition, gallons, onDisposition, onGallons, disabled, optional }: MixerLeftoverFieldsProps) {
  const needsGallons = disposition === 'carried' || disposition === 'to_tote';
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-secondary">{legend}</legend>
      <div className="flex flex-wrap gap-2" role="group" aria-label={legend}>
        {CHOICES.map((choice) => {
          const selected = disposition === choice;
          return (
            <button
              key={choice}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onDisposition(selected && optional ? '' : choice)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-4 text-base font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green focus-visible:ring-offset-2 disabled:opacity-50 ${
                selected ? 'border-crx-green bg-crx-green-light text-nav-dark' : 'border-gray-300 bg-white text-nav-dark hover:bg-gray-50'
              }`}
            >
              {selected && <Check className="h-4 w-4 text-crx-green" aria-hidden="true" />}
              {LEFTOVER_LABELS[choice]}
            </button>
          );
        })}
      </div>
      {needsGallons && (
        <MixerField label="Gallons left" width="w-48" numeric value={gallons} onChange={onGallons} disabled={disabled} />
      )}
    </fieldset>
  );
}
