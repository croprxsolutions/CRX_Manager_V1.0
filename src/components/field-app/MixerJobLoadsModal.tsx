import { useEffect, useState } from 'react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { LEFTOVER_LABELS, currentInputs, readable } from './mixerLoadDraft';
import { loadFieldLoad, type FieldLoad, type JobLoadSummary, type MixableJob } from './mixerTabletApi';
import { tankCode } from './tankCode';

interface MixerJobLoadsModalProps {
  value: { job: MixableJob; loads: JobLoadSummary[] } | null;
  busy: boolean;
  onClose: () => void;
  onOpen: (loadId: string) => void;
}

/** What went in the tank and what was left, so nobody has to open each load to find one. */
function LoadFacts({ load }: { load: FieldLoad }) {
  const added = currentInputs(load).filter((input) => Number(input.amount) > 0);
  const carried = load.carried_in_mix.filter((input) => Number(input.amount) > 0);
  // What was recorded reads as it was saved; only the carried-in estimate is rounded.
  const list = (mix: FieldLoad['carried_in_mix'], amount: (value: number) => string) => mix.map((input) => `${input.product_name} ${amount(Number(input.amount))} ${input.unit}`).join(', ');
  return (
    <div className="space-y-1 text-sm">
      <p>{load.vehicle_name} · mixed by {load.mixed_by_name} · {load.finished_gallons} gal{load.carried_in_gallons > 0 ? ` + ${load.carried_in_gallons} gal carried in` : ''}</p>
      <p>{added.length > 0 ? list(added, String) : 'No product added'}</p>
      {carried.length > 0 && <p>Carried-in mix (estimate): {list(carried, readable)}</p>}
      {load.leftover_disposition
        ? <p>Leftover: {LEFTOVER_LABELS[load.leftover_disposition]}{load.leftover_gallons ? `, ${load.leftover_gallons} gal` : ''}</p>
        : <Badge variant="warning" normalCase>Leftover not recorded</Badge>}
      {load.leftover_disposition && load.revisions.length > 1 && load.leftover_is_current === false && <p>This tank was corrected after its leftover was recorded. Open it to record the leftover again.</p>}
    </div>
  );
}

function JobLoadList({ loads, busy, onOpen }: { loads: JobLoadSummary[]; busy: boolean; onOpen: (loadId: string) => void }) {
  // null: this tank could not be read (its job may be billed); the row still opens it, where the reason is shown.
  const [details, setDetails] = useState<Map<string, FieldLoad | null>>(new Map());
  useEffect(() => {
    let current = true;
    for (const { load_id } of loads) {
      loadFieldLoad(load_id).catch(() => null).then((load) => {
        if (current) setDetails((known) => new Map(known).set(load_id, load));
      });
    }
    return () => { current = false; };
  }, [loads]);
  return (
    <ul className="space-y-3">
      {loads.map(({ load_id, confirmed_at }) => {
        const load = details.get(load_id);
        return (
          <li key={load_id} className="space-y-2 rounded-xl border border-gray-200 bg-white p-3">
            <p className="font-semibold">{tankCode(load_id)} · {new Date(confirmed_at).toLocaleString()}</p>
            {load === undefined && <p className="text-sm text-gray-600">Reading this tank…</p>}
            {load === null && <p className="text-sm text-gray-600">This tank's details could not be read.</p>}
            {load && <LoadFacts load={load} />}
            <Button variant="secondary" size="lg" className="w-full" disabled={busy} onClick={() => onOpen(load_id)}>Open {tankCode(load_id)}</Button>
          </li>
        );
      })}
    </ul>
  );
}

/** Every load on one job, newest first, to open one for a correction or its leftover. */
export default function MixerJobLoadsModal({ value, busy, onClose, onOpen }: MixerJobLoadsModalProps) {
  return (
    <Modal open={value != null} onClose={onClose} closeDisabled={busy} title={value ? `Loads for ${value.job.job_number}` : 'Loads'}>
      {value && value.loads.length === 0 && <p>No loads yet.</p>}
      {value && value.loads.length > 0 && <JobLoadList loads={value.loads} busy={busy} onOpen={onOpen} />}
    </Modal>
  );
}
