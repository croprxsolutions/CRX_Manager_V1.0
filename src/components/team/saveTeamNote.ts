import { checkMutationResult, supabase } from '../../lib/db';
import type { LinkedEntityType, NotePriority, NoteType, TeamNote } from '../../types';

/** Fired after a linked task saves so that record's Team Notes card reloads. */
export const TEAM_NOTES_CHANGED_EVENT = 'crx:team-notes-changed';
export type TeamNotesChanged = { entityType: LinkedEntityType; entityId: string };

export type NewTeamNote = {
  title: string;
  content: string | null;
  note_type: NoteType;
  priority: NotePriority;
  assigned_to: string | null;
  due_date: string | null;
  created_by: string;
  linked_entity_type: LinkedEntityType | null;
  linked_entity_id: string | null;
};

/**
 * Create a Team Board note under an id the form chose once (#2714). A retried save
 * reuses that id, so the primary key refuses a second copy if the first reply was lost.
 * Returns false when the earlier save already landed with different fields.
 */
export async function createTeamNote(id: string, fields: NewTeamNote) {
  const { error } = await supabase.from('team_notes').insert({ id, ...fields });
  if (!error) return true;
  if (error.code !== '23505') throw error;

  const prior = await supabase.from('team_notes')
    .select('title, content, note_type, priority, assigned_to, due_date, created_by, linked_entity_type, linked_entity_id, deleted_at')
    .eq('id', id).eq('created_by', fields.created_by).maybeSingle();
  if (prior.error || !prior.data) throw prior.error ?? error;
  if (prior.data.deleted_at) throw new Error('This task was saved and then deleted on Team Board. Close this form to start a new one.');
  const saved = prior.data;
  return (Object.keys(fields) as (keyof NewTeamNote)[]).every((key) => saved[key] === fields[key]);
}

type EditFields = Omit<NewTeamNote, 'created_by'>;
type EditableRow = Pick<TeamNote, 'title' | 'content' | 'note_type' | 'priority' | 'assigned_to' | 'due_date' | 'linked_entity_type' | 'linked_entity_id'>;

/** The eight form fields, with the form's own empty-to-null normalising. */
function formFields(row: EditableRow): Record<string, unknown> {
  return {
    title: row.title, content: row.content || null, note_type: row.note_type, priority: row.priority,
    assigned_to: row.assigned_to || null, due_date: row.due_date || null,
    linked_entity_type: row.linked_entity_type || null, linked_entity_id: row.linked_entity_id || null,
  };
}

/** Save an edit if its version is current, or reconcile the full draft after a retry. */
export async function updateTeamNote(opened: TeamNote, fields: EditFields): Promise<'saved' | 'conflict' | 'gone'> {
  const was = formFields(opened);
  const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== was[key]));
  const hasChanges = Object.keys(changed).length > 0;
  if (hasChanges) {
    const result = await supabase.from('team_notes').update({ ...changed, updated_at: new Date(Math.max(Date.now(), Date.parse(opened.updated_at) + 1)).toISOString() })
      .eq('id', opened.id).eq('updated_at', opened.updated_at).is('deleted_at', null).select();
    if (result.error || !Array.isArray(result.data) || result.data.length > 0) {
      checkMutationResult(result, 'Update note');
      return 'saved';
    }
  }
  return reconcileEdit(opened, fields, hasChanges);
}

/** Nothing was written: re-read the task and decide what this save means now. */
async function reconcileEdit(opened: TeamNote, fields: EditFields, hasChanges: boolean): Promise<'saved' | 'conflict' | 'gone'> {
  const current = await supabase.from('team_notes')
    .select('title, content, note_type, priority, assigned_to, due_date, linked_entity_type, linked_entity_id, deleted_at, updated_at')
    .eq('id', opened.id).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) throw new Error('This task is no longer available to you');
  if (current.data.deleted_at) return 'gone';
  const now = formFields(current.data as EditableRow);
  if (Object.entries(fields).every(([key, value]) => value === now[key])) return 'saved';
  if (hasChanges && current.data.updated_at === opened.updated_at) throw new Error('You can no longer edit this task');
  return 'conflict';
}
