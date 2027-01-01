// The day field jobs start being billed in CRX. The database fixes it once a job is billed, and refuses a change made on an older
// screen, so this sends back exactly the updated_at it was shown.
import { useCallback, useEffect, useState } from 'react';
import Button from '../ui/Button';
import ConfirmModal from '../ui/ConfirmModal';
import DatePicker from '../ui/DatePicker';
import { useToast } from '../ui/Toast';
import { supabase } from '../../lib/db';
import { readProblem, sendWithRetryKey, setFieldBillingStartDate } from '../jobs/fieldJobBillingModel';
import { day } from '../jobs/fieldWorkReviewModel';
import { Row, SaveButton, SubPart } from './SettingsParts';

interface Shown { date: string | null; updatedAt: string }
const MAYBE_SAVED = 'No answer came back, so this may have gone through.';

/** null when this database has no such setting yet: nothing is shown then. */
async function readShown(): Promise<Shown | null> {
  const { data, error } = await supabase.from('app_settings').select('setting_value, updated_at').eq('setting_key', 'field_billing_start_date');
  if (error) throw error;
  const row = (data as { setting_value: string | null; updated_at: string | null }[] | null)?.[0];
  return row?.updated_at ? { date: row.setting_value || null, updatedAt: row.updated_at } : null;
}

export default function FieldBillingStartDate({ actorId, onDirty }: {
  actorId: string;
  /** The page warns before leaving while a date is not saved. */
  onDirty: (dirty: boolean) => void;
}) {
  const { toast } = useToast();
  const [shown, setShown] = useState<Shown | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** What is saved now is known only after a read that succeeded, and Save waits for that. */
  const [reads, setReads] = useState<'reading' | 'read' | 'failed'>('reading');
  /** What the person saw saved when they pressed Save: another version closes the confirmation. */
  const [confirming, setConfirming] = useState<Shown | null>(null);
  const [saving, setSaving] = useState(false);

  /** keepTyped: a refused date stays in the box beside the one that is saved. */
  const read = useCallback(async (keepTyped: boolean) => {
    setReads('reading');
    try {
      const now = await readShown();
      setShown(now);
      setReads('read');
      if (!keepTyped) setDate(now?.date ?? null);
      setProblem((said) => (said === MAYBE_SAVED ? 'No answer came back. The saved date shown here was read again.' : said));
    } catch (error) {
      setReads('failed');
      const failed = `The field billing start date could not load. ${readProblem(error)}`;
      // What became of a save is not replaced by a read that failed after it.
      setProblem((said) => said ?? failed);
    }
  }, []);
  useEffect(() => { void read(false); }, [read]);

  const save = async (seen: Shown) => {
    setSaving(true);
    setProblem(null);
    try {
      const outcome = await sendWithRetryKey(actorId, 'set_field_billing_start_date', [date, seen.updatedAt], (key) => setFieldBillingStartDate(date, seen.updatedAt, key));
      setConfirming(null);
      if (outcome.ok) toast('success', date ? 'Field billing start date saved.' : 'Field billing start date cleared.');
      else setProblem(outcome.problem.unanswered ? MAYBE_SAVED : outcome.problem.text);
      await read(!outcome.ok);
    } finally { setSaving(false); }
  };

  const tryAgain = () => {
    setProblem((said) => (said === MAYBE_SAVED ? said : null));
    void read(shown !== null);
  };

  const dirty = shown !== null && date !== shown.date;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  if (!shown && !problem) return null;
  return (
    <SubPart title="Field job billing"
      help="Jobs that take stock from tanks and were first sprayed on or after this day are billed from the job. No date means none can be billed. Once the first one is billed, the date is fixed."
      dirty={dirty} saveButton={<SaveButton label="Save start date" dirty={dirty && reads === 'read'} saving={saving} onClick={() => setConfirming(shown)} />}>
      <Row label="Start date">
        {problem && <p role="alert" className="w-full text-red-700">{problem}</p>}
        {shown && (
          <>
            {/* The picker keeps an empty line below itself for an error it never shows here. */}
            <div className="-mb-6 w-full sm:w-56"><DatePicker aria-label="Field billing start date" value={date} onChange={setDate} minValue="2020-01-01" maxValue="2099-12-31" disabled={saving} /></div>
            {date && <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDate(null)}>Clear date</Button>}
            {reads === 'read' && <span className="text-secondary">{shown.date ? `Saved: ${day(shown.date)}` : 'None saved'}</span>}
          </>
        )}
        {reads === 'failed' && <Button size="sm" variant="secondary" disabled={saving} onClick={tryAgain}>Try again</Button>}
      </Row>
      <ConfirmModal open={confirming !== null && confirming === shown} onClose={() => { if (!saving) setConfirming(null); }} onConfirm={() => { if (confirming) void save(confirming); }}
        title={date ? 'Set the start date?' : 'Clear the start date?'}
        message={date
          ? `Field jobs first sprayed on or after ${day(date)} can then be billed. Earlier ones are never billed in CRX. You can change the date until the first job is billed.`
          : 'No field job can then be billed until a date is set.'}
        confirmLabel={date ? 'Set date' : 'Clear date'} variant="info" loading={saving} />
    </SubPart>
  );
}
