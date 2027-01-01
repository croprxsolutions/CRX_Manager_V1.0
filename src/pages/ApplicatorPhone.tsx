import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { useToast } from '../components/ui/Toast';
import ApplicatorPhoneView from '../components/field-app/ApplicatorPhoneView';
import { dropExpiredSaves } from '../components/field-app/applicatorWorkEntryRetry';
import {
  applicatorErrorMessage,
  loadApplicatorPhoneJobs,
  markApplicatorJobDone,
  type ApplicatorPhoneField,
  type ApplicatorPhoneJob,
} from '../components/field-app/applicatorPhoneApi';

export default function ApplicatorPhone() {
  const { profile, role } = useAuth();
  const { toast } = useToast();
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('field_app_job_done', profile?.id ?? 'signed-out');
  const [jobs, setJobs] = useState<ApplicatorPhoneJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // A link can open this page on one job (?job=). The first list that loads settles whether that job is here.
  const [searchParams] = useSearchParams();
  const [selectedJobId, setSelectedJobId] = useState<string | null>(() => searchParams.get('job'));
  const askedJobId = useRef(selectedJobId);
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [markingDoneJobId, setMarkingDoneJobId] = useState<string | null>(null);
  const [savingEntry, setSavingEntry] = useState(false);
  // Only the newest list read may update the screen; an older reply that lands late is dropped.
  const latestRead = useRef(0);

  const reloadJobs = useCallback(async () => {
    const read = ++latestRead.current;
    if (!profile?.id) return;
    setLoading(true);
    setLoadError(false);
    try {
      const rows = await loadApplicatorPhoneJobs(profile.id, role);
      if (read !== latestRead.current) return;
      // A job whose field work could not be re-read keeps its last good copy, so an open form (and its draft) stays.
      setJobs((current) => rows.map((row) => row.fields === null ? current.find((job) => job.id === row.id && job.fields !== null) ?? row : row));
      // An old copy kept on screen is flagged, with Try again, so stale saved entries are never shown as current.
      if (rows.some((row) => row.fields === null)) setLoadError(true);
      setSelectedJobId((current) => current && rows.some((job) => job.id === current) ? current : null);
      if (askedJobId.current && !rows.some((job) => job.id === askedJobId.current)) toast('info', 'That job is not one of your open field jobs. Ask the office if it should be.');
      askedJobId.current = null;
    } catch {
      if (read !== latestRead.current) return;
      setLoadError(true);
      toast('error', 'Could not load your field work. Try again.');
    } finally {
      if (read === latestRead.current) setLoading(false);
    }
  }, [profile?.id, role, toast]);

  useEffect(dropExpiredSaves, []);
  useEffect(() => {
    void reloadJobs();
    // Unmounting makes any reply in flight stale.
    return () => { latestRead.current += 1; };
  }, [reloadJobs]);

  const selectedJob = jobs.find((job) => job.id === selectedJobId) ?? null;
  const selectedField = selectedJob?.fields?.find((field) => field.fieldId === selectedFieldId) ?? null;

  async function markJobDone(job: ApplicatorPhoneJob) {
    if (markingDoneJobId) return;
    setMarkingDoneJobId(job.id);
    const idempotencyKey = getKeyFor(job.id);
    try {
      await markApplicatorJobDone(job.id, idempotencyKey);
      resetKeyFor(job.id);
      toast('success', `${job.jobNumber ?? 'Job'} marked ready for review.`);
      await reloadJobs();
    } catch (error) {
      toast('warning', applicatorErrorMessage(error, 'Could not confirm the job was marked ready. Check its status after the list reloads before trying again.'));
      await reloadJobs();
    } finally {
      setMarkingDoneJobId(null);
    }
  }

  function openJob(jobId: string) {
    setSelectedJobId(jobId);
    setSelectedFieldId(null);
    // Opening a job always reads it again: the office may have closed acres since the list loaded.
    void reloadJobs();
  }

  function openField(field: ApplicatorPhoneField) {
    setSelectedFieldId(field.fieldId);
    // Opening a field always reads its acres, passes and questions again; a failed read keeps the copy with a notice.
    void reloadJobs();
  }

  return (
    <ApplicatorPhoneView
      jobs={jobs}
      loading={loading}
      loadError={loadError}
      selectedJob={selectedJob}
      selectedField={selectedField}
      markingDoneJobId={markingDoneJobId}
      savingEntry={savingEntry}
      onSavingChange={(saving) => {
        setSavingEntry(saving);
        // Every finished save attempt re-reads the list, so an unclear failure shows whether the entry was saved.
        if (!saving) void reloadJobs();
      }}
      onRetry={() => void reloadJobs()}
      onMarkJobDone={(job) => void markJobDone(job)}
      onOpenJob={openJob}
      onOpenField={openField}
      onBackToJobs={() => { setSelectedJobId(null); setSelectedFieldId(null); }}
      onBackToFields={() => setSelectedFieldId(null)}
      onSaved={(savedFieldId) => {
        // Back to the field list only if the applicator is still on the field that was saved.
        setSelectedFieldId((current) => current === savedFieldId ? null : current);
      }}
    />
  );
}
