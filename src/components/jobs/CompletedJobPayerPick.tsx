import { useEffect, useRef, useState } from 'react';
import Button from '../ui/Button';
import SearchableSelect from '../ui/SearchableSelect';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { sanitizeError } from '../../lib/errorSanitizer';
import { pickCompletedJobPayer, readPickedFields } from '../../lib/jobFieldPayers';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';

/** The fields of a completed ordinary job whose farm the office picked here. Unread, a pick is shown like any saved payer. */
export function usePickedFields(jobId: string | undefined, loadedAt: unknown): ReadonlySet<string> {
  const [picked, setPicked] = useState<{ jobId: string; fields: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!jobId) return;
    let current = true;
    readPickedFields(jobId).then((fields) => { if (current) setPicked({ jobId, fields: new Set(fields) }); })
      .catch((error: unknown) => { Sentry.captureException(toSentryError(error), { tags: { source: 'fetch', page: 'job-detail', context: 'picked_payers' } }); });
    return () => { current = false; };
  }, [jobId, loadedAt]);
  return picked !== null && picked.jobId === jobId ? picked.fields : NOTHING_PICKED;
}
const NOTHING_PICKED: ReadonlySet<string> = new Set();

/**
 * On a completed ordinary job: a field with no payer on the job or in Field Setup, or one whose farm was picked here. The app does not
 * know who should pay, so it suggests nobody. Create Invoice refuses the job until this is answered.
 */
export function CompletedJobPayerPick({ jobId, fieldId, fieldName, savedId, options, disabled, userId, ask, onSaved }: {
  jobId: string; fieldId: string; fieldName: string;
  /** The farm of an earlier pick; empty when nobody is saved. */
  savedId: string;
  options: (customerId: string) => { value: string; label: string }[];
  disabled: boolean; userId: string;
  ask: (action: () => void) => void;
  /** Reads the job again. */
  onSaved: () => Promise<unknown>;
}) {
  const { toast } = useToast();
  const [farm, setFarm] = useState(savedId);
  const [saving, setSaving] = useState(false);
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('pick_completed_job_payer', userId);
  // A try with no answer keeps its key only until another farm is picked: picked again after that, it is a new request.
  const lastTry = useRef<string | null>(null);

  const save = async () => {
    const scope = `${jobId}:${fieldId}:${farm}`;
    if (lastTry.current && lastTry.current !== scope) resetKeyFor(lastTry.current);
    lastTry.current = scope;
    setSaving(true);
    try {
      await pickCompletedJobPayer(jobId, fieldId, farm, getKeyFor(scope));
      resetKeyFor(scope);
      toast('success', `Saved who pays for ${fieldName}.`);
      await onSaved();
    } catch (error) {
      Sentry.captureException(toSentryError(error), { extra: { context: 'pick_completed_job_payer' } });
      toast('error', sanitizeError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-1.5 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1.5 space-y-1.5">
      <p>{savedId
        ? `This farm was picked by hand for ${fieldName}. You can change it until the job is invoiced.`
        : `No one is set up to pay for ${fieldName}, and the app has no sure record of who owned it when this job started. Pick the farm that owned it then. The invoice goes to that farm.`}</p>
      <div className="flex items-end gap-2">
        <SearchableSelect label="Farm that pays" options={options(farm)} value={farm} onChange={setFarm} disabled={disabled || saving} placeholder="Select customer..." />
        <Button size="sm" variant="secondary" loading={saving} disabled={disabled || !farm || farm === savedId} onClick={() => ask(() => void save())}>Save payer</Button>
      </div>
    </div>
  );
}
