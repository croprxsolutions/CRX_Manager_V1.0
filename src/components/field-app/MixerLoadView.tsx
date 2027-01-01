import { useState } from 'react';
import { ClipboardList, PencilLine } from 'lucide-react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import SectionCard from '../ui/SectionCard';
import MixerCorrectionForm from './MixerCorrectionForm';
import MixerLeftoverFields from './MixerLeftoverFields';
import { LEFTOVER_LABELS, currentInputs, estimateText, leftoverGallons, leftoverProblem, type TypedCorrection } from './mixerLoadDraft';
import type { Choice, FieldLoad, LeftoverDisposition, LoadInputRequest } from './mixerTabletApi';
import { tankCode } from './tankCode';

interface MixerLoadViewProps {
  load: FieldLoad;
  products: Choice[];
  warehouses: Choice[];
  saving: boolean;
  /** The load was corrected after its leftover was recorded, or may have been, and a job on it is still open: it is recorded again. */
  leftoverMayBeOld: boolean;
  backLabel: string;
  onBack: () => void;
  /** Calls `open` once the tank shown is good to correct. */
  onStartCorrection: (open: () => void) => void;
  onCorrect: (typed: TypedCorrection, inputs: LoadInputRequest[]) => void;
  /** Called with what was typed, if anything, as the form closes. */
  onCancelCorrection: (typed: TypedCorrection | null) => void;
  /** Corrections that may not be on this tank, until one is saved or the mixer puts them away. */
  typed?: TypedCorrection[];
  onDismissTyped: () => void;
  onLeftover: (disposition: LeftoverDisposition, gallons: number) => void;
}

const CHECK_TANK = 'This tank may have changed. Check it against what you typed, and correct it again if something is missing.';

const FLAG_TEXT: Record<string, string> = {
  MIX_DIFFERS_FROM_RECIPE: 'Mix differs from the job recipe',
  SUBSTITUTE_REQUIRES_OFFICE_PRICE: 'Substitute needs an office price',
  SHORT_STOCK: 'Stock went short (below zero)',
  VENDOR_USED_FOR_ANOTHER_CUSTOMER: "Customer-supplied product used on another customer's job",
  UNIT_CONVERSION_MISSING: 'No unit conversion: no stock taken for a product',
  LEFTOVER_EXCEEDS_TANK: 'Leftover is more than the tank held',
  CARRIED_IN_PENDING: 'Took the carried leftover',
  CARRIED_IN_ALREADY_TAKEN: 'Carried leftover was already used by another load',
};

const flagText = (flag: string) => FLAG_TEXT[flag] ?? flag.toLowerCase().replaceAll('_', ' ');

/** Shown until a leftover is recorded (the database takes one per load revision), and folded away after a correction. */
function LeftoverEntry({ again, certain, saving, onLeftover }: { again: boolean; certain: boolean; saving: boolean; onLeftover: MixerLoadViewProps['onLeftover'] }) {
  const [open, setOpen] = useState(!again);
  const [leftover, setLeftover] = useState<LeftoverDisposition | ''>('');
  const [gallons, setGallons] = useState('');
  const [tried, setTried] = useState(false);
  const problem = leftoverProblem(leftover, gallons);
  if (!open) {
    return (
      <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
        <p>
          {certain
            ? 'This load was corrected after its leftover was recorded. Record the leftover again, even if it is the same: the job cannot close until then.'
            : 'This load was corrected. If its leftover was recorded before the correction, record it again: the job cannot close until then.'}
        </p>
        <Button variant="secondary" size="lg" disabled={saving} onClick={() => setOpen(true)}>Record leftover again</Button>
      </section>
    );
  }
  return (
    <section aria-labelledby="leftover-heading" className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
      <h2 id="leftover-heading" className="font-heading text-xl font-bold">Record leftover</h2>
      <MixerLeftoverFields legend="What happened to what was left in the tank?" disposition={leftover} gallons={gallons}
        onDisposition={setLeftover} onGallons={setGallons} disabled={saving} />
      {tried && problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
      <Button size="lg" loading={saving} onClick={() => {
        setTried(true);
        if (!leftover || problem) return;
        onLeftover(leftover, leftoverGallons(leftover, gallons));
      }}>
        Save leftover
      </Button>
    </section>
  );
}

/** One confirmed load: what is in it, its flags, and the two changes a mixer may make (correct, leftover). */
export default function MixerLoadView({ load, products, warehouses, saving, leftoverMayBeOld, backLabel, onBack, onStartCorrection, onCorrect, onCancelCorrection, typed, onDismissTyped, onLeftover }: MixerLoadViewProps) {
  const inputs = currentInputs(load);
  // A product corrected to zero is no longer in it. A missing amount is not zero.
  const carried = load.carried_in_mix.filter((m) => m.amount !== 0);
  const [correcting, setCorrecting] = useState(false);

  return (
    <div className="space-y-6">
      <SectionCard id="mixer-load-view" icon={<ClipboardList className="h-5 w-5" />} title={`${tankCode(load.load_id)} on ${load.vehicle_name}`}>
        <div className="space-y-3 p-4 text-base">
          <p className="font-semibold">Mark the tank “{tankCode(load.load_id)}” so the applicator picks this load.</p>
          <p>
            Mixed by {load.mixed_by_name} · {new Date(load.confirmed_at).toLocaleString()} · {load.finished_gallons} gal finished,{' '}
            {load.water_gallons} gal water{load.carried_in_gallons > 0 ? ` · ${load.carried_in_gallons} gal carried in` : ''}
          </p>
          <p>For {load.jobs.map((j) => `${j.job_number} (${j.customer_name}; ${j.field_names.join(', ') || 'no fields'})`).join('; ')}</p>
          <p>
            Leftover:{' '}
            {load.leftover_disposition
              ? `${LEFTOVER_LABELS[load.leftover_disposition]}${load.leftover_gallons ? `, ${load.leftover_gallons} gal` : ''}`
              : 'not recorded yet'}
          </p>
          {load.review_flags.length > 0 && (
            <div className="flex flex-wrap gap-2" aria-label="Flags for the office">
              {load.review_flags.map((flag) => <Badge key={flag} variant="warning" normalCase>{flagText(flag)}</Badge>)}
            </div>
          )}
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
            {inputs.map((input, index) => (
              <li key={`${input.product_id}-${index}`} className="flex flex-wrap justify-between gap-2 p-3">
                <span className="font-medium">
                  {input.product_name}
                  {input.substitute_for ? ' (substitute)' : ''}
                </span>
                <span className="tabular-nums">{input.amount} {input.unit} · {input.warehouse ?? 'warehouse not set'} · {input.source_label ?? 'CRX stock'}</span>
              </li>
            ))}
          </ul>
          {carried.length > 0 && (
            <p className="text-sm text-gray-600">
              Carried-in mix (estimate): {carried.map((m) => `${m.product_name}${m.customer_supplied ? " (customer's own)" : ''}: ${estimateText(m.amount, m.unit)}`).join(', ')}
            </p>
          )}
        </div>
      </SectionCard>

      {typed && (
        <section aria-labelledby="typed-heading" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-base text-amber-900">
          <h2 id="typed-heading" className="font-heading text-xl font-bold">What you typed</h2>
          <p>{CHECK_TANK}</p>
          {typed.map(({ reason, rows }, at) => (
            <div key={at} className="space-y-1">
              <ul className="list-disc space-y-1 pl-5">{rows.map((row, index) => <li key={index}>{row}</li>)}</ul>
              <p>Reason: {reason || 'none typed'}</p>
            </div>
          ))}
          <Button variant="secondary" size="lg" onClick={onDismissTyped} disabled={saving}>Dismiss</Button>
        </section>
      )}

      {/* Hidden, not removed, while correcting: a cancelled correction keeps what was typed here. */}
      {(!load.leftover_disposition || leftoverMayBeOld) && (
        <div hidden={correcting}><LeftoverEntry again={leftoverMayBeOld} certain={load.leftover_is_current === false} saving={saving} onLeftover={onLeftover} /></div>
      )}

      {correcting ? (
        <MixerCorrectionForm load={load} products={products} warehouses={warehouses} saving={saving} onCorrect={onCorrect}
          onCancel={(mine) => { setCorrecting(false); onCancelCorrection(mine); }} />
      ) : (
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" size="lg" onClick={onBack} disabled={saving}>{backLabel}</Button>
          <Button variant="secondary" size="lg" icon={<PencilLine className="h-5 w-5" />} onClick={() => onStartCorrection(() => setCorrecting(true))} disabled={saving}>Correct load</Button>
        </div>
      )}
    </div>
  );
}
