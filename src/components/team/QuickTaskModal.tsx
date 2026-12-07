import { useState, useEffect, useId, useRef } from 'react';
import { Link as LinkIcon } from 'lucide-react';
import { supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../ui/Toast';
import Modal from '../ui/Modal';
import Input from '../ui/Input';
import Button from '../ui/Button';
import ConfirmModal from '../ui/ConfirmModal';
import type { LinkedEntityType, NoteType, NotePriority, Profile } from '../../types';
import { toSentryError } from '../../lib/sentryError';
import { createTeamNote, TEAM_NOTES_CHANGED_EVENT, type TeamNotesChanged } from './saveTeamNote';

interface QuickTaskModalProps {
  open: boolean;
  onClose: (saved?: boolean) => void;
  entityType: LinkedEntityType;
  entityId: string;
  prefillTitle?: string;
  prefillContent?: string;
  prefillAssignee?: string;
  callbackOnly?: boolean;
  onCreated?: () => void;
}

const entityDisplayNames: Record<LinkedEntityType, string> = {
  delivery: 'Delivery',
  order: 'Order',
  customer: 'Customer',
  job: 'Job',
  purchase_order: 'Purchase Order',
  quote: 'Quote',
  invoice: 'Invoice',
  product: 'Product',
};

// True when the form differs from how it opened (the prefill plus the default type, priority and no due date).
function formHasChanges(
  current: { title: string; content: string; assignedTo: string; noteType: NoteType; priority: NotePriority; dueDate: string },
  opened: { title: string; content: string; assignedTo: string },
) {
  return current.title !== opened.title || current.content !== opened.content || current.assignedTo !== opened.assignedTo
    || current.noteType !== 'todo' || current.priority !== 'medium' || current.dueDate !== '';
}

export default function QuickTaskModal({
  open,
  onClose,
  entityType,
  entityId,
  prefillTitle = '',
  prefillContent = '',
  prefillAssignee = '',
  callbackOnly = false,
  onCreated,
}: QuickTaskModalProps) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const fieldId = useId();

  const [title, setTitle] = useState(prefillTitle);
  const [content, setContent] = useState(prefillContent);
  const [noteType, setNoteType] = useState<NoteType>('todo');
  const [priority, setPriority] = useState<NotePriority>('medium');
  const [assignedTo, setAssignedTo] = useState(prefillAssignee);
  const [dueDate, setDueDate] = useState('');
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [assigneeStatus, setAssigneeStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [assigneeRetry, setAssigneeRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const noteIdRef = useRef<string | null>(null);
  const waitingForAssignee = callbackOnly && !!assignedTo && assigneeStatus !== 'ready';
  const callbackAssigneeUnavailable = callbackOnly && !!assignedTo && !profiles.some((person) => person.id === assignedTo);

  useEffect(() => { noteIdRef.current = null; }, [open, entityId]);

  // Reset form when modal opens with new prefill values
  useEffect(() => {
    if (open) {
      setTitle(prefillTitle);
      setContent(prefillContent);
      setAssignedTo(prefillAssignee);
      setNoteType('todo');
      setPriority('medium');
      setDueDate('');
      setConfirmDiscard(false);
    }
  }, [open, prefillTitle, prefillContent, prefillAssignee]);

  // Anything changed since the form opened. Closing then asks first, so typed text is never dropped by accident (#2715).
  const isDirty = formHasChanges(
    { title, content, assignedTo, noteType, priority, dueDate },
    { title: prefillTitle, content: prefillContent, assignedTo: prefillAssignee },
  );
  const requestClose = () => {
    if (saving) return;
    if (isDirty) setConfirmDiscard(true);
    else onClose();
  };

  // Load profiles for the assign-to dropdown
  useEffect(() => {
    if (!open) return;
    let current = true;
    (async () => {
      // PR-07 follow-up: assignee picker only uses p.id + p.full_name; safe via view.
      // Codex P2 (2026-05-16): exclude entity_recipient service profiles
      // (CMCTW LLC, Crop Rx Solutions) — they can't log in or receive tasks.
      const { data, error } = await supabase
        .from('profile_public_view')
        .select('id, full_name, role, is_active')
        .eq('is_active', true)
        .neq('role', 'entity_recipient')
        .order('full_name');
      if (!current) return;
      setAssigneeStatus(error || !data ? 'failed' : 'ready');
      if (data) setProfiles(data as unknown as Profile[]);
    })();
    return () => { current = false; };
  }, [open, assigneeRetry]);

  async function handleSave() {
    if (saving || waitingForAssignee) return;
    if (!profile) {
      toast('error', 'Please wait for profile to load');
      return;
    }
    if (!title.trim()) {
      toast('error', 'Title is required');
      return;
    }
    if (callbackAssigneeUnavailable) {
      toast('error', 'Choose an active assignee or select Unassigned.');
      return;
    }

    setSaving(true);
    try {
      // One id per opened form: a retried save cannot create a second task (#2714).
      noteIdRef.current ??= crypto.randomUUID();
      const matches = await createTeamNote(noteIdRef.current, {
        title: title.trim(),
        content: content.trim() || null,
        note_type: callbackOnly ? 'todo' : noteType,
        priority,
        assigned_to: assignedTo || null,
        due_date: dueDate || null,
        created_by: profile.id,
        linked_entity_type: entityType,
        linked_entity_id: entityId,
      });

      onCreated?.();
      window.dispatchEvent(new CustomEvent<TeamNotesChanged>(TEAM_NOTES_CHANGED_EVENT, { detail: { entityType, entityId } }));
      if (matches) toast('success', callbackOnly ? 'Callback saved' : 'Task created successfully');
      else toast('error', `The earlier ${callbackOnly ? 'callback' : 'task'} was already saved. Open it on Team Board to make changes.`);
      onClose(true);
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'QuickTaskModal.handleSave' } });
      const message = err instanceof Error ? err.message : 'Failed to create task';
      toast('error', message);
    } finally {
      setSaving(false);
    }
  }

  const selectClass =
    'w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green';

  return (
    <>
      <Modal open={open} closeDisabled={saving || confirmDiscard} onClose={requestClose} title={callbackOnly ? 'Schedule callback' : 'Quick Task'} accent={callbackOnly ? undefined : 'Note'}>
        <fieldset className="space-y-4" disabled={saving}>
          {/* Entity badge */}
          <div className="flex items-center gap-2 px-3 py-2 bg-gray-50 rounded-lg text-sm text-secondary">
            <LinkIcon className="w-4 h-4 shrink-0" />
            <span>Linked to: {entityDisplayNames[entityType]}</span>
          </div>

          <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />

          <div>
            <label htmlFor={`${fieldId}-content`} className="block text-sm font-medium text-secondary mb-1">Content</label>
            <textarea
              id={`${fieldId}-content`}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={3}
              aria-describedby={`${fieldId}-audience`}
              className={selectClass}
            />
            {/* Team Board is readable by every staff role, drivers included (Sol r4 on #2729). */}
            <p id={`${fieldId}-audience`} className="mt-1 text-xs text-secondary">
              Team Board is visible to all staff. Keep prices and quote details on the quote.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {!callbackOnly && <div>
              <label htmlFor={`${fieldId}-type`} className="block text-sm font-medium text-secondary mb-1">Type</label>
              <select id={`${fieldId}-type`} value={noteType} onChange={(e) => setNoteType(e.target.value as NoteType)} className={selectClass}>
                <option value="note">Note</option>
                <option value="todo">To-Do</option>
                <option value="announcement">Announcement</option>
              </select>
            </div>}
            <div>
              <label htmlFor={`${fieldId}-priority`} className="block text-sm font-medium text-secondary mb-1">Priority</label>
              <select id={`${fieldId}-priority`} value={priority} onChange={(e) => setPriority(e.target.value as NotePriority)} className={selectClass}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor={`${fieldId}-assignee`} className="block text-sm font-medium text-secondary mb-1">Assign To</label>
              <select id={`${fieldId}-assignee`} value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} className={selectClass}>
                <option value="">Unassigned</option>
                {callbackAssigneeUnavailable && (
                  <option value={assignedTo}>{assigneeStatus === 'loading' ? 'Loading assigned rep…' : 'Selected assignee unavailable'}</option>
                )}
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name?.trim() || 'Name unavailable'}</option>
                ))}
              </select>
              {callbackOnly && assigneeStatus === 'failed' && (
                <Button size="sm" variant="ghost" className="min-h-11" onClick={() => {
                  setAssigneeStatus('loading');
                  setAssigneeRetry((attempt) => attempt + 1);
                }}>Retry loading assignees</Button>
              )}
            </div>
            <Input label="Due Date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={requestClose} disabled={saving}>Cancel</Button>
            <Button onClick={handleSave} loading={saving} disabled={waitingForAssignee}>
              {callbackOnly ? 'Save callback' : 'Create Task'}
            </Button>
          </div>
        </fieldset>
      </Modal>
      <ConfirmModal
        open={open && confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={() => { setConfirmDiscard(false); onClose(); }}
        title={callbackOnly ? 'Discard this callback?' : 'Discard this task?'}
        message="What you typed in this form is not saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        variant="warning"
      />
    </>
  );
}
