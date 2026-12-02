import { useId, useState, type FormEvent } from 'react';
import { useLoad } from '../../hooks/useLoad';
import { checkMutationResult, supabase } from '../../lib/db';
import { hasPageAccess } from '../../lib/pagePermissions';
import { fetchAllRows, pageWithList } from '../../lib/pagedRead';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { Profile, TeamNote } from '../../types';
import Button from '../ui/Button';
import { LoadFailedState } from '../ui/EmptyState';
import Modal from '../ui/Modal';
import { useToast } from '../ui/Toast';

export type AssignmentTask = Pick<TeamNote, 'id' | 'title' | 'assigned_to' | 'due_date' | 'updated_at'> & {
  linked_entity_type: 'customer' | 'quote';
  linked_entity_id: string;
};

type Assignee = Pick<Profile, 'id' | 'full_name' | 'denied_pages'> & { role: string };

function canReceiveCallback(person: Assignee, task: AssignmentTask) {
  if (person.role !== 'admin' && person.role !== 'sales_rep') return false;
  const denied = person.denied_pages ?? [];
  return hasPageAccess(person.role, denied, 'office-cockpit')
    && hasPageAccess(person.role, denied, task.linked_entity_type === 'quote' ? 'quotes' : 'customers');
}

async function readAssignees(task: AssignmentTask) {
  const { data, error } = await fetchAllRows((from, to) => pageWithList(supabase.from('profiles')
    .select('id, full_name, role, denied_pages', { count: 'exact' }).eq('is_active', true).in('role', ['admin', 'sales_rep'])
    .order('full_name').order('id').range(from, to)));
  if (error || !data) throw error ?? new Error('Missing assignee list');
  return data.filter((person) => person.id !== task.assigned_to && canReceiveCallback(person, task));
}

async function saveAssignment(task: AssignmentTask, assignee: string) {
  const query = supabase.from('team_notes').update({ assigned_to: assignee, updated_at: new Date().toISOString() })
    .eq('id', task.id).eq('note_type', 'todo').eq('is_completed', false).is('deleted_at', null)
    .eq('linked_entity_type', task.linked_entity_type).eq('linked_entity_id', task.linked_entity_id)
    .eq('updated_at', task.updated_at);
  const sameDueDate = task.due_date === null ? query.is('due_date', null) : query.eq('due_date', task.due_date);
  const sameAssignee = task.assigned_to === null ? sameDueDate.is('assigned_to', null) : sameDueDate.eq('assigned_to', task.assigned_to);
  const result = await sameAssignee.select('id');
  try {
    checkMutationResult(result, 'Assign callback');
    return 'saved';
  } catch (error: unknown) {
    // A request can commit before the browser loses its response. Confirm the row without another write.
    const current = await supabase.from('team_notes').select('assigned_to, due_date, updated_at')
      .eq('id', task.id).eq('note_type', 'todo').eq('is_completed', false).is('deleted_at', null)
      .eq('linked_entity_type', task.linked_entity_type).eq('linked_entity_id', task.linked_entity_id).maybeSingle();
    if (current.error) throw current.error;
    if (!current.data || current.data.due_date !== task.due_date) return 'changed';
    if (current.data.assigned_to === assignee) return 'saved';
    if (current.data.assigned_to !== task.assigned_to || current.data.updated_at !== task.updated_at) return 'changed';
    throw error;
  }
}

export default function CallbackAssignmentModal({ task, onClose }: { task: AssignmentTask; onClose: () => void }) {
  const inputId = useId();
  const { toast } = useToast();
  const staff = useLoad(task.id, () => readAssignees(task));
  const [selected, setSelected] = useState('');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const choices = staff.status === 'loaded' && !staff.stale ? staff.data : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !selected || !choices?.some((person) => person.id === selected)) return;
    setSaving(true);
    setProblem('');
    try {
      const { data, error } = await supabase.from('profiles').select('id, full_name, role, denied_pages')
        .eq('id', selected).eq('is_active', true).maybeSingle();
      if (error) throw error;
      if (!data || !canReceiveCallback(data, task)) {
        setSelected('');
        setProblem('That person can no longer receive this callback. Choose someone else.');
        void staff.reload();
        return;
      }
      if (await saveAssignment(task, selected) === 'changed') {
        toast('warning', 'This callback changed. The queue has been refreshed.');
      } else {
        toast('success', 'Callback assignment saved.');
      }
      onClose();
    } catch (error: unknown) {
      Sentry.captureException(toSentryError(error), { tags: { action: 'assign_today_callback' } });
      setProblem('Could not confirm the assignment. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open closeDisabled={saving} onClose={onClose} title={task.assigned_to ? 'Reassign callback' : 'Assign callback'} subtitle={task.title}>
      <form onSubmit={(event) => void save(event)} className="space-y-4">
        {staff.status === 'loading' && <p role="status" className="text-sm text-secondary">Loading assignees…</p>}
        {(staff.status === 'failed' || (staff.status === 'loaded' && staff.stale)) && (
          <LoadFailedState title="Assignees could not be loaded" onRetry={() => void staff.reload()} />
        )}
        {choices && (choices.length ? (
          <div>
            <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-secondary">Assignee</label>
            <select id={inputId} required value={selected} disabled={saving || (staff.status === 'loaded' && staff.refreshing)}
              onChange={(event) => setSelected(event.target.value)}
              className="min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-nav-dark focus-visible:ring-2 focus-visible:ring-crx-green">
              <option value="">Choose an assignee</option>
              {choices.map((person) => <option key={person.id} value={person.id}>{person.full_name?.trim() || 'Name unavailable'}</option>)}
            </select>
          </div>
        ) : <p className="text-sm text-secondary">No eligible assignees available.</p>)}
        {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" className="min-h-11" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" className="min-h-11" loading={saving} disabled={!choices?.length || (staff.status === 'loaded' && staff.refreshing)}>Save assignment</Button>
        </div>
      </form>
    </Modal>
  );
}
