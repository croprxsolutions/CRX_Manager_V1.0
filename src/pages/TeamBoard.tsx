import { useEffect, useState, useMemo, useRef , useCallback } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  Plus, CheckSquare, Square, Pin, Clock, Pencil, Trash2,
  MessageCircle, Activity, LayoutGrid, User, Users, History, ListChecks,
  AlertTriangle, PhoneCall, Timer,
} from 'lucide-react';
import Card, { CardHeader } from '../components/ui/Card';
import Button from '../components/ui/Button';
import Badge from '../components/ui/Badge';
import Modal from '../components/ui/Modal';
import ConfirmModal from '../components/ui/ConfirmModal';
import Input from '../components/ui/Input';
import { useToast } from '../components/ui/Toast';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import { useAuth } from '../contexts/AuthContext';
import { sanitizeError, supabase, checkMutationResult, assertRpcResult, hasRpcCode, RpcErrorCodes } from '../lib/db';
import { Sentry } from '../lib/sentry';
import { fetchAllRows, fetchAllRowsForIds, pageWithList } from '../lib/pagedRead';
import { addDaysToDate, BUSINESS_TIMEZONE, businessDayStartIso, parseLocalDate, todayInBusinessTz } from '../lib/dateUtils';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { useRealtimeNotes } from '../hooks/useRealtimeSubscription';
import TeamBoardFilters, { type FilterState } from '../components/team/TeamBoardFilters';
import CommentsSection from '../components/team/CommentsSection';
import TagsManager from '../components/team/TagsManager';
import ActivityFeed from '../components/team/ActivityFeed';
import NoteCard from '../components/team/NoteCard';
import EntityBadge from '../components/team/EntityBadge';
import NoteAttachments from '../components/team/NoteAttachments';
import NotePhotoUpload from '../components/team/NotePhotoUpload';
import CallbackOutcomeModal from '../components/team/CallbackOutcomeModal';
import { canUseTeamNotePhotos } from '../lib/privatePhotos';
import { hasPageAccess } from '../lib/pagePermissions';
import EmptyState, { LoadFailedState } from '../components/ui/EmptyState';
import HelpTip from '../components/ui/HelpTip';
import TodaysDeliveries from '../components/team/TodaysDeliveries';
import YesterdayRecap from '../components/team/YesterdayRecap';
import StaleTasksAlert from '../components/team/StaleTasksAlert';
import WorkloadView from '../components/team/WorkloadView';
import { isExpiredAnnouncement, isOverdueNote, isPastAnnouncement, isTrackedWork } from '../components/team/noteTracking';
import type { TeamNote, Profile, NoteType, NotePriority, ExtendedTeamNote, LinkedEntityType } from '../types';
import { useSearchParams } from 'react-router-dom';
import { toSentryError } from '../lib/sentryError';
import { createTeamNote, updateTeamNote } from '../components/team/saveTeamNote';
import { normalizeTeamNoteLinkId } from '../components/team/normalizeTeamNoteLinkId';

const priorityVariant: Record<NotePriority, 'default' | 'info' | 'warning' | 'error'> = {
  low: 'default',
  medium: 'info',
  high: 'warning',
  urgent: 'error',
};

type ViewTab = 'board' | 'my_tasks' | 'completed' | 'workload' | 'activity';

const emptyBoardFilters: FilterState = {
  search: '',
  tags: [],
  assignees: [],
  priorities: [],
  showCompleted: false,
  overdueOnly: false,
};


interface GlobalActivity {
  id: string;
  note_id: string;
  user_id: string;
  action_type: string;
  changes: Record<string, unknown> | null;
  created_at: string;
  user?: { full_name: string };
  note_title?: string;
}

export default function TeamBoard() {
  const { profile, role } = useAuth();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [notes, setNotes] = useState<ExtendedTeamNote[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [notesLoadFailed, setNotesLoadFailed] = useState(false);
  const [notesHaveLoaded, setNotesHaveLoaded] = useState(false);
  const notesRequest = useRef(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedNote, setSelectedNote] = useState<ExtendedTeamNote | null>(null);
  const [callbackTask, setCallbackTask] = useState<TeamNote | null>(null);
  const [editingNote, setEditingNote] = useState<TeamNote | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [noteType, setNoteType] = useState<NoteType>('note');
  const [priority, setPriority] = useState<NotePriority>('medium');
  const [assignedTo, setAssignedTo] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [linkedEntityType, setLinkedEntityType] = useState<string>('');
  const [linkedEntityId, setLinkedEntityId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<'comments' | 'activity'>('comments');
  const [attachmentRefresh, setAttachmentRefresh] = useState(0);
  const [viewTab, setViewTab] = useState<ViewTab>('board');
  const [isNoteDirty, setIsNoteDirty] = useState(false);
  const [confirmDiscardNote, setConfirmDiscardNote] = useState(false);
  const modalInitialized = useRef(false);
  const newNoteIdRef = useRef<string | null>(null);
  const [retryingNotes, setRetryingNotes] = useState(false);
  const blocker = useUnsavedChanges(modalOpen && isNoteDirty);

  // Global activity state
  const [globalActivities, setGlobalActivities] = useState<GlobalActivity[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityDateFrom, setActivityDateFrom] = useState('');
  const [activityDateTo, setActivityDateTo] = useState('');
  const [activityUser, setActivityUser] = useState('');
  const [activityAction, setActivityAction] = useState('');

  // Completed history state
  const [completedDateFrom, setCompletedDateFrom] = useState('');
  const [completedDateTo, setCompletedDateTo] = useState('');

  const [filters, setFilters] = useState<FilterState>(emptyBoardFilters);

  const isAdmin = role === 'admin';
  const canUseNotePhotos = canUseTeamNotePhotos(profile);
  const completeIdem = useIdempotencyKey('complete_team_note', profile?.id || '');
  const [completingNote, setCompletingNote] = useState<string | null>(null);

  const fetchProfiles = useCallback(async () => {
    // PR-07 follow-up: team picker only uses p.id + p.full_name; safe via view.
    // Codex P2 (2026-05-16): exclude entity_recipient service profiles
    // (CMCTW LLC, Crop Rx Solutions) — they can't log in or receive tasks.
    const { data, error } = await supabase.from('profile_public_view').select('id, full_name, role, is_active').eq('is_active', true).neq('role', 'entity_recipient').order('full_name');
    if (error) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_profiles' } });
      toast('error', 'Failed to load team members. Please try again.');
      return;
    }
    setProfiles((data || []) as Profile[]);
  }, [toast]);

  const fetchNotes = useCallback(async () => {
    const request = ++notesRequest.current;
    // Optimized: Fetch notes with completion info in a single query
    // Note: completed_by FK may be auto-named, so we use the column reference
    // PR-07 follow-up: dropped creator + assignee FK embeds; resolved via
    // profile_public_view post-fetch (see lookup below).
    // Paged: one read stops at the server's 1,000-row cap and would cut off the oldest open tasks (#2959).
    const { data: notesData, error: notesError } = await fetchAllRows((from, to) => pageWithList(supabase
      .from('team_notes')
      .select('*', { count: 'exact' })
      .is('deleted_at', null)
      .order('is_pinned', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)));

    if (request !== notesRequest.current) return;
    if (notesError) {
      Sentry.captureException(notesError, { tags: { source: 'fetch', action: 'load_notes' } });
      setNotesLoadFailed(true);
      setLoading(false);
      return;
    }

    if (notesData && notesData.length > 0) {
      // Batch fetch all tags in one query instead of per-note
      const noteIds = notesData.map((n: { id: string }) => n.id);
      const { data: allTagLinks } = await fetchAllRowsForIds<{ note_id: string; note_tags: { id: string; name: string; color: string } | null }, string>(noteIds, (ids, from, to) => supabase
        .from('team_note_tags')
        .select('note_id, tag_id, note_tags(id, name, color)', { count: 'exact' })
        .in('note_id', ids)
        .order('note_id')
        .order('tag_id')
        .range(from, to) as unknown as ReturnType<typeof pageWithList<{ note_id: string; note_tags: { id: string; name: string; color: string } | null }>>);

      // Batch fetch comment counts
      const { data: commentCounts } = await fetchAllRowsForIds<{ note_id: string }, string>(noteIds, (ids, from, to) => supabase
        .from('team_note_comments')
        .select('note_id, id', { count: 'exact' })
        .in('note_id', ids)
        .is('deleted_at', null)
        .order('id')
        .range(from, to));

      // Build lookup maps
      const tagMap: Record<string, Array<{ id: string; name: string; color: string }>> = {};
      (allTagLinks || []).forEach((link) => {
        if (!link.note_tags) return;
        if (!tagMap[link.note_id]) tagMap[link.note_id] = [];
        tagMap[link.note_id].push(link.note_tags);
      });

      const countMap: Record<string, number> = {};
      (commentCounts || []).forEach((c: { note_id: string }) => {
        countMap[c.note_id] = (countMap[c.note_id] || 0) + 1;
      });

      // PR-07 follow-up: resolve creator/assignee/completer names via
      // profile_public_view in one batched fetch (replaces the prior
      // creator/assignee FK embeds + the existing completer post-fetch).
      const profileIds = [...new Set([
        ...notesData.map((n: { created_by?: string | null }) => n.created_by),
        ...notesData.map((n: { assigned_to?: string | null }) => n.assigned_to),
        ...notesData.map((n: { completed_by?: string | null }) => n.completed_by),
      ].filter(Boolean) as string[])];
      const profileMap: Record<string, { full_name: string }> = {};
      if (profileIds.length > 0) {
        const { data: profileRows } = await supabase
          .from('profile_public_view')
          .select('id, full_name')
          .in('id', profileIds);
        (profileRows || []).forEach((p: { id: string | null; full_name: string | null }) => {
          if (p.id) profileMap[p.id] = { full_name: p.full_name ?? '' };
        });
      }

      const notesWithExtras = (notesData as (TeamNote & { id: string; created_by?: string | null; assigned_to?: string | null; completed_by?: string | null })[]).map((note) => ({
        ...note,
        tags: tagMap[note.id] || [],
        comment_count: countMap[note.id] || 0,
        creator: note.created_by ? (profileMap[note.created_by] || null) : null,
        assignee: note.assigned_to ? (profileMap[note.assigned_to] || null) : null,
        completer: note.completed_by ? (profileMap[note.completed_by] || null) : null,
      }));

      if (request !== notesRequest.current) return;
      setNotes(notesWithExtras as ExtendedTeamNote[]);
    } else {
      setNotes([]);
    }
    setNotesHaveLoaded(true);
    setNotesLoadFailed(false);
    setLoading(false);
  }, []);

  const retryNotes = async () => {
    setRetryingNotes(true);
    try { await fetchNotes(); } finally { setRetryingNotes(false); }
  };

  useRealtimeNotes(() => {
    fetchNotes();
  });

  const activityRequest = useRef(0);
  const fetchGlobalActivity = useCallback(async () => {
    // Each read takes a number; only the newest read may set the rows, the error or the spinner.
    const seq = ++activityRequest.current;
    setActivityLoading(true);
    // A thrown read must not leave the log spinning, so the flag is reset in finally.
    try {
    let query = supabase
      .from('note_activity_log')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);

    // Whole Chicago business days, not UTC days (KI-18). A typed year past 9999 is no
    // business day, and 9999-12-31 has no next day: such a bound means "no limit".
    const isPlainDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
    // Before 1883 Chicago had no standard offset, so the exact start throws; 06:00Z is close enough for a filter.
    const dayStart = (d: string) => { try { return businessDayStartIso(d); } catch { return `${d}T06:00:00Z`; } };
    if (activityDateFrom && isPlainDay(activityDateFrom)) {
      query = query.gte('created_at', dayStart(activityDateFrom));
    }
    if (activityDateTo && isPlainDay(activityDateTo) && activityDateTo < '9999-12-31') {
      query = query.lt('created_at', dayStart(addDaysToDate(activityDateTo, 1)));
    }
    if (activityUser) {
      query = query.eq('user_id', activityUser);
    }
    if (activityAction) {
      query = query.eq('action_type', activityAction);
    }

    const { data, error } = await query;
    if (seq !== activityRequest.current) return;

    if (error) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_activity_log' } });
      toast('error', 'Failed to load activity log. Please try again.');
      return;
    }

    if (data && data.length > 0) {
      // Fetch note titles for context
      const noteIds = [...new Set(data.map((a: { note_id: string | null }) => a.note_id).filter((x): x is string => Boolean(x)))];
      const titleMap: Record<string, string> = {};

      if (noteIds.length > 0) {
        const { data: noteData } = await supabase
          .from('team_notes')
          .select('id, title')
          .in('id', noteIds);

        (noteData || []).forEach((n: { id: string; title: string }) => { titleMap[n.id] = n.title; });
      }

      // PR-07 follow-up: resolve actor names via profile_public_view (safe columns
      // only) so the global activity log keeps showing names after profiles_select
      // tightens to admin-or-self.
      const userIds = [...new Set(data.map((a: { user_id: string }) => a.user_id).filter(Boolean))];
      const userMap: Record<string, { full_name: string }> = {};
      if (userIds.length > 0) {
        const { data: userData } = await supabase
          .from('profile_public_view')
          .select('id, full_name')
          .in('id', userIds);
        (userData || []).forEach((u: { id: string | null; full_name: string | null }) => {
          if (u.id) userMap[u.id] = { full_name: u.full_name ?? '' };
        });
      }

      const enriched = (data as (GlobalActivity & { note_id: string; user_id: string; changes?: Record<string, unknown> | null })[]).map((a) => ({
        ...a,
        note_title: titleMap[a.note_id] || ((a.changes as Record<string, Record<string, unknown>> | null)?.note?.title as string) || 'Deleted note',
        user: userMap[a.user_id],
      }));

      if (seq !== activityRequest.current) return;
      setGlobalActivities(enriched);
    } else {
      setGlobalActivities([]);
    }
    } catch (err) {
      if (seq !== activityRequest.current) return;
      // A thrown read: say so and drop the old rows, which belong to a different filter.
      Sentry.captureException(err, { tags: { source: 'fetch', action: 'load_activity_log' } });
      toast('error', 'Failed to load activity log. Please try again.');
      setGlobalActivities([]);
    } finally {
      if (seq === activityRequest.current) setActivityLoading(false);
    }
  }, [activityDateFrom, activityDateTo, activityUser, activityAction, toast]);

  const openNoteDetail = useCallback(async (noteId: string) => {
    let note = notes.find(n => n.id === noteId);

    // If not found in local state (e.g., page just loaded), fetch it directly
    if (!note) {
      // PR-07 follow-up: dropped creator + assignee FK embeds; resolve via
      // profile_public_view post-fetch.
      const { data, error } = await supabase
        .from('team_notes')
        .select('*')
        .eq('id', noteId)
        .is('deleted_at', null)
        .maybeSingle();

      if (error) {
        Sentry.captureException(error, { tags: { source: 'fetch', action: 'open_team_note_detail' } });
        toast('error', 'Unable to open that note right now. Please try again.');
        return;
      }

      if (data) {
        const ids = [data.created_by, data.assigned_to].filter(Boolean) as string[];
        const profMap: Record<string, { full_name: string }> = {};
        if (ids.length > 0) {
          const { data: profs } = await supabase
            .from('profile_public_view')
            .select('id, full_name')
            .in('id', ids);
          (profs || []).forEach((p: { id: string | null; full_name: string | null }) => {
            if (p.id) profMap[p.id] = { full_name: p.full_name ?? '' };
          });
        }
        note = {
          ...(data as ExtendedTeamNote),
          creator: data.created_by ? profMap[data.created_by] || null : null,
          assignee: data.assigned_to ? profMap[data.assigned_to] || null : null,
        } as ExtendedTeamNote;
      }
    }

    // `replace: true` on both arms: a plain setSearchParams PUSHES a clean
    // /team-board entry, so Back restores ?note=… , this effect re-opens the
    // note and pushes again — the user can never get back to Notifications.
    // Replacing consumes the deep link in place (Codex P2 on PR #351).
    if (note) {
      setSelectedNote(note);
      setDetailModalOpen(true);
      setSearchParams({}, { replace: true });
    } else {
      // Deleted or inaccessible note behind a stale ?note= link: say so and
      // clear the param instead of silently doing nothing.
      toast('error', 'That note no longer exists — it may have been deleted.');
      setSearchParams({}, { replace: true });
    }
  }, [notes, setSearchParams, toast]);

  // Initial load — fetch notes and profiles once on mount
  useEffect(() => {
    fetchNotes();
    fetchProfiles();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep-link: open a note when ?note=<id> is in the URL. Waits for the
  // initial fetch (loading) instead of notes.length — the old guard skipped
  // the lone mount-time run on a cold load (notes not fetched yet) and never
  // re-fired, so notification links landed on the board without opening the
  // note. openNoteDetail falls back to fetching by id, so an empty board or
  // a note missing from local state still resolves.
  useEffect(() => {
    const noteId = searchParams.get('note');
    if (noteId && !loading) {
      openNoteDetail(noteId);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, loading]);

  useEffect(() => {
    if (viewTab === 'activity') {
      fetchGlobalActivity();
    }
  }, [viewTab, activityDateFrom, activityDateTo, activityUser, activityAction, fetchGlobalActivity]);

  // Track dirty state for note modal form
  useEffect(() => {
    if (modalInitialized.current) setIsNoteDirty(true);
  }, [title, content, noteType, priority, assignedTo, dueDate, linkedEntityType, linkedEntityId]);

  const resetForm = () => {
    setTitle('');
    setContent('');
    setNoteType('note');
    setPriority('medium');
    setAssignedTo('');
    setDueDate('');
    setLinkedEntityType('');
    setLinkedEntityId('');
    setEditingNote(null);
    setIsNoteDirty(false);
    newNoteIdRef.current = null;
    modalInitialized.current = false;
  };

  const closeNoteForm = () => {
    setConfirmDiscardNote(false);
    setModalOpen(false);
    resetForm();
  };

  // Closing an edited form (Escape, outside click, the X or Cancel) asks first, so typed text is never dropped by accident.
  const requestCloseNoteForm = () => {
    if (saving) return;
    if (isNoteDirty) setConfirmDiscardNote(true);
    else closeNoteForm();
  };

  const openAddModal = (type: NoteType = 'note', assignee = '') => {
    resetForm();
    setNoteType(type);
    setAssignedTo(assignee);
    setModalOpen(true);
    requestAnimationFrame(() => { modalInitialized.current = true; });
  };

  const openEditModal = (note: TeamNote) => {
    setEditingNote(note);
    setTitle(note.title);
    setContent(note.content || '');
    setNoteType(note.note_type);
    setPriority(note.priority);
    setAssignedTo(note.assigned_to || '');
    setDueDate(note.due_date || '');
    setLinkedEntityType(note.linked_entity_type || '');
    setLinkedEntityId(note.linked_entity_id || '');
    setModalOpen(true);
    requestAnimationFrame(() => { modalInitialized.current = true; });
  };

  const handleSave = async () => {
    if (!title.trim()) return;

    const normalizedLinkId = normalizeTeamNoteLinkId(linkedEntityId);
    if (linkedEntityId.trim() && !normalizedLinkId) {
      toast('error', 'That Entity ID is not a valid record ID. Paste the full ID and save again.');
      return;
    }

    // Guard: Ensure profile is loaded before creating/updating notes
    if (!profile) {
      toast('error', 'Please wait for profile to load');
      return;
    }

    setSaving(true);

    try {
      const fields = {
        title,
        content: content || null,
        note_type: noteType,
        priority,
        assigned_to: assignedTo || null,
        due_date: dueDate || null,
        linked_entity_type: (linkedEntityType || null) as LinkedEntityType | null,
        linked_entity_id: normalizedLinkId,
      };
      if (editingNote) {
        const outcome = await updateTeamNote(editingNote, fields);
        if (outcome === 'conflict') {
          toast('error', 'This task changed since you opened this form, so this save wrote nothing. Your edits are still here: copy them, close the form, and reopen the task to see the latest.');
          fetchNotes();
          return;
        }
        if (outcome === 'gone') {
          toast('error', 'This task was deleted by someone else. Your edits are still here to copy. You can close this form. Refreshing the board.');
          fetchNotes();
          return;
        }
        toast('success', 'Note updated');
      } else {
        // One id per opened form: a retried save cannot create a second note (#2714).
        newNoteIdRef.current ??= crypto.randomUUID();
        const matches = await createTeamNote(newNoteIdRef.current, { ...fields, created_by: profile.id });
        if (matches) toast('success', noteType === 'todo' ? 'Task added' : 'Note added');
        else toast('error', 'The earlier save already reached Team Board. Open it there to make changes.');
      }
      setModalOpen(false);
      resetForm();
      fetchNotes();
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'save_team_note' } });
      toast('error', sanitizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (noteId: string) => {
    // Guard: Ensure profile is loaded
    if (!profile) {
      toast('error', 'Please wait for profile to load');
      return;
    }

    setDeleting(true);
    // Soft delete: set deleted_at timestamp for audit trail
    try {
      const result = await supabase
        .from('team_notes')
        .update({
          deleted_at: new Date().toISOString(),
          deleted_by: profile.id,
        })
        .eq('id', noteId)
        .select();
      checkMutationResult(result, 'Delete note');
      toast('success', 'Note deleted');
      setDeleteConfirmId(null);
      fetchNotes();
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'delete_team_note' } });
      toast('error', sanitizeError(err));
    } finally {
      setDeleting(false);
    }
  };

  const toggleComplete = async (note: TeamNote) => {
    // Guard: Ensure profile is loaded
    if (!profile) {
      toast('error', 'Please wait for profile to load');
      return;
    }
    // One completion at a time: the idempotency key is page-scoped, so a
    // second click before the first resolves would reuse the in-flight key
    // for a different payload and trip the server's replay-mismatch guard.
    if (completingNote) return;
    setCompletingNote(note.id);

    try {
      // Completion goes through the complete_team_note RPC (not a direct
      // table update) so the ASSIGNEE can complete tasks delegated to them —
      // tnotes_update RLS only allows the creator or an admin.
      const { data, error } = await supabase.rpc('complete_team_note', {
        p_note_id: note.id,
        p_completed: !note.is_completed,
        p_idempotency_key: completeIdem.getKey(),
      });
      if (error) throw error;
      assertRpcResult(data, 'complete_team_note');
      completeIdem.resetKey();
      fetchNotes();
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'toggle_note_completion' } });
      if (hasRpcCode(err, RpcErrorCodes.NOT_AUTHORIZED_TO_COMPLETE)) {
        toast('error', 'Only the person who created this note, the person it is assigned to, or an admin can check it off.');
      } else if (hasRpcCode(err, RpcErrorCodes.NOTE_NOT_FOUND)) {
        toast('error', 'This note was deleted by someone else. Refreshing the board.');
        fetchNotes();
      } else if (hasRpcCode(err, RpcErrorCodes.COMPLETE_REPLAY_PAYLOAD_MISMATCH)) {
        // A previous call committed but its response was lost, leaving a
        // stale key behind. Discard it so the next click works.
        completeIdem.resetKey();
        toast('error', 'That last change already went through. Please try again.');
        fetchNotes();
      } else if (hasRpcCode(err, RpcErrorCodes.PROFILE_INACTIVE)) {
        toast('error', 'Your account is inactive. Ask an admin to reactivate it before completing tasks.');
      } else {
        toast('error', sanitizeError(err));
      }
    } finally {
      setCompletingNote(null);
    }
  };

  const togglePin = async (note: TeamNote) => {
    try {
      const result = await supabase
        .from('team_notes')
        .update({ is_pinned: !note.is_pinned })
        .eq('id', note.id)
        .select();
      checkMutationResult(result, 'Toggle note pin');
      fetchNotes();
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'toggle_note_pin' } });
      toast('error', sanitizeError(err));
    }
  };

  const canEdit = (note: TeamNote) => isAdmin || note.created_by === profile?.id;

  // Mirrors complete_team_note's authorization so the checkbox only shows to
  // people whose click can actually succeed (creator, assignee, or admin).
  const canComplete = (note: TeamNote) =>
    isAdmin || note.created_by === profile?.id || note.assigned_to === profile?.id;

  const canLogCallback = (note: TeamNote) => {
    const denied = profile?.denied_pages ?? [];
    return profile?.is_active === true && (role === 'admin' || role === 'sales_rep' || role === 'office') && canComplete(note) && note.note_type === 'todo' && !note.is_completed
      // Customer-linked tasks only (Mason, 2026-12-06); quote callbacks keep the checkbox until quote support ships.
      && note.linked_entity_type === 'customer' && !!note.linked_entity_id && hasPageAccess(role, denied, 'customers');
  };

  // ── Filtering ──
  const applyFilters = (notesList: ExtendedTeamNote[]): ExtendedTeamNote[] => {
    return notesList.filter(note => {
      if (!filters.showCompleted && note.is_completed) return false;
      if (filters.overdueOnly && !isOverdue(note)) return false;

      const searchLower = filters.search.trim().toLowerCase();
      if (searchLower) {
        const matchesTitle = note.title.toLowerCase().includes(searchLower);
        const matchesContent = note.content?.toLowerCase().includes(searchLower);
        if (!matchesTitle && !matchesContent) return false;
      }

      if (filters.tags.length > 0) {
        const noteTags = note.tags?.map(t => t.id) || [];
        if (!filters.tags.some(tagId => noteTags.includes(tagId))) return false;
      }

      if (filters.assignees.length > 0) {
        const matchesUnassigned = filters.assignees.includes('unassigned') && !note.assigned_to;
        const matchesAssignee = note.assigned_to && filters.assignees.includes(note.assigned_to);
        if (!matchesUnassigned && !matchesAssignee) return false;
      }

      if (filters.priorities.length > 0) {
        if (!filters.priorities.includes(note.priority)) return false;
      }

      return true;
    });
  };

  // Expired announcements leave the board and live in History (Mason, 2026-12-02, #2715).
  // Keyed on the Central date so counts and lists move together when the day turns over.
  const [businessToday, setBusinessToday] = useState(() => todayInBusinessTz());
  useEffect(() => {
    // Re-check the Central date each minute so an open board drops expired announcements at midnight.
    const timer = window.setInterval(() => setBusinessToday(todayInBusinessTz()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const boardNotes = useMemo(() => notes.filter(n => !isPastAnnouncement(n, businessToday)), [notes, businessToday]);

  // ── Computed stats ──
  const stats = useMemo(() => {
    const open = boardNotes.filter(n => !n.is_completed);
    const completed = boardNotes.filter(n => n.is_completed);
    const now = new Date();
    // Overdue only after the due day has passed (by the Chicago date), not from its first minute.
    const overdue = open.filter(n => isOverdueNote(n, businessToday));
    const myTasks = open.filter(n => n.assigned_to === profile?.id);

    // Completed this week
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const completedThisWeek = completed.filter(
      n => n.completed_at && new Date(n.completed_at) >= weekAgo
    );

    return {
      total: boardNotes.length,
      open: open.length,
      completed: completed.length,
      overdue: overdue.length,
      myTasks: myTasks.length,
      completedThisWeek: completedThisWeek.length,
    };
  }, [boardNotes, businessToday, profile?.id]);

  // ── Helpers ──
  const isOverdue = (note: TeamNote) => isOverdueNote(note, businessToday);

  const getTimeToComplete = (created: string, completed: string) => {
    const diffMs = new Date(completed).getTime() - new Date(created).getTime();
    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    const days = Math.floor(hours / 24);
    if (days > 0) return `${days}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h`;
    const mins = Math.floor(diffMs / (1000 * 60));
    return `${mins}m`;
  };

  const notesByType = (type: NoteType) => applyFilters(boardNotes).filter((n) => n.note_type === type);
  const getName = (p: TeamNote['creator'] | { full_name: string } | null | undefined) => (p as unknown as { full_name: string })?.full_name || '';

  const formatDueDate = (d: string) => parseLocalDate(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const formatCompletedDate = (d: string) => new Date(d).toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE, month: 'short', day: 'numeric', year: 'numeric' });
  const formatDateTime = (d: string) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  const handleNoteClick = useCallback((note: ExtendedTeamNote) => {
    setSelectedNote(note);
    setDetailModalOpen(true);
  }, []);

  // Keep the board's comment count in step with the open task's comments after a post or delete (#2715).
  const updateCommentCount = useCallback((noteId: string, count: number) => {
    setNotes((prev) => (prev.some((n) => n.id === noteId && n.comment_count !== count)
      ? prev.map((n) => (n.id === noteId ? { ...n, comment_count: count } : n))
      : prev));
    setSelectedNote((prev) => (prev && prev.id === noteId && prev.comment_count !== count ? { ...prev, comment_count: count } : prev));
  }, []);

  const handleDeleteNote = useCallback((noteId: string) => {
    setDeleteConfirmId(noteId);
  }, []);

  // ── Global Activity action formatting ──
  const getActivityIcon = (action: string) => {
    switch (action) {
      case 'created': return <Plus className="w-4 h-4 text-blue-500" />;
      case 'completed': return <CheckSquare className="w-4 h-4 text-green-500" />;
      case 'reopened': return <Square className="w-4 h-4 text-amber-500" />;
      case 'updated': return <Pencil className="w-4 h-4 text-gray-500" />;
      case 'commented': return <MessageCircle className="w-4 h-4 text-purple-500" />;
      case 'comment_edited': return <Pencil className="w-4 h-4 text-purple-400" />;
      case 'comment_deleted': return <Trash2 className="w-4 h-4 text-purple-300" />;
      case 'assigned': return <User className="w-4 h-4 text-cyan-500" />;
      case 'deleted': return <Trash2 className="w-4 h-4 text-red-500" />;
      default: return <Activity className="w-4 h-4 text-gray-400" />;
    }
  };

  const getActivityText = (a: GlobalActivity) => {
    const user = (a.user as { full_name: string } | undefined)?.full_name || 'Someone';
    const actionMap: Record<string, string> = {
      created: 'created',
      completed: 'completed',
      reopened: 'reopened',
      updated: 'updated',
      commented: 'commented on',
      comment_edited: 'edited a comment on',
      comment_deleted: 'deleted a comment on',
      assigned: 'changed assignment on',
      deleted: 'deleted',
    };
    return { user, action: actionMap[a.action_type] || a.action_type };
  };

  // ── Loading state ──
  if (loading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-64 bg-gray-100 rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  if (notesLoadFailed && !notesHaveLoaded) {
    return <Card><LoadFailedState title="Team Board could not load" onRetry={() => { setLoading(true); fetchNotes(); }} /></Card>;
  }

  // ── View-specific content ──
  const myTasks = boardNotes.filter(n => !n.is_completed && n.assigned_to === profile?.id)
    .sort((a, b) => {
      // Overdue first, then by priority, then by due date
      const aOverdue = isOverdue(a) ? 0 : 1;
      const bOverdue = isOverdue(b) ? 0 : 1;
      if (aOverdue !== bOverdue) return aOverdue - bOverdue;
      const priOrder: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
      if (priOrder[a.priority] !== priOrder[b.priority]) return priOrder[a.priority] - priOrder[b.priority];
      return (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31');
    });

  const pinnedAndAnnouncements = boardNotes
    .filter(n => !n.is_completed && (n.is_pinned || n.note_type === 'announcement'));

  const expiredAnnouncements = notes
    .filter(n => isExpiredAnnouncement(n, businessToday))
    .sort((a, b) => (b.due_date || '').localeCompare(a.due_date || ''));

  // History › Completed: checked-off items of every kind belong here, past announcements included (the board uses boardNotes).
  const completedNotes = notes
    .filter(n => n.is_completed)
    .filter(n => {
      if (!completedDateFrom && !completedDateTo) return true;
      if (!n.completed_at) return false;
      const completedDay = todayInBusinessTz(new Date(n.completed_at));
      return (!completedDateFrom || completedDay >= completedDateFrom) && (!completedDateTo || completedDay <= completedDateTo);
    })
    .sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || ''));

  return (
    <div className="phone-touch space-y-4">
      {notesLoadFailed && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span>Could not refresh notes. The board may be out of date.</span>
          <Button onClick={retryNotes} loading={retryingNotes} variant="secondary">Retry notes</Button>
        </div>
      )}
      {/* ── Stats Bar ── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div
          role="button"
          tabIndex={0}
          aria-pressed={viewTab === 'board' && filters.showCompleted && !filters.overdueOnly}
          className={`bg-white rounded-xl border p-3 cursor-pointer transition-all ${viewTab === 'board' && filters.showCompleted && !filters.overdueOnly ? 'border-crx-green ring-1 ring-crx-green/20' : 'border-gray-100 hover:border-gray-200'}`}
          onClick={() => { setViewTab('board'); setFilters({ ...emptyBoardFilters, showCompleted: true }); }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViewTab('board'); setFilters({ ...emptyBoardFilters, showCompleted: true }); } }}
        >
          <div className="flex items-center gap-2 mb-1">
            <LayoutGrid className="w-4 h-4 text-blue-500" />
            <span className="text-xs text-secondary font-medium">Total</span>
          </div>
          <p className="text-xl font-semibold font-heading text-nav-dark">{stats.total}</p>
        </div>
        <div
          role="button"
          tabIndex={0}
          aria-pressed={viewTab === 'board' && !filters.showCompleted && !filters.overdueOnly}
          className={`bg-white rounded-xl border p-3 cursor-pointer transition-all ${viewTab === 'board' && !filters.showCompleted && !filters.overdueOnly ? 'border-crx-green ring-1 ring-crx-green/20' : 'border-gray-100 hover:border-gray-200'}`}
          onClick={() => { setViewTab('board'); setFilters(emptyBoardFilters); }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViewTab('board'); setFilters(emptyBoardFilters); } }}
        >
          <div className="flex items-center gap-2 mb-1">
            <ListChecks className="w-4 h-4 text-amber-500" />
            <span className="text-xs text-secondary font-medium">Open</span>
          </div>
          <p className="text-xl font-semibold font-heading text-nav-dark">{stats.open}</p>
        </div>
        <div
          role="button"
          tabIndex={0}
          className={`bg-white rounded-xl border p-3 cursor-pointer transition-all ${viewTab === 'my_tasks' ? 'border-crx-green ring-1 ring-crx-green/20' : 'border-gray-100 hover:border-gray-200'}`}
          onClick={() => setViewTab('my_tasks')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViewTab('my_tasks'); } }}
        >
          <div className="flex items-center gap-2 mb-1">
            <User className="w-4 h-4 text-crx-green" />
            <span className="text-xs text-secondary font-medium">My Tasks</span>
          </div>
          <p className="text-xl font-semibold font-heading text-crx-green">{stats.myTasks}</p>
        </div>
        <div
          role="button"
          tabIndex={0}
          aria-pressed={viewTab === 'board' && filters.overdueOnly}
          className={`bg-white rounded-xl border p-3 cursor-pointer transition-all ${viewTab === 'board' && filters.overdueOnly ? 'border-crx-green ring-1 ring-crx-green/20' : 'border-gray-100 hover:border-gray-200'}`}
          onClick={() => { setViewTab('board'); setFilters({ ...emptyBoardFilters, overdueOnly: true }); }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViewTab('board'); setFilters({ ...emptyBoardFilters, overdueOnly: true }); } }}
        >
          <div className="flex items-center gap-2 mb-1">
            <AlertTriangle className="w-4 h-4 text-red-500" />
            <span className="text-xs text-secondary font-medium">Overdue</span>
          </div>
          <p className={`text-xl font-semibold font-heading ${stats.overdue > 0 ? 'text-red-600' : 'text-nav-dark'}`}>
            {stats.overdue}
          </p>
        </div>
        <div
          role="button"
          tabIndex={0}
          className={`bg-white rounded-xl border p-3 cursor-pointer transition-all ${viewTab === 'completed' ? 'border-crx-green ring-1 ring-crx-green/20' : 'border-gray-100 hover:border-gray-200'}`}
          onClick={() => setViewTab('completed')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViewTab('completed'); } }}
        >
          <div className="flex items-center gap-2 mb-1">
            <CheckSquare className="w-4 h-4 text-green-500" />
            <span className="text-xs text-secondary font-medium">Completed</span>
          </div>
          <p className="text-xl font-semibold font-heading text-nav-dark">{stats.completed}</p>
          <p className="text-[10px] text-crx-green mt-0.5">+{stats.completedThisWeek} this week</p>
        </div>
        <div
          role="button"
          tabIndex={0}
          className={`bg-white rounded-xl border p-3 cursor-pointer transition-all ${viewTab === 'activity' ? 'border-crx-green ring-1 ring-crx-green/20' : 'border-gray-100 hover:border-gray-200'}`}
          onClick={() => setViewTab('activity')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViewTab('activity'); } }}
        >
          <div className="flex items-center gap-2 mb-1">
            <Activity className="w-4 h-4 text-purple-500" />
            <span className="text-xs text-secondary font-medium">Activity</span>
          </div>
          <p className="text-xs text-secondary mt-1">Full audit log</p>
        </div>
      </div>

      {/* ── Tab Navigation (horizontally scrollable on mobile) ── */}
      <div className="flex border-b border-gray-200 overflow-x-auto -mx-1 px-1 scrollbar-hide">
        {([
          { id: 'board' as const, label: 'Board', icon: <LayoutGrid className="w-4 h-4" /> },
          { id: 'my_tasks' as const, label: 'My Tasks', icon: <User className="w-4 h-4" />, count: stats.myTasks },
          { id: 'completed' as const, label: 'Completed', icon: <History className="w-4 h-4" />, count: stats.completed },
          { id: 'workload' as const, label: 'Workload', icon: <Users className="w-4 h-4" /> },
          { id: 'activity' as const, label: 'Activity', icon: <Activity className="w-4 h-4" /> },
        ]).map(tab => (
          <button
            key={tab.id}
            aria-pressed={viewTab === tab.id}
            onClick={() => setViewTab(tab.id)}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap min-h-[44px] ${
              viewTab === tab.id
                ? 'text-crx-green border-crx-green'
                : 'text-gray-500 border-transparent hover:text-gray-700 hover:border-gray-300'
            }`}
          >
            {tab.icon}
            <span className="hidden sm:inline">{tab.label}</span>
            <span className="sm:hidden">{tab.label}</span>
            {tab.count !== undefined && tab.count > 0 && (
              <span className={`px-1.5 py-0.5 rounded-full text-xs font-semibold ${
                viewTab === tab.id ? 'bg-crx-green/10 text-crx-green' : 'bg-gray-100 text-gray-600'
              }`}>
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {viewTab !== 'board' && <Button variant="secondary" className="sm:hidden" onClick={() => openAddModal()}>Add Note</Button>}

      {/* ══════════════════════════════════════════════════ */}
      {/* ── VIEW: Board (original 3-column layout) ── */}
      {/* ══════════════════════════════════════════════════ */}
      {viewTab === 'board' && (
        <>
          <div className="flex flex-wrap items-start gap-3">
            <Button icon={<Plus className="w-4 h-4" />} onClick={() => openAddModal('todo')}>Add Task</Button>
            <Button variant="secondary" onClick={() => openAddModal()}>Add Note</Button>
            <div className="min-w-0 flex-1 basis-full lg:basis-0">
              <TeamBoardFilters filters={filters} onChange={setFilters} onClear={() => setFilters(emptyBoardFilters)} />
            </div>
          </div>
          {filters.overdueOnly && applyFilters(boardNotes).length === 0 && (
            <p className="text-sm text-secondary" role="status">No overdue items match these filters.</p>
          )}
          {/* Today's Deliveries */}
          {!filters.overdueOnly && <TodaysDeliveries />}

          {/* Stale Tasks — overdue tasks escalated by severity */}
          {!filters.overdueOnly && <StaleTasksAlert notes={boardNotes} onClickNote={handleNoteClick} />}

          {/* Your Tasks & Mentions — personalized section */}
          {!filters.overdueOnly && myTasks.length > 0 && (
            <Card padding={false}>
              <div className="p-5">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <User className="w-4 h-4 text-crx-green" />
                    <h3 className="text-sm font-semibold text-nav-dark">Your Tasks</h3>
                    <span className="px-1.5 py-0.5 bg-crx-green/10 text-crx-green rounded-full text-xs font-semibold">
                      {myTasks.length}
                    </span>
                  </div>
                  <button
                    onClick={() => setViewTab('my_tasks')}
                    className="text-xs text-crx-green hover:underline"
                  >
                    View All
                  </button>
                </div>
                <div className="space-y-2">
                  {myTasks.slice(0, 5).map(n => (
                    <NoteCard
                      key={n.id}
                      note={n}
                      showCheckbox={true}
                      canComplete={canComplete(n)}
                      canEdit={canEdit(n)}
                      onToggleComplete={toggleComplete}
                      onTogglePin={togglePin}
                      onEdit={openEditModal}
                      onDelete={handleDeleteNote}
                      onClick={handleNoteClick}
                    />
                  ))}
                </div>
              </div>
            </Card>
          )}

          {/* Pinned & Announcements */}
          {!filters.overdueOnly && pinnedAndAnnouncements.length > 0 && (
            <Card padding={false}>
              <div className="p-5">
                <div className="flex items-center gap-2 mb-3">
                  <Pin className="w-4 h-4 text-amber-500" />
                  <h3 className="text-sm font-semibold text-nav-dark">Pinned & Announcements</h3>
                </div>
                <div className="space-y-2">
                  {pinnedAndAnnouncements.map(n => (
                    <NoteCard
                      key={n.id}
                      note={n}
                      showCheckbox={isTrackedWork(n)}
                      canComplete={canComplete(n)}
                      canEdit={canEdit(n)}
                      onToggleComplete={toggleComplete}
                      onTogglePin={togglePin}
                      onEdit={openEditModal}
                      onDelete={handleDeleteNote}
                      onClick={handleNoteClick}
                    />
                  ))}
                </div>
              </div>
            </Card>
          )}

          {/* Yesterday's Recap */}
          {!filters.overdueOnly && <YesterdayRecap />}

          {notes.length === 0 ? (
            <Card>
              <EmptyState
                icon={<LayoutGrid className="w-6 h-6 text-gray-400" />}
                title="Your team board is empty"
                description="Create notes, tasks, and announcements to keep your team coordinated."
                action={
                  <Button icon={<Plus className="w-4 h-4" />} onClick={() => openAddModal()}>
                    Create First Note
                  </Button>
                }
              />
            </Card>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card padding={false}>
              <div className="p-5">
                <CardHeader title="Notes" />
                <div className="space-y-3">
                  {notesByType('note').length === 0 && (
                    <p className="text-sm text-secondary py-4 text-center">No notes</p>
                  )}
                  {notesByType('note').map((n) => <NoteCard key={n.id} note={n} showCheckbox={isTrackedWork(n)} canComplete={canComplete(n)} showCompletionDetails canEdit={canEdit(n)} onToggleComplete={toggleComplete} onTogglePin={togglePin} onEdit={openEditModal} onDelete={handleDeleteNote} onClick={handleNoteClick} />)}
                </div>
              </div>
            </Card>

            <Card padding={false}>
              <div className="p-5">
                <CardHeader title="To-Do" />
                <div className="space-y-3">
                  {notesByType('todo').length === 0 && (
                    <p className="text-sm text-secondary py-4 text-center">No to-dos</p>
                  )}
                  {notesByType('todo').map((n) => <NoteCard key={n.id} note={n} showCheckbox canComplete={canComplete(n)} showCompletionDetails canEdit={canEdit(n)} onToggleComplete={toggleComplete} onTogglePin={togglePin} onEdit={openEditModal} onDelete={handleDeleteNote} onClick={handleNoteClick} />)}
                </div>
              </div>
            </Card>

            <Card padding={false}>
              <div className="p-5">
                <CardHeader title="Announcements" />
                <div className="space-y-3">
                  {notesByType('announcement').length === 0 && (
                    <p className="text-sm text-secondary py-4 text-center">No announcements</p>
                  )}
                  {notesByType('announcement').map((n) => <NoteCard key={n.id} note={n} showCheckbox={isTrackedWork(n)} canComplete={canComplete(n)} showCompletionDetails canEdit={canEdit(n)} onToggleComplete={toggleComplete} onTogglePin={togglePin} onEdit={openEditModal} onDelete={handleDeleteNote} onClick={handleNoteClick} />)}
                </div>
              </div>
            </Card>
          </div>
          )}
        </>
      )}

      {/* ══════════════════════════════════════════════════ */}
      {/* ── VIEW: My Tasks ── */}
      {/* ══════════════════════════════════════════════════ */}
      {viewTab === 'my_tasks' && (
        <div className="space-y-4">
          <div className="flex flex-wrap justify-between items-center gap-2">
            <p className="text-sm text-secondary">
              {myTasks.length === 0
                ? "You're all caught up! No tasks assigned to you."
                : `${myTasks.length} task${myTasks.length !== 1 ? 's' : ''} assigned to you`}
            </p>
            <Button icon={<Plus className="w-4 h-4" />} onClick={() => openAddModal('todo', profile?.id)}>
              Add Task for Me
            </Button>
          </div>

          {myTasks.length > 0 && (
            <Card padding={false}>
              <div className="p-5 space-y-3">
                {myTasks.map(n => <NoteCard key={n.id} note={n} showCheckbox canComplete={canComplete(n)} showCompletionDetails={false} canEdit={canEdit(n)} onToggleComplete={toggleComplete} onTogglePin={togglePin} onEdit={openEditModal} onDelete={handleDeleteNote} onClick={handleNoteClick} />)}
              </div>
            </Card>
          )}

          {/* My recently completed */}
          {(() => {
            const myCompleted = notes
              .filter(n => n.is_completed && n.completed_by === profile?.id)
              .sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || ''))
              .slice(0, 10);

            if (myCompleted.length === 0) return null;

            return (
              <Card padding={false}>
                <div className="p-5">
                  <CardHeader title="My Recently" accent="Completed" />
                  <div className="space-y-3 mt-3">
                    {myCompleted.map(n => <NoteCard key={n.id} note={n} showCheckbox canComplete={canComplete(n)} showCompletionDetails canEdit={canEdit(n)} onToggleComplete={toggleComplete} onTogglePin={togglePin} onEdit={openEditModal} onDelete={handleDeleteNote} onClick={handleNoteClick} />)}
                  </div>
                </div>
              </Card>
            );
          })()}
        </div>
      )}

      {/* ══════════════════════════════════════════════════ */}
      {/* ── VIEW: Completed History ── */}
      {/* ══════════════════════════════════════════════════ */}
      {viewTab === 'completed' && (
        <div className="space-y-4">
          <Card>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">From</label>
                <input
                  type="date"
                  aria-label="Completed from"
                  value={completedDateFrom}
                  onChange={(e) => setCompletedDateFrom(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">To</label>
                <input
                  type="date"
                  aria-label="Completed to"
                  value={completedDateTo}
                  onChange={(e) => setCompletedDateTo(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>
              {(completedDateFrom || completedDateTo) && (
                <button
                  onClick={() => { setCompletedDateFrom(''); setCompletedDateTo(''); }}
                  className="text-xs text-crx-green hover:underline pb-1"
                >
                  Clear dates
                </button>
              )}
              <div className="ml-auto text-sm text-secondary">
                {completedNotes.length} completed task{completedNotes.length !== 1 ? 's' : ''}
              </div>
            </div>
          </Card>

          {completedNotes.length === 0 ? (
            <Card>
              <div className="text-center py-12">
                <History className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                <p className="text-secondary text-sm">No completed tasks{completedDateFrom || completedDateTo ? ' in this date range' : ''}</p>
              </div>
            </Card>
          ) : (
            <Card padding={false}>
              <div className="divide-y divide-gray-100">
                {completedNotes.map(n => (
                  <div key={n.id} className="p-4 hover:bg-gray-50/50 transition-colors cursor-pointer"
                    role="button"
                    tabIndex={0}
                    onClick={() => { setSelectedNote(n); setDetailModalOpen(true); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedNote(n); setDetailModalOpen(true); } }}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <CheckSquare className="w-4 h-4 text-crx-green shrink-0" />
                          <h4 className="text-sm font-medium text-nav-dark">{n.title}</h4>
                          <Badge variant={priorityVariant[n.priority]}>{n.priority}</Badge>
                          <Badge variant="default">{n.note_type}</Badge>
                        </div>
                        {n.content && (
                          <p className="text-xs text-secondary mt-1 ml-6 line-clamp-1">{n.content}</p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        {n.completed_at && (
                          <p className="text-xs text-secondary">{formatCompletedDate(n.completed_at)}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 ml-6 text-xs text-secondary">
                      <span>Created by {getName(n.creator)}</span>
                      {getName(n.assignee) && (
                        <span>Assigned to <span className="text-crx-green font-medium">{getName(n.assignee)}</span></span>
                      )}
                      <span className="flex items-center gap-1 text-crx-green font-medium">
                        <CheckSquare className="w-3 h-3" />
                        Completed by {getName(n.completer) || 'Unknown'}
                      </span>
                      {n.completed_at && (
                        <span className="flex items-center gap-1">
                          <Timer className="w-3 h-3" />
                          {getTimeToComplete(n.created_at, n.completed_at)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {expiredAnnouncements.length > 0 && (
            <Card padding={false}>
              <div className="p-5">
                <CardHeader title="Expired" accent="Announcements" />
                <p className="text-xs text-secondary mt-1">Past their last day. Edit the date to put one back on the board.</p>
                <div className="space-y-3 mt-3">
                  {expiredAnnouncements.map(n => <NoteCard key={n.id} note={n} showCheckbox={false} canEdit={canEdit(n)} onToggleComplete={toggleComplete} onTogglePin={togglePin} onEdit={openEditModal} onDelete={handleDeleteNote} onClick={handleNoteClick} />)}
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════ */}
      {/* ── VIEW: Workload ── */}
      {/* ══════════════════════════════════════════════════ */}
      {viewTab === 'workload' && <WorkloadView />}

      {/* ══════════════════════════════════════════════════ */}
      {/* ── VIEW: All Activity (Global Audit Log) ── */}
      {/* ══════════════════════════════════════════════════ */}
      {viewTab === 'activity' && (
        <div className="space-y-4">
          <Card>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">From</label>
                <input
                  type="date"
                  aria-label="Activity from"
                  value={activityDateFrom}
                  onChange={(e) => setActivityDateFrom(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">To</label>
                <input
                  type="date"
                  aria-label="Activity to"
                  value={activityDateTo}
                  onChange={(e) => setActivityDateTo(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">Team Member</label>
                <select
                  value={activityUser}
                  onChange={(e) => setActivityUser(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                >
                  <option value="">All Members</option>
                  {profiles.map(p => (
                    <option key={p.id} value={p.id}>{p.full_name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">Action</label>
                <select
                  value={activityAction}
                  onChange={(e) => setActivityAction(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                >
                  <option value="">All Actions</option>
                  <option value="created">Created</option>
                  <option value="completed">Completed</option>
                  <option value="reopened">Reopened</option>
                  <option value="updated">Updated</option>
                  <option value="assigned">Assigned</option>
                  <option value="commented">Commented</option>
                  <option value="comment_edited">Edited a comment</option>
                  <option value="comment_deleted">Deleted a comment</option>
                  <option value="deleted">Deleted</option>
                </select>
              </div>
              {(activityDateFrom || activityDateTo || activityUser || activityAction) && (
                <button
                  onClick={() => { setActivityDateFrom(''); setActivityDateTo(''); setActivityUser(''); setActivityAction(''); }}
                  className="text-xs text-crx-green hover:underline pb-1"
                >
                  Clear filters
                </button>
              )}
            </div>
          </Card>

          {activityLoading ? (
            <Card>
              <div className="space-y-4 animate-pulse">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex gap-3">
                    <div className="w-8 h-8 bg-gray-200 rounded-full" />
                    <div className="flex-1 space-y-2">
                      <div className="h-4 bg-gray-200 rounded w-3/4" />
                      <div className="h-3 bg-gray-200 rounded w-1/4" />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ) : globalActivities.length === 0 ? (
            <Card>
              <div className="text-center py-12">
                <Activity className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                <p className="text-secondary text-sm">No activity found{activityDateFrom || activityDateTo ? ' in this date range' : ''}</p>
              </div>
            </Card>
          ) : (
            <Card padding={false}>
              <div className="divide-y divide-gray-50">
                {globalActivities.map(a => {
                  const { user, action } = getActivityText(a);
                  // A row whose task is no longer on the board (deleted) has nothing to open, so it is not a button.
                  const note = notes.find(n => n.id === a.note_id);
                  const openNote = () => { if (note) { setSelectedNote(note); setDetailModalOpen(true); } };
                  return (
                    <div
                      key={a.id}
                      className={`px-5 py-3 flex items-start gap-3 ${note ? 'hover:bg-gray-50/50 transition-colors cursor-pointer' : ''}`}
                      {...(note ? {
                        role: 'button',
                        tabIndex: 0,
                        onClick: openNote,
                        onKeyDown: (e: ReactKeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNote(); } },
                      } : {})}
                    >
                      <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center shrink-0 mt-0.5">
                        {getActivityIcon(a.action_type)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-nav-dark">
                          <span className="font-medium">{user}</span>
                          {' '}{action}{' '}
                          <span className="font-medium text-crx-green">{a.note_title}</span>
                        </p>
                        {/* Show assignment change details */}
                        {a.action_type === 'assigned' && a.changes != null ? (
                          <p className="text-xs text-gray-400 mt-0.5">
                            {Boolean((a.changes as Record<string, unknown>).old_assignee) && !((a.changes as Record<string, unknown>).new_assignee) ? 'Unassigned' : null}
                            {!((a.changes as Record<string, unknown>).old_assignee) && Boolean((a.changes as Record<string, unknown>).new_assignee) ? 'Assigned to new team member' : null}
                            {Boolean((a.changes as Record<string, unknown>).old_assignee) && Boolean((a.changes as Record<string, unknown>).new_assignee) ? 'Reassigned to different team member' : null}
                          </p>
                        ) : null}
                        {/* Show comment preview */}
                        {a.action_type === 'commented' && a.changes != null && ((a.changes as Record<string, unknown>).comment as Record<string, unknown> | undefined)?.content ? (
                          <p className="text-xs text-gray-400 mt-0.5 line-clamp-1">
                            &ldquo;{String(((a.changes as Record<string, unknown>).comment as Record<string, unknown>).content)}&rdquo;
                          </p>
                        ) : null}
                        {!note && <p className="text-xs text-gray-400 mt-0.5">No longer on the board</p>}
                      </div>
                      <div className="text-xs text-gray-400 shrink-0 text-right">
                        <p>{formatDateTime(a.created_at)}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
              {globalActivities.length >= 100 && (
                <div className="p-4 text-center border-t border-gray-100">
                  <p className="text-xs text-secondary">Showing most recent 100 entries. Use date filters to see older activity.</p>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════ */}
      {/* ── MODALS (shared across all views) ── */}
      {/* ══════════════════════════════════════════════════ */}

      {/* Create/Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={requestCloseNoteForm}
        title={editingNote ? 'Edit' : 'Add'}
        accent={noteType === 'todo' ? 'Task' : 'Note'}
        closeDisabled={saving || confirmDiscardNote}
      >
        <fieldset disabled={saving} className="space-y-4">
          <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <div>
            <label htmlFor="team-note-content" className="block text-sm font-medium text-secondary mb-1">Content</label>
            <textarea id="team-note-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="team-note-type" className="block text-sm font-medium text-secondary mb-1">Type</label>
              <select id="team-note-type"
                value={noteType}
                onChange={(e) => setNoteType(e.target.value as NoteType)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="note">Note</option>
                <option value="todo">To-Do</option>
                <option value="announcement">Announcement</option>
              </select>
            </div>
            <div>
              <label htmlFor="team-note-priority" className="block text-sm font-medium text-secondary mb-1">Priority</label>
              <select id="team-note-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as NotePriority)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="team-note-assignee" className="block text-sm font-medium text-secondary mb-1">Assign To</label>
              <select id="team-note-assignee"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="">Unassigned</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name}</option>
                ))}
              </select>
            </div>
            <Input label="Due Date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="team-note-link-type" className="block text-sm font-medium text-secondary mb-1">Link to Entity<HelpTip text="Link this note to an order, quote, delivery, or customer. The note will show up on that record's detail page too." className="ml-1" /></label>
              <select id="team-note-link-type"
                value={linkedEntityType}
                onChange={(e) => { setLinkedEntityType(e.target.value); setLinkedEntityId(''); }}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="">None</option>
                <option value="delivery">Delivery</option>
                <option value="order">Order</option>
                <option value="customer">Customer</option>
                <option value="job">Job</option>
                <option value="purchase_order">Purchase Order</option>
                <option value="quote">Quote</option>
              </select>
            </div>
            {linkedEntityType && (
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">Entity ID</label>
                <input
                  type="text"
                  value={linkedEntityId}
                  onChange={(e) => setLinkedEntityId(e.target.value)}
                  placeholder="Paste entity UUID"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" disabled={saving} onClick={requestCloseNoteForm}>Cancel</Button>
            <Button onClick={handleSave} loading={saving} disabled={!title.trim()}>
              {editingNote ? 'Save Changes' : noteType === 'todo' ? 'Add Task' : 'Add Note'}
            </Button>
          </div>
        </fieldset>
      </Modal>

      {/* Note Detail Modal */}
      <Modal
        open={detailModalOpen}
        onClose={() => { setDetailModalOpen(false); setSelectedNote(null); }}
        title={selectedNote?.title || 'Note Details'}
        size="large"
      >
        {selectedNote && (
          <div className="space-y-6">
            <div className="space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant={priorityVariant[selectedNote.priority]}>{selectedNote.priority}</Badge>
                <Badge variant="default">{selectedNote.note_type}</Badge>
                {selectedNote.is_completed && <Badge variant="info">Completed</Badge>}
                {isOverdue(selectedNote) && (
                  <Badge variant="error">
                    <AlertTriangle className="w-3 h-3 mr-1" />
                    Overdue
                  </Badge>
                )}
                {selectedNote.linked_entity_type && selectedNote.linked_entity_id && (
                  <EntityBadge
                    entityType={selectedNote.linked_entity_type as LinkedEntityType}
                    entityId={selectedNote.linked_entity_id}
                  />
                )}
              </div>

              {canLogCallback(selectedNote) && (
                <Button variant="secondary" className="min-h-11" icon={<PhoneCall className="h-4 w-4" />}
                  onClick={() => {
                    setCallbackTask(selectedNote);
                    setDetailModalOpen(false);
                    setSelectedNote(null);
                  }}>
                  Log callback outcome
                </Button>
              )}
              {selectedNote.content && (
                <p className="text-sm text-secondary whitespace-pre-wrap">{selectedNote.content}</p>
              )}
              <div className="flex items-center gap-3 text-xs text-gray-400 flex-wrap">
                {getName(selectedNote.creator) && <span>Created by {getName(selectedNote.creator)}</span>}
                {getName(selectedNote.assignee) && (
                  <span className="text-crx-green font-medium">Assigned to {getName(selectedNote.assignee)}</span>
                )}
                {selectedNote.due_date && (
                  <span className={`flex items-center gap-1 ${isOverdue(selectedNote) ? 'text-red-500 font-medium' : ''}`}>
                    <Clock className="w-3 h-3" />
                    Due {formatDueDate(selectedNote.due_date)}
                  </span>
                )}
                <span className="text-gray-400">
                  Created {formatDateTime(selectedNote.created_at)}
                </span>
              </div>

              {/* Completion details in modal */}
              {selectedNote.is_completed && selectedNote.completed_at && (
                <div className="bg-green-50 border border-green-100 rounded-lg p-3 flex items-center gap-3 text-sm">
                  <CheckSquare className="w-5 h-5 text-green-600 shrink-0" />
                  <div>
                    <p className="font-medium text-green-800">
                      Completed by {getName(selectedNote.completer) || 'Unknown'}
                    </p>
                    <p className="text-green-600 text-xs">
                      {formatDateTime(selectedNote.completed_at)}
                      {' · '}
                      Took {getTimeToComplete(selectedNote.created_at, selectedNote.completed_at)}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <TagsManager noteId={selectedNote.id} onTagsChange={fetchNotes} />

            {canUseNotePhotos && (
              <NoteAttachments noteId={selectedNote.id} refreshKey={attachmentRefresh} />
            )}
            {canUseNotePhotos && !selectedNote.is_completed && (
              <NotePhotoUpload noteId={selectedNote.id} onUploadComplete={() => setAttachmentRefresh(prev => prev + 1)} />
            )}

            <div className="border-t border-gray-200">
              <div className="flex border-b border-gray-200">
                <button
                  onClick={() => setActiveTab('comments')}
                  className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
                    activeTab === 'comments'
                      ? 'text-crx-green border-b-2 border-crx-green'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <div className="flex items-center justify-center gap-2">
                    <MessageCircle className="w-4 h-4" />
                    Comments
                    {selectedNote.comment_count !== undefined && selectedNote.comment_count > 0 && (
                      <span className="px-1.5 py-0.5 bg-crx-green/10 text-crx-green rounded-full text-xs font-semibold">
                        {selectedNote.comment_count}
                      </span>
                    )}
                  </div>
                </button>
                <button
                  onClick={() => setActiveTab('activity')}
                  className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
                    activeTab === 'activity'
                      ? 'text-crx-green border-b-2 border-crx-green'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <div className="flex items-center justify-center gap-2">
                    <Activity className="w-4 h-4" />
                    Activity Log
                  </div>
                </button>
              </div>
              <div className="mt-4">
                {activeTab === 'comments' ? (
                  <CommentsSection noteId={selectedNote.id} noteTitle={selectedNote.title} onCountChange={updateCommentCount} />
                ) : (
                  <ActivityFeed noteId={selectedNote.id} />
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {callbackTask && profile && (
        <CallbackOutcomeModal task={callbackTask} userId={profile.id} onClose={() => {
          setCallbackTask(null);
          void fetchNotes();
        }} />
      )}

      <ConfirmModal
        open={confirmDiscardNote}
        onClose={() => setConfirmDiscardNote(false)}
        onConfirm={closeNoteForm}
        title={editingNote ? 'Discard your edits?' : 'Discard this draft?'}
        message="What you typed in this form is not saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        variant="warning"
      />

      <ConfirmModal
        open={deleteConfirmId !== null}
        onClose={() => setDeleteConfirmId(null)}
        onConfirm={() => { if (deleteConfirmId) handleDelete(deleteConfirmId); }}
        title="Delete this note?"
        message="This note will be removed from the board. The deletion will still appear in the activity history."
        confirmLabel="Delete note"
        loading={deleting}
      />

      <UnsavedChangesModal
        open={blocker.state === 'blocked'}
        onStay={() => blocker.reset?.()}
        onLeave={() => blocker.proceed?.()}
      />

    </div>
  );
}
