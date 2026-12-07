import { useEffect, useId, useState, type FormEvent } from 'react';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { logActivity } from '../../lib/activityLogger';
import { localToday } from '../../lib/dateUtils';
import { assertRpcResult, hasRpcCode, RpcErrorCodes, sanitizeError, supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { InteractionOutcome, TeamNote } from '../../types';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { useToast } from '../ui/Toast';

const labels: Record<InteractionOutcome, string> = {
  connected: 'Spoke with customer',
  left_voicemail: 'Left voicemail',
  no_answer: 'No answer',
  busy: 'Busy',
  follow_up_needed: 'Follow-up needed',
  order_placed: 'Order placed',
  resolved: 'Resolved',
  other: 'Other',
};

interface CallbackOutcomeModalProps {
  task: TeamNote;
  userId: string;
  onClose: () => void;
}

interface CallbackReceipt {
  interaction_id: string;
  customer_id: string;
  follow_up_note_id: string | null;
  follow_up_assigned_to: string | null;
}

type Target =
  | { state: 'loading' }
  | { state: 'ready'; customerId: string; customerName: string }
  | { state: 'blocked'; message: string };

// The customer the call will be filed under, shown before saving and sent back so the database refuses a change.
async function loadTarget(task: TeamNote): Promise<Target> {
  let customerId: string | null = null;
  if (task.linked_entity_type === 'quote' && task.linked_entity_id) {
    const { data, error } = await supabase.from('quotes').select('customer_id')
      .eq('id', task.linked_entity_id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    customerId = data?.customer_id ?? null;
  } else if (task.linked_entity_type === 'customer') {
    customerId = task.linked_entity_id ?? null;
  }
  if (!customerId) return { state: 'blocked', message: "This task's customer or quote is no longer available." };
  const [customer, recorded] = await Promise.all([
    supabase.from('customers').select('farm_name').eq('id', customerId).maybeSingle(),
    supabase.from('customer_interactions').select('id').eq('callback_note_id', task.id).limit(1),
  ]);
  if (customer.error) throw customer.error;
  if (recorded.error) throw recorded.error;
  if (!customer.data) return { state: 'blocked', message: "This task's customer or quote is no longer available." };
  if (recorded.data.length > 0) {
    return { state: 'blocked', message: 'An outcome is already in customer history. Use the next task or create a new one for another call.' };
  }
  return { state: 'ready', customerId, customerName: customer.data.farm_name };
}

const closedProblems = [
  [RpcErrorCodes.CALLBACK_TASK_CHANGED, 'This task changed. Reopen it on Team Board to see the latest details.'],
  [RpcErrorCodes.CALLBACK_TASK_UNAVAILABLE, 'This task can no longer be closed with a callback outcome.'],
  [RpcErrorCodes.CALLBACK_ALREADY_RECORDED, 'An outcome is already in customer history. Use the next task or create a new one for another call.'],
  [RpcErrorCodes.CALLBACK_ACCESS_DENIED, 'You no longer have access to log an outcome for this task.'],
  [RpcErrorCodes.CALLBACK_REPLAY_PAYLOAD_MISMATCH, 'Your earlier attempt already saved. Check customer history for what was recorded.'],
] as const;

export default function CallbackOutcomeModal({ task, userId, onClose }: CallbackOutcomeModalProps) {
  const id = useId();
  const { toast } = useToast();
  const { getKey } = useIdempotencyKey('record_team_callback_outcome', userId);
  const [outcome, setOutcome] = useState<InteractionOutcome | ''>('');
  const [notes, setNotes] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState<Target>({ state: 'loading' });
  // Fixed when the form opens, so a retry after midnight is not blocked before the database can answer.
  const [minDate] = useState(localToday);

  useEffect(() => {
    let current = true;
    loadTarget(task).then((next) => { if (current) setTarget(next); }).catch((error: unknown) => {
      Sentry.captureException(toSentryError(error), { tags: { action: 'record_team_callback_outcome_load' } });
      if (current) setTarget({ state: 'blocked', message: sanitizeError(error) });
    });
    return () => { current = false; };
  }, [task]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!outcome || saving || target.state !== 'ready') return;
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('record_team_callback_outcome', {
        p_note_id: task.id,
        p_expected_task: {
          title: task.title, content: task.content ?? null, priority: task.priority, due_date: task.due_date ?? null,
          assigned_to: task.assigned_to ?? null, linked_entity_type: task.linked_entity_type ?? null,
          linked_entity_id: task.linked_entity_id ?? null, customer_id: target.customerId,
        },
        p_outcome: outcome,
        p_call_notes: notes.trim() || undefined,
        p_next_follow_up: nextDate || undefined,
        p_idempotency_key: getKey(),
      });
      if (error) throw error;
      const receipt = assertRpcResult<CallbackReceipt>(data, 'record_team_callback_outcome');
      void logActivity({ event: 'call_logged', description: 'Logged a Team Board callback', performedBy: userId,
        entityType: 'customer_interaction', entityId: receipt.interaction_id, customerId: receipt.customer_id });
      // The database drops an assignee who can no longer work this task (inactive, Office, or lost page access).
      toast('success', !receipt.follow_up_note_id ? 'Outcome saved'
        : task.assigned_to && !receipt.follow_up_assigned_to
          ? 'Outcome saved. The follow-up is unassigned because the old assignee cannot take it; assign it on the Team Board.'
          : 'Outcome saved and follow-up scheduled');
      onClose();
    } catch (error: unknown) {
      const closedProblem = closedProblems.find(([code]) => hasRpcCode(error, code));
      if (closedProblem) {
        // Keep the form open so the rep's notes are not lost; only saving is blocked.
        toast('warning', closedProblem[1]);
        setTarget({ state: 'blocked', message: `${closedProblem[1]} Your notes are kept here to copy.` });
      } else if (hasRpcCode(error, RpcErrorCodes.CALLBACK_DATE_IN_PAST)) {
        toast('error', 'Choose today or a future follow-up date.');
      } else {
        Sentry.captureException(toSentryError(error), { tags: { action: 'record_team_callback_outcome' } });
        toast('error', sanitizeError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open closeDisabled={saving} onClose={onClose} title="Record callback outcome" subtitle={task.title}>
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={saving} className="space-y-4">
          <p className="text-sm text-secondary" role={target.state === 'blocked' ? 'alert' : undefined}>
            {target.state === 'loading' && 'Loading customer…'}
            {target.state === 'ready' && <>Call is filed under <span className="font-medium text-nav-dark">{target.customerName}</span>.</>}
            {target.state === 'blocked' && target.message}
          </p>
          <div>
            <label className="mb-1 block text-sm font-medium text-secondary" htmlFor={`${id}-outcome`}>Outcome</label>
            <select id={`${id}-outcome`} required value={outcome}
              onChange={(event) => setOutcome(event.target.value as InteractionOutcome | '')}
              className="min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-nav-dark focus-visible:ring-2 focus-visible:ring-crx-green">
              <option value="">Select an outcome</option>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-secondary" htmlFor={`${id}-notes`}>Call notes (optional)</label>
            <textarea id={`${id}-notes`} value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} maxLength={2000}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-nav-dark focus-visible:ring-2 focus-visible:ring-crx-green" />
          </div>
          <Input id={`${id}-next-date`} label="Next follow-up date (optional)" type="date" min={minDate}
            value={nextDate} onChange={(event) => setNextDate(event.target.value)} className="min-h-11 !text-base" />
          <p className="text-sm text-secondary">Saving completes this task. Adding a date creates a new Team Board task.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="min-h-11" onClick={onClose}>Cancel</Button>
            <Button type="submit" className="min-h-11" loading={saving} disabled={target.state !== 'ready'}>Save outcome</Button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
