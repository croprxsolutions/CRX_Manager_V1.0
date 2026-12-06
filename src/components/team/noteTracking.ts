import { localToday } from '../../lib/dateUtils';
import type { TeamNote } from '../../types';

type TrackedFields = Pick<TeamNote, 'note_type' | 'due_date' | 'assigned_to' | 'is_completed'>;

/** Mason 2026-12-02 (#2715): an announcement's date is its last day on the board (Central date), checked off or not. */
export function isPastAnnouncement(note: TrackedFields, today: string = localToday()): boolean {
  return note.note_type === 'announcement' && !!note.due_date && note.due_date.slice(0, 10) < today;
}

/** An open announcement past its last day: listed under History › Expired announcements. */
export function isExpiredAnnouncement(note: TrackedFields, today: string = localToday()): boolean {
  return !note.is_completed && isPastAnnouncement(note, today);
}

/** Mason 2026-12-02 (#2715): To-Dos, and notes or announcements with a due date or an assignee, are tracked work. */
export function isTrackedWork(note: TrackedFields): boolean {
  return note.note_type === 'todo' || !!note.due_date || !!note.assigned_to;
}

/** Past its due day (Central). Announcements expire instead of going overdue. */
export function isOverdueNote(note: TrackedFields, today: string = localToday()): boolean {
  return note.note_type !== 'announcement' && !note.is_completed && !!note.due_date && note.due_date.slice(0, 10) < today;
}
