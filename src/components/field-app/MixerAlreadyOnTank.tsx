import { FlaskConical } from 'lucide-react';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { amountOf, placeLabel, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

interface MixerAlreadyOnTankProps {
  /** The row being put on; null while there is nothing to ask. */
  row: DraftInput | null;
  /** The rows that already have its product. */
  already: DraftInput[];
  /** What becomes of the row whose product was being changed, if the mixer goes to another row. */
  leaving: string | null;
  warehouses: Choice[];
  jobLabel: (jobId: string | null) => string;
  onAddMore: () => void;
  onGoTo: (key: string) => void;
  onClose: () => void;
}

/** The product is on the tank already: say how much, and let the mixer add more or fix that row. It never blocks (Mason, 2026-12-25). */
export default function MixerAlreadyOnTank({ row, already, leaving, warehouses, jobLabel, onAddMore, onGoTo, onClose }: MixerAlreadyOnTankProps) {
  if (!row) return null;
  const details = (other: DraftInput) => [amountOf(other), other.job_id ? jobLabel(other.job_id) : 'Not on the plan',
    other.source_label ? `Source: ${other.source_label}` : 'CRX stock', placeLabel(other, warehouses)].filter(Boolean).join(' · ');
  const one = already.length === 1;
  return (
    <Modal
      open
      onClose={onClose}
      size="alert"
      maxWidth="md:max-w-xl"
      title={`${row.product_name} is already on this tank`}
      icon={FlaskConical}
      iconClassName="bg-amber-50 text-amber-800"
      footer={
        <>
          {one && <Button variant="secondary" size="lg" className="w-full md:w-auto" onClick={() => onGoTo(already[0].key)}>Go to that row</Button>}
          <Button size="lg" className="w-full md:w-auto" onClick={onAddMore}>Add more</Button>
        </>
      }
    >
      <div className="space-y-3 text-base text-nav-dark">
        <p>Already on this tank: {already.map(amountOf).join(' and ')}. Add more, or fix {one ? 'that row' : 'one of those rows'}?</p>
        {one ? <p className="text-secondary">{details(already[0])}</p> : (
          <ul className="space-y-2">
            {already.map((other, index) => (
              <li key={other.key}>
                <Button variant="secondary" size="lg" className="w-full" aria-label={`Go to row ${index + 1}: ${details(other)}`} onClick={() => onGoTo(other.key)}>
                  <span className="text-left">Go to: {details(other)}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-secondary">What you add counts on top of what is listed.</p>
        {leaving && <p>If you go to {one ? 'that row' : 'one of those rows'} instead: {leaving}</p>}
      </div>
    </Modal>
  );
}
