import { useLayoutEffect, useRef, useState } from 'react';
import { PhoneCall } from 'lucide-react';
import { sanitizeError, assertRpcResult, hasRpcCode, RpcErrorCodes, supabase } from '../../lib/db';
import { logActivity } from '../../lib/activityLogger';
import { Sentry } from '../../lib/sentry';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { useLoad } from '../../hooks/useLoad';
import type { InteractionDirection, InteractionOutcome, InteractionType } from '../../types';

import { useToast } from '../ui/Toast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { toSentryError } from '../../lib/sentryError';

// callOnly: Office logs calls only (Taha, 4 Dec; log_customer_interaction refuses Office any other type).
interface LogInteractionModalProps { open: boolean; onClose: () => void; customerId: string; userId: string; customerName: string; onLogged?: () => void; callOnly?: boolean; }
const types: InteractionType[] = ['call', 'visit', 'meeting', 'text', 'email', 'voicemail'];
const directions: InteractionDirection[] = ['outbound', 'inbound'];
const outcomes: InteractionOutcome[] = ['connected', 'left_voicemail', 'no_answer', 'busy', 'follow_up_needed', 'order_placed', 'resolved', 'other'];
const toLocalInput = () => { const date = new Date(); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); return date.toISOString().slice(0, 16); };
interface LogInteractionResult { success: boolean; interaction_id: string; follow_up_requested: boolean; follow_up_note_id: string | null; follow_up_error: string | null; }

const PENDING_OPTION = 'pending';

function useInteractionChoices(customerId: string, choices: {
  contactId: string | null;
  assigneeId: string | null;
  followUp: boolean;
}) {
  const contactRead = useLoad(customerId, async () => {
    const { data, error } = await supabase.from('customer_contacts')
      .select('id, name, is_primary, phone_display, email')
      .eq('customer_id', customerId).eq('is_active', true)
      .order('is_primary', { ascending: false }).order('name');
    if (error) throw error;
    return data ?? [];
  }, { report: { extra: { context: 'LogInteractionModal.contacts' } } });

  const assigneeRead = useLoad('assignees', async () => {
    const { data, error } = await supabase.from('profile_public_view').select('id, full_name')
      .eq('is_active', true).neq('role', 'entity_recipient').order('full_name');
    if (error) throw error;
    return (data ?? []).flatMap((row) => row.id ? [{ id: row.id, full_name: row.full_name }] : []);
  }, { report: { extra: { context: 'LogInteractionModal.assignees' } } });

  const contactsFailed = contactRead.status === 'failed';
  const assigneesFailed = assigneeRead.status === 'failed';
  const contacts = contactRead.status === 'loaded' ? contactRead.data : [];
  const contactId = choices.contactId ?? contacts.find((contact) => contact.is_primary)?.id ?? '';
  // An explicit empty choice is valid even when the directory has not returned.
  const pendingContact = contactRead.status === 'loading' && choices.contactId === null;
  const pendingAssignee = assigneeRead.status === 'loading' && choices.assigneeId === null;
  return {
    contacts,
    profiles: assigneeRead.status === 'loaded' ? assigneeRead.data : [],
    contactId,
    selectedContact: contacts.find((contact) => contact.id === contactId),
    contactSelectValue: pendingContact ? PENDING_OPTION : contactId,
    assigneeSelectValue: pendingAssignee ? PENDING_OPTION : (choices.assigneeId ?? ''),
    loadingRequiredChoices: pendingContact || (choices.followUp && pendingAssignee),
    choicesError: optionErrorLabel(contactsFailed, assigneesFailed),
    retryChoices: () => {
      if (contactsFailed) void contactRead.reload();
      if (assigneesFailed) void assigneeRead.reload();
    },
  };
}

function optionErrorLabel(contactsFailed: boolean, assigneesFailed: boolean) {
  if (contactsFailed) return assigneesFailed ? 'Contact and assignee' : 'Contact';
  return assigneesFailed ? 'Assignee' : '';
}

const chips = <T extends string>(label: string, options: T[], value: T | null, onChange: (item: T) => void) => (
  <fieldset>
    <legend className="mb-2 text-sm font-medium text-secondary">{label}</legend>
    <div className="flex flex-wrap gap-2">
      {options.map((item) => (
        <button
          type="button"
          key={item}
          aria-pressed={value === item}
          onClick={() => onChange(item)}
          className={`min-h-11 rounded-lg px-3 text-sm capitalize ${value === item ? 'bg-crx-green text-white' : 'border border-gray-200 text-secondary'}`}
        >
          {item.replace(/_/g, ' ')}
        </button>
      ))}
    </div>
  </fieldset>
);

export default function LogInteractionModal({ open, ...props }: LogInteractionModalProps) {
  return open ? <InteractionForm key={JSON.stringify([props.customerId, props.userId])} {...props} /> : null;
}

function InteractionForm({ onClose, customerId, userId, customerName, onLogged, callOnly }: Omit<LogInteractionModalProps, 'open'>) {
  const { toast } = useToast();
  const savingRef = useRef(false);
  const activeForm = useRef(false);
  useLayoutEffect(() => {
    activeForm.current = true;
    return () => { activeForm.current = false; };
  }, []);
  const [focusSummary] = useState(() => window.matchMedia?.('(min-width: 768px) and (pointer: fine)')?.matches ?? false);
  // Retry-safe logging: the key survives a failed attempt so the server can
  // deduplicate a retry after a network timeout (the response may have been
  // lost AFTER the interaction committed).
  const { getKey, resetKey } = useIdempotencyKey('log_customer_interaction', userId);
  const [contactChoice, setContactId] = useState<string | null>(null); const [type, setType] = useState<InteractionType>('call'); const [direction, setDirection] = useState<InteractionDirection>('outbound'); const [outcome, setOutcome] = useState<InteractionOutcome | null>(null); const [occurredAt, setOccurredAt] = useState(toLocalInput); const [minutes, setMinutes] = useState(''); const [summary, setSummary] = useState(''); const [followUp, setFollowUp] = useState(false); const [followTitle, setFollowTitle] = useState(''); const [assignedTo, setAssignedTo] = useState<string | null>(null); const [dueDate, setDueDate] = useState(''); const [saving, setSaving] = useState(false);
  const [savedDraftNotice, setSavedDraftNotice] = useState<'earlier_attempt' | 'follow_up_failed' | null>(null);
  const { contacts, profiles, contactId, selectedContact, contactSelectValue, assigneeSelectValue, loadingRequiredChoices, choicesError, retryChoices } =
    useInteractionChoices(customerId, { contactId: contactChoice, assigneeId: assignedTo, followUp });

  function close() {
    if (!savingRef.current) onClose();
  }

  const followUpFields = followUp ? {
    p_follow_up_title: followTitle.trim(),
    p_follow_up_content: `Follow-up from ${type} with ${selectedContact?.name || customerName}: ${summary.trim()}`,
    p_follow_up_assigned_to: assignedTo || undefined,
    p_follow_up_due_date: dueDate || undefined,
  } : {};

  function validateDraft() {
    if (!summary.trim()) { toast('error', 'Add a short call summary'); return; }
    if (followUp && !followTitle.trim()) { toast('error', 'Add a follow-up title'); return; }
    // Build + validate the occurred_at ISO string BEFORE any write: an empty or
    // unparseable datetime-local value must abort with zero rows written.
    const occurredDate = new Date(occurredAt);
    if (!occurredAt || Number.isNaN(occurredDate.getTime())) { toast('error', 'Enter a valid date and time for this interaction'); return; }
    const duration = minutes.trim() ? Math.round(Number(minutes) * 60) : null;
    if (duration !== null && (!Number.isFinite(duration) || duration < 0)) { toast('error', 'Duration must be a positive number of minutes'); return; }
    return { occurredAtIso: occurredDate.toISOString(), duration };
  }

  function settleSave(result: LogInteractionResult) {
    resetKey(); // the action committed — the next log is a new intent
    void logActivity({ event: 'call_logged', description: `${type === 'call' ? 'Logged call' : `Logged ${type}`} — ${outcome ? outcome.replace(/_/g, ' ') : 'no outcome'}`, performedBy: userId, entityType: 'customer_interaction', entityId: result.interaction_id, customerId });
    if (followUp && !result.follow_up_note_id) {
      Sentry.captureException(new Error(result.follow_up_error || 'interaction follow-up insert failed'), { extra: { context: 'LogInteractionModal.followUp' } });
      toast('warning', 'Interaction logged for ' + customerName + '. The follow-up could not be created.');
      if (activeForm.current) {
        setSavedDraftNotice('follow_up_failed');
        onLogged?.();
      }
      return;
    }
    const savedMessage = activeForm.current ? 'Interaction logged' : 'Interaction logged for ' + customerName;
    toast('success', result.follow_up_note_id ? savedMessage + '. Follow-up saved on Team Board.' : savedMessage);
    if (!activeForm.current) return;
    onLogged?.();
    onClose();
  }

  function reportSaveFailure(error: unknown) {
    // A replay mismatch means the earlier version committed. The old form can
    // report it, but only the current form may change the visible draft.
    if (hasRpcCode(error, RpcErrorCodes.INTERACTION_REPLAY_PAYLOAD_MISMATCH)) {
      toast('warning', 'Your earlier attempt already saved the interaction for ' + customerName + '.');
      if (activeForm.current) {
        setSavedDraftNotice('earlier_attempt');
        onLogged?.();
      }
      return;
    }
    Sentry.captureException(toSentryError(error), { extra: { context: 'LogInteractionModal.save' } });
    if (activeForm.current) {
      toast('error', sanitizeError(error));
    } else {
      toast('warning', 'Could not confirm the interaction was saved for ' + customerName + '. Check their timeline before logging it again.');
    }
  }

  const save = async () => {
    if (savingRef.current) return;
    const validated = validateDraft();
    if (!validated) return;
    const { occurredAtIso, duration } = validated;
    // Retrying a lookup must not silently change the contact on a pending intent.
    setContactId(contactId);
    savingRef.current = true;
    setSaving(true);
    try {
      // One idempotent RPC writes the interaction and the optional follow-up:
      // a retried request after a lost response replays the committed result
      // instead of double-logging the call. The server keeps the old
      // interaction-first behavior — a failed follow-up insert still commits
      // the call log and reports back via follow_up_note_id/follow_up_error.
      const { data, error } = await supabase.rpc('log_customer_interaction', {
        p_customer_id: customerId,
        p_interaction_type: callOnly ? 'call' : type,  // Office logs calls only, whatever was picked before
        p_direction: direction,
        p_occurred_at: occurredAtIso,
        p_summary: summary.trim(),
        p_contact_id: contactId || undefined,
        p_duration_seconds: duration ?? undefined,
        p_outcome: outcome ?? undefined,
        ...followUpFields,
        p_idempotency_key: getKey(),
      });
      if (error) throw error;
      const result = assertRpcResult<LogInteractionResult>(data, 'log_customer_interaction');
      settleSave(result);
    } catch (error: unknown) {
      reportSaveFailure(error);
    } finally {
      savingRef.current = false;
      if (activeForm.current) setSaving(false);
    }
  };


  return (
    <Modal
      open
      onClose={close}
      closeDisabled={saving}
      title="Log"
      accent="Interaction"
      subtitle={customerName}
      size="large"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={saving} onClick={close}>{savedDraftNotice ? 'Close' : 'Cancel'}</Button>
          <Button
            loading={saving}
            disabled={loadingRequiredChoices || savedDraftNotice !== null}
            icon={<PhoneCall className="h-4 w-4" />}
            showChevron={false}
            onClick={() => void save()}
          >
            {type === 'call' ? 'Log Call' : 'Log Interaction'}
          </Button>
        </div>
      }
    >
      <fieldset disabled={saving} className="phone-touch space-y-5">
        {savedDraftNotice && (
          <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            {savedDraftNotice === 'follow_up_failed'
              ? 'The interaction is in the customer timeline. Copy the follow-up details to add the task in Team Board.'
              : 'The earlier version is in the customer timeline. Your edits are still here to copy before you close.'}
          </p>
        )}
        {choicesError && (
          <div className="flex flex-wrap items-center gap-2" role="status">
            <p className="text-sm text-secondary">{choicesError} options could not load. Retry to see the missing options.</p>
            <Button variant="secondary" showChevron={false} disabled={saving} onClick={retryChoices}>Retry options</Button>
          </div>
        )}
        <label className="block text-sm font-medium text-secondary">
          Contact <span className="font-normal">(optional)</span>
          <select
            value={contactSelectValue}
            onChange={(event) => setContactId(event.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border border-gray-200 px-3 text-sm"
          >
            <option value={PENDING_OPTION} disabled hidden>Loading contacts…</option>
            <option value="">No contact selected</option>
            {contacts.map((contact) => (
              <option key={contact.id} value={contact.id}>
                {contact.name || contact.phone_display || contact.email || 'Unnamed contact'}{contact.is_primary ? ' (Primary)' : ''}
              </option>
            ))}
          </select>
        </label>
        {chips('Type', callOnly ? ['call'] : types, type, setType)}
        {chips('Direction', directions, direction, setDirection)}
        {chips('Outcome', outcomes, outcome, setOutcome)}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input label="When" type="datetime-local" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} />
          <Input label="Duration (minutes)" type="number" min="0" step="1" value={minutes} onChange={(event) => setMinutes(event.target.value)} />
        </div>
        <label className="block text-sm font-medium text-secondary">
          Summary
          <textarea data-autofocus={focusSummary || undefined} value={summary} onChange={(event) => setSummary(event.target.value)} rows={4}
            className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20" />
        </label>
        <div className="rounded-lg border border-gray-200 p-3">
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-nav-dark">
            <input type="checkbox" checked={followUp} onChange={(event) => setFollowUp(event.target.checked)} className="h-4 w-4 accent-crx-green" />
            Create follow-up
          </label>
          {followUp && (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input label="Title" value={followTitle} onChange={(event) => setFollowTitle(event.target.value)} />
              <label className="block text-sm font-medium text-secondary">
                Assignee
                <select value={assigneeSelectValue} onChange={(event) => setAssignedTo(event.target.value)}
                  className="mt-1 min-h-11 w-full rounded-lg border border-gray-200 px-3 text-sm">
                  <option value={PENDING_OPTION} disabled hidden>Loading assignees…</option>
                  <option value="">Unassigned</option>
                  {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.full_name}</option>)}
                </select>
              </label>
              <Input label="Due date" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
            </div>
          )}
        </div>
      </fieldset>
    </Modal>
  );
}
