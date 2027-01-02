import { useEffect, useId, useRef, useState } from 'react';
import Button from '../ui/Button';
import SearchableSelect from '../ui/SearchableSelect';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { sanitizeError } from '../../lib/errorSanitizer';
import { pickCompletedJobPayer } from '../../lib/jobFieldPayers';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';

/** The database said no, so nothing was saved. Anything else may have been saved without the answer getting here. */
const refused = (error: unknown) => /^[A-Z0-9]{5}$/.test(String((error as { code?: unknown } | null)?.code ?? ''));

/** One farm is saved for a field of a completed job, and whether it was picked there, and so can be changed, could not be read. */
export function PickNotRead({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1">
      <span>We couldn&apos;t check whether this farm can still be changed here.</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>
    </div>
  );
}

/**
 * On a completed ordinary job: a field with no payer on the job or in Field Setup, or one whose farm was picked here. The app does not
 * know who should pay, so it suggests nobody. Create Invoice refuses the job until this is answered.
 */
export function CompletedJobPayerPick({ jobId, fieldId, fieldName, savedId, options, disabled, userId, ask, onUnsaved, captureJob, onSaved }: {
  jobId: string; fieldId: string; fieldName: string;
  /** The farm of an earlier pick; empty when nobody is saved. */
  savedId: string;
  options: (customerId: string) => { value: string; label: string }[];
  disabled: boolean; userId: string;
  ask: (action: () => void, attempt: string) => void;
  /** Whether the farm shown is not the one saved. Transfer to Invoice waits for it. */
  onUnsaved: (fieldId: string, unsaved: boolean) => void;
  /** Called before the save: gives a check that the page still shows this job. */
  captureJob: () => () => boolean;
  /** Reads the job again. */
  onSaved: () => Promise<unknown>;
}) {
  const { toast } = useToast();
  const wordsId = useId();
  const [farm, setFarm] = useState(savedId);
  const [saving, setSaving] = useState(false);
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('pick_completed_job_payer', userId);
  const scope = `${jobId}:${fieldId}:${farm}`;
  // A try with no answer keeps its key only until another farm is sent: picked again after that, it is a new request.
  const lastSent = useRef(scope);

  const unsaved = farm !== savedId;
  useEffect(() => {
    onUnsaved(fieldId, unsaved);
    return () => onUnsaved(fieldId, false);
  }, [fieldId, unsaved, onUnsaved]);

  const save = async () => {
    const stillHere = captureJob();
    if (lastSent.current !== scope) resetKeyFor(lastSent.current);
    lastSent.current = scope;
    setSaving(true);
    try {
      await pickCompletedJobPayer(jobId, fieldId, farm, getKeyFor(scope));
      resetKeyFor(scope);
      if (!stillHere()) return;
      toast('success', `Saved who pays for ${fieldName}.`);
      await onSaved();
    } catch (error) {
      Sentry.captureException(toSentryError(error), { extra: { context: 'pick_completed_job_payer' } });
      // A refusal wrote nothing and keeps no receipt, so the next press is a new request.
      if (refused(error)) resetKeyFor(scope);
      if (!stillHere()) return;
      if (refused(error)) {
        toast('error', sanitizeError(error));
      } else {
        toast('error', `No answer came back, so the farm for ${fieldName} may or may not be saved. Check what the job shows now.`);
        // Another farm saved by now makes this a new box. Shown unchanged, the first try may still be on its way: pressed again, it is the same request.
        await onSaved();
      }
    } finally {
      if (stillHere()) setSaving(false);
    }
  };

  return (
    <div role="group" aria-labelledby={wordsId} className="mt-1.5 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1.5 space-y-1.5">
      <p id={wordsId}>{savedId
        ? `This farm was picked by hand for ${fieldName}. You can change it until the job is invoiced.`
        : `No payer is saved for ${fieldName}, on this job or in Field Setup, so the app does not know who pays. Pick the farm that owned the field when this job started. The invoice goes to that farm. If it is not in the list, make that customer active first.`}</p>
      <div className="flex items-end gap-2">
        <SearchableSelect label={`Farm that pays for ${fieldName}`} options={options(farm)} value={farm} onChange={setFarm} disabled={disabled || saving} placeholder="Select customer..." />
        <Button size="sm" variant="secondary" loading={saving} disabled={disabled || !farm || !unsaved} onClick={() => ask(() => void save(), scope)}>Save payer</Button>
      </div>
      {unsaved && <p className="font-semibold">Not saved yet. Press Save payer.</p>}
    </div>
  );
}
