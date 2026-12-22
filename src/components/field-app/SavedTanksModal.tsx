import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { LEFTOVER_LABELS, currentInputs } from './mixerLoadDraft';
import type { FieldLoad } from './mixerTabletApi';
import { tankCode } from './tankCode';

/** A tank already recorded; load is null when it was saved but this login can no longer open it. */
export interface SavedTank { id: string; load: FieldLoad | null }

interface SavedTanksModalProps {
  tanks: SavedTank[];
  /** Typed entries are still behind the dialog. */
  draftOpen: boolean;
  /** Closed without checking (X, Escape, backdrop): the tanks are shown again. */
  onClose: () => void;
  onChecked: () => void;
}

/** Tanks saved elsewhere under this login, shown before another may start. */
export default function SavedTanksModal({ tanks, draftOpen, onClose, onChecked }: SavedTanksModalProps) {
  return (
    <Modal
      open={tanks.length > 0}
      onClose={onClose}
      title={tanks.length > 1 ? 'These tanks were already recorded' : 'This tank was already recorded'}
      footer={<Button size="lg" onClick={onChecked}>{tanks.length > 1 ? 'I checked these loads' : 'I checked this load'}</Button>}
    >
      <div className="space-y-6">
        <p>
          {draftOpen
            ? 'No new amounts were saved. Close this to see your entries. Tap Confirm load to see the saved load again. For a separate tank, go back to jobs.'
            : 'No new tank was started. Check these loads before mixing a separate tank.'}
        </p>
        {tanks.map(({ id, load }) => (load ? (
          <div key={id} className="space-y-3">
            <p>{tankCode(id)} · Leftover: {load.leftover_disposition ? LEFTOVER_LABELS[load.leftover_disposition] : 'not recorded'}{load.leftover_gallons != null && ` · ${load.leftover_gallons} gal`}</p>
            <p>{load.jobs.map((job) => job.job_number).join(', ')} · {load.vehicle_name} · {load.finished_gallons} gal finished · {load.water_gallons} gal water</p>
            <ul>
              {currentInputs(load).map((row, index) => (
                <li key={index}>{row.product_name} · {row.amount} {row.unit}{row.warehouse && ` · ${row.warehouse}`}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p key={id}>{tankCode(id)} was already saved but cannot be opened here. Check with the office.</p>
        )))}
      </div>
    </Modal>
  );
}
