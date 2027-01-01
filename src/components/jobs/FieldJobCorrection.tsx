// Correcting a closed batch job: open a correction with a reason, fix passes, acres or tanks, then Finish files the changed
// spray records again. After an invoice only an admin may, and the invoice never changes (Mason, 2026-12-21).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import ConfirmModal from '../ui/ConfirmModal';
import ReasonModal from '../ui/ReasonModal';
import { useToast } from '../ui/Toast';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { billableChanges, when, type FieldJobUsage, type UsageCorrection } from './fieldJobUsageModel';
import type { FieldJobWork } from './fieldWorkReviewModel';
import { replyOf, type JobWritten, type LotsToEnter, type Ok, type Send } from './useFieldWork';
import type { JobStatus } from '../../types';

const finishMessage = (work: FieldJobWork, invoiced: boolean) => [
  work.applied_acres > 0
    ? 'The spray records of the passes you changed, or whose tank was corrected, are written again, and lots typed on them are cleared so they can be entered again. Every other pass stays as it is.'
    : 'No sprayed acres are left, so this job will end as unsprayed and its spray records will be removed from the Record Book. Their history is kept.',
  invoiced ? 'The invoice does not change. If the amounts changed, the job is marked so you can adjust the billing yourself.' : '',
].filter(Boolean).join(' ');

const fixHint = (isAdmin: boolean) => (isAdmin
  ? 'Fix the passes, closed acres or tanks below, then finish.'
  : 'Fix the passes or closed acres below, then finish. Only an admin can correct a tank.');

/** The banner while a correction is open: why, what can be changed, what still stops Finish, and Finish itself. */
export function OpenCorrection({ work, usage, isAdmin, canFinish, hasUnsavedEdits, busy, onRecheck, onWritten, send }: {
  work: FieldJobWork; usage: FieldJobUsage | null; isAdmin: boolean; canFinish: boolean; hasUnsavedEdits: boolean; busy: boolean;
  /** Reads the job again; resolves to a mark of its passes, or null when it could not be read or can no longer finish. */
  onRecheck: () => Promise<string | null>; onWritten: JobWritten; send: Send;
}) {
  const { toast } = useToast();
  const [seen, setSeen] = useState<string | null>(null);
  // A job edit withdraws an open confirmation for good; it must not come back once the edit is saved.
  if (hasUnsavedEdits && seen !== null) setSeen(null);
  const correction = usage?.corrections.find((c) => c.id === usage.open_correction_id);
  if (!usage || !correction) return null;
  const notFinished = () => toast('error', 'The correction is not finished. Check what the job shows now, then press Finish correction again.');
  const ask = async () => {
    const now = await onRecheck();
    setSeen(now);
    if (now === null) notFinished();
  };
  const finish = async () => {
    // Finish takes no version: if the passes moved since the confirmation opened, say so and start over on the new numbers.
    const now = await onRecheck();
    if (now === null || now !== seen) { setSeen(null); notFinished(); return; }
    await send('finish_field_job_correction', async (key) => { const r = await supabaseUntyped.rpc('finish_field_job_correction',
      { p_job_id: usage.job_id, p_correction_id: correction.id, p_idempotency_key: key }); replyOf(r);
      const answer = assertRpcResult<Ok & { ended_unsprayed: boolean }>(r.data, 'finish_field_job_correction');
      // Finish keeps the status. Taking out the last sprayed acres, or putting some back, changes who there is to tell.
      if (answer.success) onWritten(usage.job_id, work.status as JobStatus, answer.ended_unsprayed);
      return answer; },
      ['finish_field_job_correction', usage.job_id, correction.id], 'Correction finished.');
    setSeen(null);
  };
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">
      <p className="font-medium">Being corrected since {when(correction.opened_at)}{correction.opened_by_name ? ` by ${correction.opened_by_name}` : ''}</p>
      <p>Reason: {correction.reason}</p>
      {canFinish
        ? <p>{fixHint(isAdmin)} If nothing needs to change, finish without changing anything.</p>
        : <p>This job is invoiced, so only an admin can change it or finish the correction.</p>}
      {work.close_blockers.length > 0 && (
        <div>
          <p className="font-medium">Before the correction can finish:</p>
          <ul className="mt-1 list-disc pl-5">{work.close_blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
        </div>
      )}
      {canFinish && hasUnsavedEdits && <p>Save or discard your job edits before finishing: the correction works from the saved job.</p>}
      {canFinish && (
        <Button disabled={busy || hasUnsavedEdits || work.close_blockers.length > 0} onClick={() => { void ask(); }}>Finish correction</Button>
      )}
      <ConfirmModal
        open={seen !== null}
        onClose={() => { if (!busy) setSeen(null); }}
        onConfirm={() => { void finish(); }}
        title="Finish this correction?"
        message={finishMessage(work, usage.invoiced)}
        confirmLabel="Finish correction"
        variant="warning"
        loading={busy}
      />
    </div>
  );
}

export function StartCorrection({ usage, hasUnsavedEdits, busy, send }: { usage: FieldJobUsage; hasUnsavedEdits: boolean; busy: boolean; send: Send }) {
  const [asking, setAsking] = useState(false);
  if (hasUnsavedEdits && asking) setAsking(false);
  const start = (reason: string) => {
    void send('start_field_job_correction', async (key) => { const r = await supabaseUntyped.rpc('start_field_job_correction',
      { p_job_id: usage.job_id, p_reason: reason, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'start_field_job_correction'); },
      // The corrections so far keep this a new request after an earlier one with the same reason.
      ['start_field_job_correction', usage.job_id, usage.corrections.length, reason], 'Correction started.').then((ok) => { if (ok) setAsking(false); });
  };
  return (
    <div className="space-y-2">
      <Button variant="secondary" disabled={busy || hasUnsavedEdits} onClick={() => setAsking(true)}>Correct job</Button>
      {hasUnsavedEdits && <p className="text-sm text-nav-dark">Save or discard your job edits before correcting: the correction works from the saved job.</p>}
      <ReasonModal
        open={asking}
        onClose={() => { if (!busy) setAsking(false); }}
        onConfirm={start}
        title="Correct this job?"
        message={`Its passes, closed acres and tanks can be changed again until you finish. The spray records show as being corrected meanwhile.${usage.invoiced ? ' The invoice does not change.' : ''}`}
        confirmLabel="Start correction"
        variant="info"
        loading={busy}
      />
    </div>
  );
}

function PastCorrection({ correction: c }: { correction: UsageCorrection }) {
  const changes = billableChanges(c);
  return (
    <li className="rounded-lg border border-gray-200 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-nav-dark">{when(c.opened_at)}{c.opened_by_name ? `, ${c.opened_by_name}` : ''}</span>
        {c.usage_changed ? <Badge variant="warning" normalCase>Usage changed</Badge> : <Badge normalCase>Usage not changed</Badge>}
      </div>
      <p className="mt-1 text-nav-dark">Reason: {c.reason}</p>
      {c.usage_changed && (
        <p className="mt-1 text-nav-dark">
          {changes.length > 0 ? `Amount to bill: ${changes.join('; ')}. The acres on each field may have changed too.` : 'The sprayed acres changed; the amounts to bill are the same or not decided yet.'}
          {c.had_invoice && ' The job was already invoiced, and the invoice was not changed.'}
        </p>
      )}
    </li>
  );
}

/** Finished corrections, and the spray records whose lots they cleared. */
export function CorrectionHistory({ usage, lots }: { usage: FieldJobUsage; lots: LotsToEnter[] | null }) {
  const finished = usage.corrections.filter((c) => c.closed_at !== null);
  if (finished.length === 0) return null;
  return (
    <div className="space-y-2">
      <h4 className="font-medium text-nav-dark">Corrections ({finished.length})</h4>
      {lots === null && <p role="alert" className="text-sm text-red-700">Could not check which spray records need their lots entered again. Refresh to try again.</p>}
      {lots !== null && lots.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">
          <p>A correction cleared the lots on these spray records. Enter them again in the Record Book.</p>
          <ul className="list-disc pl-5">
            {lots.map((record) => <li key={record.id}>{record.record_number}: no lot for {record.missing.join(', ')}</li>)}
          </ul>
          <Link to="/application-records" className="mt-1 inline-flex min-h-11 items-center font-medium text-crx-green underline">Open the Record Book</Link>
        </div>
      )}
      <ul className="space-y-2">{finished.map((c) => <PastCorrection key={c.id} correction={c} />)}</ul>
    </div>
  );
}
