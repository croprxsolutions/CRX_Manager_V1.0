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

/**
 * Save an edit (#2958): send only the fields the form changed, and only if nobody saved the
 * task since the form opened (matched on updated_at). Returns false when someone did, with
 * nothing written. shortcut: the version is a millisecond timestamp, so two saves in the same
 * millisecond could slip past; a version column would close that if it ever shows up.
 */
export async function updateTeamNote(opened: TeamNote, fields: Omit<NewTeamNote, 'created_by'>) {
  const was: Record<string, unknown> = {
    title: opened.title, content: opened.content || null, note_type: opened.note_type, priority: opened.priority,
    assigned_to: opened.assigned_to || null, due_date: opened.due_date || null,
    linked_entity_type: opened.linked_entity_type || null, linked_entity_id: opened.linked_entity_id || null,
  };
  const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== was[key]));
  if (Object.keys(changed).length === 0) return true;
  const result = await supabase.from('team_notes').update({ ...changed, updated_at: new Date().toISOString() })
    .eq('id', opened.id).eq('updated_at', opened.updated_at).select();
  if (!result.error && Array.isArray(result.data) && result.data.length === 0) return false;
  checkMutationResult(result, 'Update note');
  return true;
}
