import Button from '../ui/Button';
import Modal from '../ui/Modal';
import type { JobLoadSummary, MixableJob } from './mixerTabletApi';
import { tankCode } from './tankCode';

interface MixerJobLoadsModalProps {
  value: { job: MixableJob; loads: JobLoadSummary[] } | null;
  busy: boolean;
  onClose: () => void;
  onOpen: (loadId: string) => void;
}

/** Every load on one job, newest first, to open one for a correction or its leftover. */
export default function MixerJobLoadsModal({ value, busy, onClose, onOpen }: MixerJobLoadsModalProps) {
  return (
    <Modal open={value != null} onClose={onClose} closeDisabled={busy} title={value ? `Loads for ${value.job.job_number}` : 'Loads'}>
      {value && value.loads.length === 0 && <p>No loads yet.</p>}
      <ul className="space-y-2">
        {value?.loads.map((load) => (
          <li key={load.load_id}>
            <Button variant="secondary" size="lg" className="w-full" disabled={busy} onClick={() => onOpen(load.load_id)}>
              {tankCode(load.load_id)} · {new Date(load.confirmed_at).toLocaleString()}
            </Button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
